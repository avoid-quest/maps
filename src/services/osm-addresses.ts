import { meta as snapshot, civicGroups } from '../data/osm-manifest.json';
import type { Coordinate, Place } from '../domain/types';
import type { Match } from './place-index';
import { distanceMeters, normalize } from './geo';
import { streetDay } from './landmark-dates';
import { osmId, osmProvenance, OSM_CREDIT, OSM_SOURCE } from './osm-source';
import { LOCAL_SEARCH_RADIUS_METERS } from './place-coverage';
import { oneTypo, termsFor, type QueryPlan } from './search-language';
import { deferredSearchData, prepareInSlices } from './search-preparation';
import {
  readStreetIndex, type Area, type Directory, type PackedStreetIndex, type Street, type StreetForm, type StreetIndex as Index,
} from './street-index';
import { cityKey, joinInitials, roadTypes, romanNumeral, streetWords } from './street-index-language';
import { RAIL_PILOT_STATIONS } from './transitous-stations';
import type { DataPack } from './data-pack-names';
import { readPack } from './data-packs';

// Keep numbered rows packed until a street name and civic match a directory key.
export type Civic = [number: string, postcode: string | null, ref: number, dx: number, dy: number,
  edited: number, role: number, boundary: number | null];
export interface HouseNumbers {
  meta: typeof snapshot;
  groups: string[];
  types: string[];
  base: [number, number];
}

const railNames = new Set(RAIL_PILOT_STATIONS.map(row => normalize(row.name)).filter(name => name.startsWith('torino ')));
const coordinate = (x: number, y: number) => ({ longitude: x / 1e6, latitude: y / 1e6 });

function* buildIndex(): Generator<DataPack, Index> {
  yield 'osm-streets.index';
  const packed = readPack<PackedStreetIndex>('osm-streets.index');
  yield 'osm-streets';
  const directory = readPack<Directory>('osm-streets');
  return readStreetIndex(directory, packed);
}

const bundled = deferredSearchData(buildIndex);
let preparation: Promise<void> | undefined;
export const osmAddressesReady = bundled.ready;
export const prepareOsmAddresses = () => preparation ??= prepareInSlices(bundled.prepare()).catch(failure => {
  preparation = undefined;
  throw failure;
});

const numberKey = (number: string) => number.toLowerCase().replace(/[ /-]/g, '');
const recentGroups = new Map<number, Map<string, Civic[]>>();
let loadedCivics: HouseNumbers | undefined;

function readCivics() {
  if (loadedCivics) return loadedCivics;
  const data = readPack<HouseNumbers>('osm-civics');
  if (data.meta.schema !== 1 || data.meta.sourceSha256 !== snapshot.sourceSha256 ||
      data.groups.length !== civicGroups) throw new Error('Dati dei civici non compatibili.');
  loadedCivics = data;
  return data;
}

function lookupGroup(civics: HouseNumbers, group: number, number: string) {
  let index = recentGroups.get(group);
  if (!index) {
    index = new Map();
    for (const row of JSON.parse(civics.groups[group]!) as Civic[]) {
      const key = numberKey(row[0]);
      const rows = index.get(key);
      if (rows) rows.push(row);
      else index.set(key, [row]);
    }
    // A few streets cover successive edits to one address without retaining the whole city.
    if (recentGroups.size >= 8) recentGroups.delete(recentGroups.keys().next().value!);
    recentGroups.set(group, index);
  }
  return index.get(number);
}

const CIVIC = /^[1-9]\d{0,3}(?:bis|ter|quater|quinquies)?[a-z]?$/;
export const MAPPED_CIVIC_RANK = 12;
export const MAPPED_STREET_RANK = 10;
const POSTCODE = /^\d{5}$/;
const LINK = /^(?:a|in|di)$/;
interface Query { type: string; words: string[]; number?: string; city?: string; postcode?: string; alternate?: Query }

// "Strada Antica di Rivoli" is a street, not "Strada Antica" scoped to Rivoli.
function namedStreet(index: Index, words: string[], end: number) {
  if (!roadTypes.has(words[0]!) || end < 2) return false;
  const key = words[end - 1]!.slice(0, 2);
  return index.bucket(key)?.some(form => form.type === words[0] && form.words.length === end - 1 &&
    form.words.every((word, i) => words[i + 1] === word));
}

/** Recognise only complete locality names. In "Via Torino 160" Torino belongs to the street. */
function parse(index: Index, plan: QueryPlan): Query | undefined {
  const words = streetWords(plan.normalized);
  let city: string | undefined, postcode: string | undefined, alternate: Query | undefined;
  if (words.at(-1) === 'italia' && !namedStreet(index, words, words.length)) words.pop();
  if (words.at(-1) === 'to' && words.length > 2) words.pop();
  if (POSTCODE.test(words.at(-1)!)) postcode = words.pop();
  if (POSTCODE.test(words[0]!)) postcode = words.shift();
  for (let count = Math.min(3, words.length - 1); count > 0; count--) {
    const suffix = index.cities.get(words.slice(-count).join(' '));
    if (!suffix) continue;
    let end = words.length - count;
    if (namedStreet(index, words, words.length)) {
      // "Via Torino Pianezza" names an entire road, but also Via Torino in Pianezza.
      if (namedStreet(index, words, end)) alternate = { type: words[0]!, words: words.slice(1, end), city: suffix };
      break;
    }
    if (LINK.test(words[end - 1]!)) end--;
    if (end <= (roadTypes.has(words[0]!) ? 1 : 0)) continue;
    if (count > 1 && index.cities.has(words.at(-1)!) && namedStreet(index, words, words.length - 1)) continue;
    city = suffix;
    words.length = end;
    if (POSTCODE.test(words.at(-1)!)) postcode = words.pop();
    break;
  }
  if (!city && !roadTypes.has(words[0]!)) {
    const start = LINK.test(words[0]!) ? 1 : 0;
    for (let end = Math.min(start + 3, words.length - 1); end > start; end--) {
      const prefix = index.cities.get(words.slice(start, end).join(' '));
      if (!prefix || (end === words.length - 1 && CIVIC.test(words[end]!))) continue;
      city = prefix;
      words.splice(0, end);
      if (POSTCODE.test(words[0]!)) postcode = words.shift();
      break;
    }
  }
  let number: string | undefined;
  if (CIVIC.test(words[0]!) && roadTypes.has(words[1]!)) number = words.shift();
  const type = roadTypes.has(words[0]!) ? words.shift()! : '';
  const numberedRoad = type === 'strada' && words.length === 2 && /^(?:statale|provinciale|regionale)$/.test(words[0]!);
  if (!number && !numberedRoad && words.length > 1) {
    const tail = words.at(-1)!;
    if (/^[a-z]$/.test(tail) && CIVIC.test(words.at(-2)!)) {
      words.pop();
      number = words.pop()! + tail;
    } else if (CIVIC.test(tail)) number = words.pop();
  }
  if (!words.length || (postcode && !number)) return;
  return { type, words, number, city, postcode, alternate };
}

interface Hit {
  ref: number; kind: 'area' | 'street' | 'address'; name: string; address: string;
  coordinate: Coordinate; category: string; edited: number; resource: string; boundary: number | null;
  rank: number; distance: number; multiplePins?: boolean;
}

function result(hit: Hit): Match {
  const { ref, name, kind, address, category, edited, resource, boundary, coordinate, distance, rank } = hit;
  const provenance = osmProvenance(ref, edited, resource, boundary);
  // A business carrying a house number can also appear by its business name.
  const id = (resource === 'poi' ? 'address:' : '') + osmId(ref);
  const place: Place = {
    id, name, kind, address, category, coordinate, distanceMeters: distance,
    source: OSM_SOURCE, attributions: [OSM_CREDIT], dataUpdatedAt: provenance[0]!.update_time, provenance,
  };
  // Nearby segments of Piazza C.L.N. and Piazza CLN should group under one search key.
  const key = normalize(name);
  return { place, name: kind === 'street' ? joinInitials(key) : key, distance, distanceMeters: distance, rank, score: 0 };
}

function areaHits(index: Index, plan: QueryPlan, query: Query, center: Coordinate, local: boolean) {
  const text = [query.type, ...query.words, query.number].filter(Boolean).join(' ').replace(/^(?:localita|quartiere|zona) /, '');
  const hits = new Map<number, Hit>();
  function add(row: Area, rank: number, original = false) {
    const [name, tag, , id, x, y, edited, city, boundary] = row;
    if (!original && query.city && cityKey(city) !== query.city) return;
    if (!local && !query.city && !['city', 'town', 'village'].includes(tag)) return;
    if (hits.has(id)) return;
    const point = coordinate(x, y);
    hits.set(id, {
      ref: id * 3, kind: 'area', name, address: city && normalize(city) !== normalize(name) ? city : '',
      category: tag, edited, resource: 'place:' + tag, boundary, coordinate: point, distance: distanceMeters(center, point),
      rank,
    });
  }
  // Italia '61 and Parco Dora (Spina 3) are area names, not street numbers.
  for (const row of index.areas.get(plan.normalized) ?? []) add(row, 11, true);
  for (const row of index.areas.get(text) ?? []) add(row, 11);
  if (!hits.size && plan.cityCenter && query.city) {
    // Keep the official municipal point and name. A shop mentioning
    // “Centro Storico” is not a substitute for a missing district.
    for (const row of index.areas.get(query.city) ?? []) if ('node/' + row[3] === plan.cityCenter.id) add(row, 11, true);
  }
  if (!hits.size && !query.type && !query.number && text.length >= 3) {
    const saint = text.startsWith('s ') ? text.slice(2) : '';
    // Colloquial "San Paolo" and "Le Vallette" still display their mapped names.
    const short = text.replace(/^(?:il|la|le|i|gli) /, '').replace(/^(?:s|san) /, 'borgo san ');
    if (short !== text) for (const row of index.areas.get(short) ?? []) add(row, 6);
    for (const [key, entries] of index.areas) {
      const expanded = saint && /^(?:san|santa|santo) /.test(key) ? key.slice(key.indexOf(' ') + 1) : '';
      if (key.startsWith(text) || (saint && expanded.startsWith(saint))) {
        for (const row of entries) add(row, saint && expanded === saint ? 11 : 4);
      } else if (text.length >= 5 && nameTypo(text, key)) {
        for (const row of entries) add(row, 4);
      }
    }
    // A single municipality completion ("Torin", "San Mauro") is stronger
    // than a business containing the same city somewhere in its name.
    const only = hits.size === 1 ? hits.values().next().value : undefined;
    if (only && only.rank === 4 && text.length >= 4 && (only.category === 'city' || only.category === 'town') &&
        normalize(only.name).startsWith(text)) only.rank = 6;
  }
  return [...hits.values()];
}

/** Claim a single typo only across the same complete sequence of words. */
export function nameTypo(text: string, key: string) {
  if (Math.abs(text.length - key.length) > 1) return false;
  const left = text.split(' '), right = key.split(' ');
  let edited = false;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] === right[i]) continue;
    if (edited || !oneTypo(left[i]!, right[i]!)) return false;
    edited = true;
  }
  return edited;
}

/** A civic commits the entire street name. An initial can abbreviate a given name, never a surname. */
function streetRank(index: Index, form: StreetForm, query: Query, day?: number) {
  if ((query.type && query.type !== form.type) || (form.nickname && query.number)) return 0;
  const typed = query.words;
  // “Corso Vittorio Emanuele 12” is Corso Vittorio Emanuele II 12.
  const omitted = typed.length < form.words.length && romanNumeral(form.words.at(-1)!) && !romanNumeral(typed.at(-1)!);
  const stored = omitted ? form.words.slice(0, -1) : form.words;
  if (day) {
    if (typed[1] !== stored[1] || day !== streetDay(stored)) return 0;
    return form.nickname ? 4 : MAPPED_STREET_RANK;
  }
  if (typed.length === 2 && stored.length === 2 && typed[0] === stored[1] && index.givenNames.has(stored[0]!) &&
      (typed[1] === stored[0] || (typed[1]!.length === 1 && stored[0]!.startsWith(typed[1]!)))) return MAPPED_STREET_RANK;
  let start = 0;
  if (typed.length < stored.length && (typed.length > 1 || typed[0]!.length >= 3)) {
    while (start + typed.length < stored.length && index.givenNames.has(stored[start]!) &&
      !stored[start]!.startsWith(typed[0]!)) start++;
  }
  if (start + typed.length > stored.length || (query.number && start + typed.length !== stored.length)) return 0;
  let rank = start + typed.length === stored.length ? MAPPED_STREET_RANK : 6;
  for (let i = 0; i < typed.length; i++) {
    const token = typed[i]!, word = stored[start + i]!;
    if (word === token) continue;
    if (i < typed.length - 1 && token.length === 1 && word.startsWith(token)) continue;
    if (!query.number && i === typed.length - 1 && word.startsWith(token)) rank = Math.min(rank, 6);
    else if (rank === MAPPED_STREET_RANK && oneTypo(token, word)) rank = 4;
    else return 0;
  }
  return form.nickname ? 4 : rank;
}

function streetCandidates(index: Index, query: Query) {
  // March is shared by "IV Marzo", "4 Marzo" and "Quattro Marzo".
  const day = streetDay(query.words);
  const key = day ? query.words[1]! : query.words.reduce((longest, word) => word.length > longest.length ? word : longest);
  const keys = [key.length < 2 ? query.type + ':' + key : key.slice(0, 2)];
  // One alphabetic edit preserves the first or last pair, except for a four-letter middle swap.
  if (key.length >= 4) keys.push('$' + key.slice(-2));
  if (key.length === 4) keys.push(key[0]! + key[2]!);
  const rows = new Map<Street, number>();
  let best = 0;
  for (const bucket of keys) {
    if (best > 4) break;
    for (const form of index.bucket(bucket) ?? []) {
      const rank = streetRank(index, form, query, day);
      if (!rank || (query.city && cityKey(form.row[1]) !== query.city)) continue;
      if (rank > (rows.get(form.row) ?? 0)) rows.set(form.row, rank);
      best = Math.max(best, rank);
    }
  }
  // An absent number on a known street must never select a similarly spelled street.
  for (const [row, rank] of rows) if (rank < best) rows.delete(row);
  return rows;
}

/** A nearby street or a business at the requested number can be stronger
 * evidence than a house pin in a different municipality. */
export function distantCivic(distance: number, city: string | null, closest?: { distance: number; city: string }) {
  const radius = LOCAL_SEARCH_RADIUS_METERS;
  return !!closest && closest.distance < radius && city !== closest.city &&
    distance > Math.max(radius, closest.distance + radius / 2);
}

function streetHits(index: Index, query: Query, center: Coordinate) {
  const streets: Hit[] = [];
  const addresses = new Map<string, { hit: Hit; role: number; city: string | null }>();
  let closest: { distance: number; city: string } | undefined;
  for (const [row, rank] of streetCandidates(index, query)) {
    const [name, city, way, , group] = row;
    if (way) {
      const [id, x, y, edited, highway, boundary] = way;
      const point = coordinate(x, y);
      const distance = distanceMeters(center, point);
      if (city && (!closest || closest.distance > distance)) closest = { distance, city };
      if (!query.number) streets.push({
        ref: id * 3 + 1, kind: 'street', name, address: city ?? '', category: highway, edited, resource: 'highway:' + highway,
        boundary, coordinate: point, distance, rank,
      });
    }
    if (!query.number || group === null) continue;
    const civics = readCivics();
    for (const [number, postcode, ref, dx, dy, edited, role, boundary] of lookupGroup(civics, group, query.number) ?? []) {
      if (query.postcode && postcode !== query.postcode) continue;
      const key = normalize(name) + ':' + cityKey(city);
      const point = coordinate(dx + civics.base[0], dy + civics.base[1]);
      const distance = distanceMeters(center, point);
      const previous = addresses.get(key);
      // The point or entrance wins over the centre of a building or a shop at the same address.
      if (previous && previous.role < role) continue;
      const multiplePins = previous?.role === role;
      if (multiplePins && previous.hit.distance <= distance) {
        previous.hit.multiplePins = true;
        continue;
      }
      addresses.set(key, { role, city, hit: {
        ref, kind: 'address', name: name + ' ' + number, address: [postcode, city].filter(Boolean).join(' '),
        category: 'house', resource: civics.types[role]!, edited, boundary, coordinate: point, distance, multiplePins,
        rank: rank === 4 ? 4 : query.city ? 13 : MAPPED_CIVIC_RANK,
      } });
    }
  }
  for (const { hit, city } of addresses.values()) {
    // Keep an exact civic when both towns are nearby or similarly distant.
    // A pin outside the local radius, at least half a radius beyond the nearer
    // street, should not hide local businesses at the requested number.
    if (!query.city && !query.postcode && distantCivic(hit.distance, city, closest)) hit.rank = 4;
    streets.push(hit);
  }
  return streets;
}

export function osmAddressMatches(plan: QueryPlan, center: Coordinate): Match[] {
  if (plan.pin || plan.onlyTransit || plan.onlyRail || plan.categoryTerms.length || plan.normalized.length < 2 ||
      /^(?:staz|stazione|stazioni)\b/.test(plan.normalized) || railNames.has(plan.normalized)) return [];
  const index = bundled.read();
  // In “Torino Cit Turin” the last word belongs to the district.
  const query: Query | undefined = plan.cityCenter ? { type: '', words: ['centro'], city: cityKey(plan.cityCenter.name) }
    : plan.namedDistrict && plan.city && plan.locality
    ? { type: '', words: plan.locality.locality.words, city: cityKey(plan.city.name) } : parse(index, plan);
  if (!query) return [];
  const [west, south, east, north] = index.bounds as [number, number, number, number];
  const local = center.latitude >= south && center.latitude <= north && center.longitude >= west && center.longitude <= east;
  const hits = areaHits(index, plan, query, center, local);
  if (!hits.length && (query.type || (query.number && !termsFor(query.words.join(' '))))) {
    if (local || query.city || query.postcode) hits.push(...streetHits(index, query, center));
    else if (query.type && query.number) {
      // Businesses already match package-wide. Offer the actual address too
      // when the road and civic resolve without a typo or a choice of towns
      // or equally reliable pins. A distant map centre cannot pick an entrance.
      const candidates = streetHits(index, query, center);
      const only = candidates.length === 1 && candidates[0];
      if (only && !only.multiplePins && only.rank === MAPPED_CIVIC_RANK && only.address) hits.push(only);
    }
    if (query.alternate) hits.push(...streetHits(index, query.alternate, center));
  } else if (!hits.length && !query.number && (local || query.city) && query.words.join(' ').length >= 4) {
    // Some squares have only a street geometry. “Carlo Felice” can still find the
    // nearby piazza. Never guess a distant town, an omitted surname or a prefix.
    const name = 'piazza ' + query.words.join(' ');
    for (const hit of streetHits(index, { ...query, type: 'piazza' }, center)) {
      if (hit.rank === MAPPED_STREET_RANK && normalize(hit.name) === name && (query.city || hit.distance <= LOCAL_SEARCH_RADIUS_METERS)) {
        hits.push({ ...hit, rank: 8 });
      }
    }
  }
  // Keep the search cap plus one so the combined list can still report truncation.
  return hits.sort((a, b) => b.rank - a.rank || a.distance - b.distance || a.ref - b.ref).slice(0, 61).map(result);
}
