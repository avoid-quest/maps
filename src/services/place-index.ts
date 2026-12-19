import type { Coordinate, Place } from '../domain/types';
import { distanceMeters, normalize } from './geo';
import { disputedPin } from './branch-review';
import { readBundledPlaces, type IndexedCatalog, type PlaceSearchEntry } from './place-catalog';
import { isCivic, normalizeAddress, oneTypo, splitWords, STREET, termsFor, type QueryPlan } from './search-language';
import { deferredSearchData, prepareInSlices } from './search-preparation';
import { categoryRadius, matchesCity, titleInCity } from './search-areas';
import { osmVenues } from './osm-venues';
import { osmAddressesReady, prepareOsmAddresses } from './osm-addresses';
import { matchingVenue, MERGE_METERS, separateFacilities, venueKey } from './venue-identity';
import { romanNumeral, streetAddress } from './street-index-language';
import { generatePostings, genericPrefixes, type PlacePostings } from './place-postings';
import { readPack } from './data-packs';

interface CatalogMatch {
  place: PlaceSearchEntry;
  name: string;
  catalogIds?: string[];
}
export interface Match {
  place: Place | PlaceSearchEntry;
  name: string;
  rank: number;
  score: number;
  distance: number;
  distanceMeters: number;
  catalogId?: string;
  catalogIds?: string[];
}

interface Index extends PlacePostings {
  catalog: IndexedCatalog;
  resolved: Map<number, CatalogMatch | null>;
  peer?: Index;
  overture: boolean;
  pinReview: Uint8Array;
}

export function buildIndex(catalog: IndexedCatalog, data = generatePostings(catalog)): Index {
  const count = catalog.metadata.count;
  if (data.schema !== 1 || data.inputSha256 !== catalog.metadata.inputSha256 ||
      data.addresses.length !== count || data.names.length !== count + data.variants.length ||
      data.identities.length !== count || data.byIdentity.length !== count) throw new Error('Indice dei luoghi non compatibile.');
  const resolved: Index['resolved'] = new Map();
  for (const [short, long] of data.aliases) {
    const first = catalog.at(short), second = catalog.at(long);
    const attributions = [...new Set([...first.attributions, ...second.attributions])];
    const pair = { name: data.names[short]!, place: { ...first, attributions }, catalogIds: [first.id, second.id] };
    resolved.set(short, pair);
    resolved.set(long, pair);
  }
  return { ...data, catalog, resolved, overture: false, pinReview: new Uint8Array(count) };
}

const bundled = deferredSearchData(function* () {
  yield 'places.compact';
  const catalog = readBundledPlaces();
  yield 'places.index';
  const businesses = buildIndex(catalog, readPack('places.index'));
  yield 'osm-pois';
  const venues = osmVenues();
  yield 'osm-pois.index';
  const mapped = buildIndex(venues, readPack('osm-pois.index'));
  return pairIndexes(businesses, mapped);
});

/** Link only in memory. All cross-source decisions are made lazily at result time. */
export function pairIndexes(businesses: Index, mapped: Index) {
  businesses.overture = true;
  businesses.peer = mapped;
  mapped.peer = businesses;
  return [businesses, mapped];
}

let preparation: Promise<void> | undefined;
export const readIndex = bundled.read;
export const indexReady = () => bundled.ready() && osmAddressesReady();
export const prepareIndex = () => preparation ??= Promise.all([
  prepareInSlices(bundled.prepare()), prepareOsmAddresses(),
]).then(() => {}).catch(failure => {
  preparation = undefined;
  throw failure;
});

function bucket(groups: PlacePostings['prefix'], key: string): number[] {
  return Object.hasOwn(groups, key) ? groups[key]! : [];
}

/** “Bar Crocetta” is a restaurant and “Farmacia Lingotto” has no OSM dispensing
 * tag. Either complete title still leads the category list for an area. */
export function areaTitles(plan: QueryPlan, indexes?: Index[]) {
  if (!plan.locality || !plan.categoryTerms.length) return [];
  return titleCandidates(plan.tokens[0]!, name => name === plan.normalized, indexes);
}

/** A pharmacy title on pins far apart (an operator's offices) is not one named shop.
 * Without mapped dispensing evidence it cannot lead: the category reading applies. */
export function namedPlaceTitles<T extends { place: { category?: string | null; coordinate: Coordinate; amenity?: { dispensing?: string } | null } }>(titles: T[]): T[] {
  const scattered = titles.some(({ place }) => distanceMeters(titles[0]!.place.coordinate, place.coordinate) > 150);
  return scattered ? titles.filter(({ place }) => place.category !== 'pharmacy' || place.amenity?.dispensing === 'yes') : titles;
}

/** A complete business title wins over reading one of its words as an area.
 * “Farmacia Cosenza”, “Re Kebab” and “Caffè Villar” are shops in Turin, while
 * “farmacia a Cosenza” and “caffè a Villarbasse” still name the area. */
export function resolveSearchName(plan: QueryPlan, indexes?: Index[]): QueryPlan {
  if (plan.landmark) return resolveLandmark(plan, plan.landmark, indexes ?? readIndex());
  const { locality, city, normalized } = plan;
  const titles = plan.nearMe ? [] : areaTitles(plan, indexes);
  const radius = categoryRadius(plan) ?? Infinity;
  if (titles.length && namedPlaceTitles(titles).length === titles.length && titles.every(({ place }) => distanceMeters(locality!.locality.coordinate, place.coordinate) > radius)) {
    return { ...plan, literalTitle: true, categoryTerms: [], locality: null, city: undefined, areaQuery: undefined };
  }
  // Only a literal hospital title may override a district. “Ospedale Regina
  // Margherita” is across the city from the neighbourhood of that name.
  if (!locality || locality.locality === city || plan.nearMe || !plan.categoryTerms.includes('hospital')) return plan;
  const district = locality.locality.words.join(' ');
  const name = 'ospedale ' + district;
  const town = city?.words.join(' ');
  if (normalized !== name && !(town && (normalized === town + ' ' + name ||
      normalized === name + ' ' + town || normalized === name + ' a ' + town))) return plan;
  const found = (indexes ?? readIndex()).some(index => bucket(index.taxonomy, 'hospital').some(row =>
    hospitalTitle(index.names[row]!, district) && (!city || matchesCity(city, index.catalog.at(row)))));
  return found ? { ...plan, namedHospital: district, locality: null, areaQuery: undefined } : plan;
}

// Do not centre a search on a namesake business or a parking facility.
// In particular Piazza Castello is both a square and a car park in Turin.
const LANDMARK_TYPES = new Set([
  'attraction', 'castle', 'cinema', 'exhibition_centre', 'hospital', 'library', 'mall', 'monument',
  'museum', 'park', 'place_of_worship', 'square', 'stadium', 'theatre', 'university',
]);

/** Separate point labels can describe a mapped park area. Other places
 * with the same title remain distinct, even if they are very close. */
export function isParkLabel(point: PlaceSearchEntry | Place, area: PlaceSearchEntry | Place) {
  return point.category === 'park' && area.category === 'park' && point.id.startsWith('osm:N:') &&
    /^osm:[WR]:/.test(area.id) && normalize(point.name) === normalize(area.name) &&
    distanceMeters(point.coordinate, area.coordinate) <= 250 && addressesCompatible(point, area);
}

function mappedLandmarks(title: string, indexes: Index[], city?: QueryPlan['city']) {
  const words = splitWords(title);
  if (words.length < 2) return [];
  const found = new Map<string, PlaceSearchEntry>();
  for (const index of indexes) {
    if (index.overture) continue;
    // Work on the actual OSM record, before merging overlapping venues.
    const refs = words.map(word => bucket(index.prefix, word.slice(0, 2))).reduce((a, b) => a.length <= b.length ? a : b);
    for (const ref of refs) {
      if (index.names[ref] !== title) continue;
      const { place, row } = new Entry(index, ref);
      if (!place.id.startsWith('osm:') || !LANDMARK_TYPES.has(place.category ?? '') ||
          disputedRow(index, row, place) || (city && !matchesCity(city, place))) continue;
      found.set(place.id, place);
    }
  }
  const sites = [...found.values()];
  return sites.filter(point => !sites.some(area => isParkLabel(point, area)));
}

function resolveLandmark(plan: QueryPlan, request: NonNullable<QueryPlan['landmark']>, indexes: Index[]): QueryPlan {
  const { title, start, end, ...category } = request;
  // “Politecnico di Torino” is the full title. Only try a separate town
  // qualifier if that title failed, and never break ties by map position.
  let sites = mappedLandmarks(title, indexes);
  const town = !sites.length ? titleInCity(title) : undefined;
  if (town) sites = mappedLandmarks(town.title, indexes, town.city);
  if (!sites.length) return plan;
  const resolved = { ...plan, ...category, landmark: undefined, street: -1, city: town?.city };
  if (sites.length > 1) return { ...resolved, ambiguousLandmark: true, locality: null, areaQuery: undefined };
  const { id, name, coordinate } = sites[0]!;
  const locality = { id, name, coordinate: { ...coordinate }, kind: 'landmark', radiusMeters: 1000, words: splitWords(title) };
  return { ...resolved, locality: { locality, start, end } };
}

function hospitalTitle(name: string, district: string) {
  return name.startsWith('ospedale ') && name.endsWith(' ' + district);
}

/** One source can map a venue twice, e.g. a shop node and its building. */
function mappedTwice(index: Index, first: number, second: number) {
  const a = { name: index.names[first]!, place: index.catalog.at(first) };
  const b = { name: index.names[second]!, place: index.catalog.at(second) };
  return !!matchingVenue(a, b) && !separateFacilities(a.place, b.place);
}

/** Look both ways across *all* rows, regardless of which spelling or category
 * matched this query. A second nearby branch disqualifies the pair. The same
 * venue mapped twice does not: the nearer one pairs, the display groups the other. */
function onlyNearby(index: Index, key: string, point: Coordinate) {
  const { byIdentity, identities, catalog } = index;
  let left = 0, right = byIdentity.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (identities[byIdentity[mid]!]! < key) left = mid + 1;
    else right = mid;
  }
  let found: number | undefined, nearest = Infinity;
  for (let i = left; i < byIdentity.length; i++) {
    const row = byIdentity[i]!;
    if (identities[row] !== key) break;
    const latitude = catalog.latitude(row);
    if (Math.abs(latitude - point.latitude) > 0.0007) continue;
    const distance = distanceMeters(point, { latitude, longitude: catalog.longitude(row) });
    if (distance >= 70) continue;
    if (found !== undefined) {
      if (!mappedTwice(index, found, row)) return;
      if (distance >= nearest) continue;
    }
    found = row;
    nearest = distance;
  }
  return found;
}

// The catalogue is immutable. Keep only the decision for each row in
// memory, never any user query, saved coordinate or combined database.
function disputedRow(index: Index, row: number, place: PlaceSearchEntry) {
  if (!index.pinReview[row]) {
    index.pinReview[row] = disputedPin(place, index.catalog.metadata.release, index.addresses[row]) ? 2 : 1;
  }
  return index.pinReview[row] === 2;
}

function resolveIdentity(index: Index, row: number, entry: CatalogMatch): CatalogMatch | null {
  const { peer, identities } = index;
  if (!peer) return null;
  const key = identities[row]!;
  const other = onlyNearby(peer, key, entry.place.coordinate);
  if (other === undefined || peer.resolved.has(other)) return null;
  const candidate = { name: peer.names[other]!, place: peer.catalog.at(other) };
  if (onlyNearby(index, key, candidate.place.coordinate) !== row) return null;
  if (disputedRow(peer, other, candidate.place)) return null;
  const [first, second] = index.overture ? [entry, candidate] : [candidate, entry];
  const place = matchingVenue(first, second);
  if (!place) return null;
  const pair = { name: first.name, place, catalogIds: [first.place.id, second.place.id] };
  peer.resolved.set(other, pair);
  return pair;
}

/** Most posting hits fail another required word. Avoid allocating their contact
 * records or consulting the other database until a match actually needs them. */
class Entry {
  readonly row: number;
  readonly name: string;
  private details?: PlaceSearchEntry;
  private words?: string[];
  private address?: string[];
  constructor(readonly index: Index, ref: number) {
    const count = index.addresses.length;
    this.row = ref < count ? ref : index.variants[ref - count]!;
    this.name = index.names[ref]!;
  }
  get place() { return this.details ??= this.index.catalog.at(this.row); }
  get nameWords() { return this.words ??= splitWords(this.name); }
  get addressWords() { return this.address ??= splitWords(this.index.addresses[this.row]!); }
  canonical(): CatalogMatch {
    const { index, row } = this;
    const match = { name: index.names[row]!, place: this.place };
    let resolved = index.resolved.get(row);
    if (resolved === undefined) {
      resolved = resolveIdentity(index, row, match);
      index.resolved.set(row, resolved);
    }
    return resolved ?? match;
  }
}

/** Return every nearby candidate so an ambiguous branch is never silently selected. */
export function exactNearbyBusinesses(label: string, coordinate: Coordinate): CatalogMatch[] {
  const name = normalize(label);
  if (!bundled.ready() || !name) return [];
  const firstWord = name.split(' ', 1)[0]!;
  const found = readIndex().flatMap(index => bucket(index.prefix, firstWord.slice(0, 2))
    .filter(ref => index.names[ref] === name)
    .map(ref => new Entry(index, ref))
    .filter(entry => distanceMeters(coordinate, entry.place.coordinate) < 70 && !disputedRow(index, entry.row, entry.place))
    .map(entry => entry.canonical()));
  return [...new Map(found.map(item => [item.place.id, item])).values()];
}

/** Check indexed names (including published variants) before unpacking the
 * handful of hits. Do not look for the destination in a tenant's address. */
export function titleCandidates(word: string, accept: (name: string) => boolean, sources = readIndex()): CatalogMatch[] {
  const found: CatalogMatch[] = [];
  for (const index of sources) for (const ref of bucket(index.prefix, word.slice(0, 2))) {
    if (!accept(index.names[ref]!)) continue;
    const entry = new Entry(index, ref);
    if (!disputedRow(index, entry.row, entry.place)) found.push(entry.canonical());
  }
  return found;
}

// Overture also labels supermarket branches and individual tenants as
// shopping_mall. Require a centre title before suggesting one by category.
export const shoppingCenterTitle = (name: string) =>
  /^(?:(?:centro|parco|piazza|galleria) commerciale|galleri[ae]) |\b(?:shopping (?:cent(?:er|re)|park)|retail park|urban district)\b/.test(name);

function acceptsCategory(entry: Entry, terms: string[]) {
  if (terms.includes('mall')) return entry.place.category === 'mall' ||
    (entry.place.category === 'shopping_mall' && shoppingCenterTitle(entry.name));
  // Only an explicit OSM tag is evidence of prescription dispensing. Name
  // lookups remain independent, including similarly named cafés and shops.
  if (terms.includes('pharmacy')) return entry.place.category === 'pharmacy' &&
    entry.place.amenity?.dispensing === 'yes' && !/\bpara ?farmaci/.test(entry.name);
  // Ice cream and yoghurt shops are also descendants of dessert_shop. Several actual pastry
  // shops are tagged bakery, so include those whose names explicitly identify them as such.
  if (terms.includes('dessert_shop')) return ['dessert_shop', 'pastry', 'cupcake_shop', 'custom_cakes_shop'].includes(entry.place.category ?? '')
    || /\bpasticceri[ae]\b/.test(entry.name);
  return true;
}
/** A mixed search such as “ristoranti via Po” must not decode every restaurant
 * just to test its category. Both the exact category and its ancestors are indexed. */
function namedCategories(index: Index, plan: QueryPlan) {
  if (plan.categoryTerms.length) return [];
  return plan.tokens.map(word => {
    const terms = termsFor(word);
    if (!terms) return;
    const rows = new Set<number>();
    for (const term of terms) for (const row of bucket(index.taxonomy, term)) rows.add(row);
    return rows;
  });
}

function vocabularyBuckets(index: Index, token: string, street: boolean): number[][] {
  const lists = [bucket(index.prefix, token.slice(0, 2))];
  const terms = termsFor(token);
  if (terms && !street) {
    for (const term of terms) lists.push(bucket(index.taxonomy, term));
  } else if (!street && token.length >= 4 && /^[a-z]+$/.test(token)) {
    // One edit leaves the first or the last pair intact. The only exception is the middle
    // transposition of a four-letter name ("Amne" for "Amen").
    lists.push(bucket(index.suffix, token.slice(-2)));
    if (token.length === 4) lists.push(bucket(index.prefix, token[0]! + token[2]!));
  }
  return lists;
}

function latitudeSlice(index: Index, term: string, focus: Coordinate, radius: number) {
  const values = bucket(index.taxonomy, term);
  // A cross-source listing can move when resolved to its canonical pin.
  const extent = (radius + MERGE_METERS) / 110_000;
  function lowerBound(latitude: number) {
    let low = 0, high = values.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (index.catalog.latitude(values[mid]!) < latitude) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  return values.slice(lowerBound(focus.latitude - extent), lowerBound(focus.latitude + extent));
}

/** Start with the narrowest necessary word, then verify every part of the actual query. */
function candidates(index: Index, plan: QueryPlan, focus: Coordinate, radius: number, initials: boolean): Iterable<number> {
  const { tokens, required, locality, street, categoryTerms } = plan;
  if (categoryTerms.length) {
    if (categoryTerms.length === 1) return latitudeSlice(index, categoryTerms[0]!, focus, radius);
    const matching = new Set<number>();
    for (const term of categoryTerms) for (const entry of latitudeSlice(index, term, focus, radius)) matching.add(entry);
    return matching;
  }
  if (plan.namedDistrict && locality) {
    // Keep literal business names and aliases. The municipality on its
    // own must not supply a match for every shop in the district.
    const key = locality.locality.words[0]!.slice(0, 2);
    return bucket(index.prefix, key).filter(ref => index.names[ref] === plan.namedDistrict || index.names[ref] === plan.normalized);
  }
  if (plan.cityCenter) return bucket(index.prefix, tokens[0]!.slice(0, 2)).filter(ref => index.names[ref] === plan.normalized);
  if (initials) return bucket(index.prefix, tokens.at(-1)!);
  if (locality && locality.end - locality.start === tokens.length) return bucket(index.prefix, tokens[0]!.slice(0, 2));
  if (street >= 0 && tokens.length === street + 2) {
    const name = tokens[street + 1]!;
    if (name.length === 1 || genericPrefixes.has(name)) return bucket(index.prefix, tokens[street] + ' ' + name[0]);
  }
  let best: number[][] | undefined;
  let smallest = index.addresses.length;
  for (let i = 0; i < tokens.length; i++) {
    if (!required[i] || (locality && i >= locality.start && i < locality.end)) continue;
    const token = tokens[i]!;
    if (token.length < 2 && !isCivic(token)) continue;
    if (tokens.length > 1 && genericPrefixes.has(token)) continue;
    const lists = vocabularyBuckets(index, token, street >= 0 && i >= street);
    const size = lists.reduce((sum, list) => sum + list.length, 0);
    if (!size) return [];
    if (size < smallest) { best = lists; smallest = size; }
  }
  if (!best) {
    // When all other words are as common as “Torino”, a final “P” is useful
    // for the start of a name, not every address containing the word “Piazza”.
    // Never scan the whole city on the input thread for a single initial.
    const last = tokens.at(-1)!;
    if (last.length === 1 && required.at(-1)) return bucket(index.prefix, tokens[0]!.slice(0, 2));
    return bucket(index.prefix, last.slice(0, 2));
  }
  if (best.length === 1) return best[0]!;
  return new Set(best.flat());
}

const NAME = 3, FIELD = 2, TYPO = 1;
function evidence(token: string, entry: Entry, members?: Set<number>): number {
  const terms = termsFor(token);
  if (terms) {
    // A name like "Barbagusto" is not a match for the category "bar".
    return entry.nameWords.includes(token) ? NAME : members?.has(entry.row) && acceptsCategory(entry, terms) ? FIELD : 0;
  }
  const exact = isCivic(token) || STREET.has(token);
  const matches = (word: string) => exact ? word === token : word.startsWith(token);
  if (entry.nameWords.some(matches)) return NAME;
  if (entry.addressWords.some(matches)) return FIELD;
  return entry.nameWords.some(word => oneTypo(token, word)) ? TYPO : 0;
}

/** A number immediately after "Via" can be a street name, as in "Via 20 Settembre". */
function civicIndex({ street, tokens }: QueryPlan) {
  return street === 0 ? tokens.findIndex((word, i) => i > 1 && isCivic(word)) : -1;
}

export const asksForCivic = (plan: QueryPlan) => civicIndex(plan) >= 0;

/** “Roma 20” can be an address or a business name. Preserve both interpretations. */
export const couldBeShortAddress = ({ tokens, street, locality }: QueryPlan) =>
  street < 0 && !locality && tokens.length === 2 && isCivic(tokens[1]!) &&
  /^[a-z]{2,}$/.test(tokens[0]!) && !termsFor(tokens[0]!);

const isTurin = (word: string | undefined) => word === 'torino' || word === 'turin';

/**
 * Allow omitted given names ("Via Cigna" for "Via Francesco Cigna") but keep together
 * the street and number. Some catalogue rows list several branches in a single address.
 */
function matchesStreet(words: string[], { tokens, required, street }: Pick<QueryPlan, 'tokens' | 'required' | 'street'>): boolean {
  segments: for (let at = 0; at < words.length; at++) {
    if (words[at] !== tokens[street]) continue;
    let cursor = at + 1;
    let numbered = false;
    let i = street + 1;
    for (; i < tokens.length; i++) {
      const token = tokens[i]!;
      // An optional connector can also be part of the actual street, e.g. Strada Comunale A.
      if (!required[i]) {
        if (words[cursor] === token) cursor++;
        continue;
      }
      // Both city spellings occur in the data. A street named Torino or a
      // shopping centre called Torino Outlet Village cannot supply the city.
      if (numbered && i === tokens.length - 1 && isTurin(token)) {
        const city = words.length - (words.at(-1) === 'to' ? 2 : 1);
        if (city >= cursor && isTurin(words[city]) && !words.slice(cursor, city).some(word => STREET.has(word))) return true;
        continue segments;
      }
      // Only the last word can still be a prefix. A civic number completes the street name.
      // "Via Po 1" must not admit "Via Pomba 1" or "Via Murazzi del Po 1".
      const number = isCivic(token);
      const exact = number || (token.length > 1 && i < tokens.length - 1);
      while (cursor < words.length && !STREET.has(words[cursor]!) &&
        !(exact ? words[cursor] === token : words[cursor]!.startsWith(token))) {
        // The civic must follow the street name. "Via Nizza 230/14" is not "Via Nizza 14".
        // Only an omitted numeral can come between ("Corso Vittorio Emanuele [II] 12").
        if (number && !romanNumeral(words[cursor]!)) continue segments;
        // A country or town after a house number isn't part of the street name.
        if (i === street + 1 && (token.length <= 2 || isCivic(words[cursor]!))) continue segments;
        cursor++;
      }
      if (cursor === words.length || STREET.has(words[cursor]!)) break;
      if (number && i > street + 1) numbered = true;
      cursor++;
    }
    if (i === tokens.length) return true;
  }
  return false;
}

/** Only geocoded houses put the street and number in the name. A shop must supply its own address. */
export function matchesCivic(place: Place, plan: QueryPlan) {
  const address = place.kind === 'address' ? [place.name, place.address].join(', ') : place.address;
  return typeof address === 'string' && matchesStreet(splitWords(normalizeAddress(streetAddress(address))), plan);
}

/** Same-name branches can be metres apart. Compare the street type, final name and civic
 * so a missing given name or its initial does not prevent a genuine duplicate from merging. */
function numberedStreet(address: string) {
  const words = splitWords(normalizeAddress(address));
  const at = words.findIndex(word => STREET.has(word));
  if (at < 0) return;
  const number = words.findIndex((word, i) => i > at + 1 && isCivic(word));
  if (number >= 0) {
    const sub = words[number + 1];
    return [words[at], words[number - 1], words[number], sub && /^\d{1,4}$/.test(sub) ? sub : ''].join(' ');
  }
}

/** A shared name and nearby pin are insufficient when both listings supply conflicting addresses. */
export function addressesCompatible(a: Place | PlaceSearchEntry, b: Place | PlaceSearchEntry) {
  if (!a.address || !b.address) return true;
  if (a.kind !== 'address') {
    const first = numberedStreet(a.address), second = numberedStreet(b.address);
    if (!first || !second) return true;
    if (first !== second) return false;
  }
  const city = (address: string) => {
    const tail = normalize(streetAddress(address).split(',').at(-1)!).replace(/^\d{5} /, '').replace(/ to$/, '');
    if (/^[a-z ]+$/.test(tail)) return isTurin(tail) ? 'torino' : tail;
  };
  const first = city(a.address), second = city(b.address);
  return !first || !second || first === second;
}

/** Adjacent query words in the same order, e.g. "via po" or "nizza 230". */
function addressPhrase(tokens: string[], addressWords: string[]): number {
  if (tokens.length < 2) return 0;
  let best = 0;
  for (let start = 0; start < tokens.length; start++) {
    for (let at = 0; at < addressWords.length; at++) {
      let length = 0;
      while (start + length < tokens.length && at + length < addressWords.length && addressWords[at + length] === tokens[start + length]) length++;
      best = Math.max(best, length);
    }
  }
  return best > 1 ? best : 0;
}

function relevance(entry: Entry, plan: QueryPlan, civic: string[] | null, categories: (Set<number> | undefined)[], initials: boolean) {
  const { tokens, required, locality, street } = plan;
  if (plan.namedDistrict && plan.city) return matchesCity(plan.city, entry.place) ? { rank: 6, score: 0 } : undefined;
  if (plan.categoryTerms.length) {
    if (plan.namedHospital && !hospitalTitle(entry.name, plan.namedHospital)) return;
    if (plan.storeName && entry.place.name.normalize('NFC').toLowerCase().split(' ', 1)[0] !== plan.storeName.toLowerCase()) return;
    if (!acceptsCategory(entry, plan.categoryTerms)) return;
    if (plan.city && !matchesCity(plan.city, entry.place)) return;
    if (plan.categoryTerms.includes('pharmacy')) {
      // The qualifier can be part of a landmark (“Biblioteca comunale”).
      if (/\bcomunal[ei]\b/i.test(plan.areaQuery ?? plan.normalized) && !/\bcomunal[ei]\b/.test(entry.name)) return;
      const street = plan.pharmacyStreet;
      if (street) {
        // The OSM street and number precede the comma. In “Via Frejus,
        // Torino” the municipality cannot supply a match for “Via Torino”.
        const words = splitWords(normalizeAddress(entry.place.address?.split(',', 1)[0] ?? ''));
        if (!(street.street === 0 ? matchesStreet(words, street) : addressPhrase(street.tokens, words) === street.tokens.length)) return;
      }
    }
    // Complete titles in the area are added separately, whatever their category.
    return { rank: 4, score: 0 };
  }
  if (civic) {
    if (matchesStreet(entry.addressWords, plan)) return { rank: 6, score: addressPhrase(civic, entry.addressWords) };
    // Keep an identically named brand available, below every actual numbered address.
    return entry.name === plan.normalized ? { rank: 1, score: 0 } : undefined;
  }
  if (entry.name === plan.normalized) return { rank: 6, score: 0 };
  // “C.U.P.” requires consecutive initials, not any three words starting
  // with C, U and P somewhere across a company name and its address.
  if (initials) {
    return wordMatch(entry.name, plan.normalized, true) ? { rank: 5, score: 0 } : undefined;
  }
  if (street >= 0 && !matchesStreet(entry.addressWords, plan)) return;
  let score = 0, weakest = NAME, evaluated = 0;
  for (let i = 0; i < tokens.length; i++) {
    if (locality && i >= locality.start && i < locality.end) continue;
    const token = tokens[i]!;
    if (!required[i]) { if (entry.nameWords.includes(token)) score++; continue; }
    const match = street >= 0 && i >= street ? FIELD : evidence(token, entry, categories[i]);
    if (!match || (match === TYPO && weakest === TYPO)) return;
    evaluated++;
    weakest = Math.min(weakest, match);
    if (!termsFor(token)) score += (match === NAME ? 2 : 0) + ((match === NAME && entry.nameWords.includes(token)) || entry.addressWords.includes(token) ? 1 : 0);
  }
  if (!evaluated) return;
  // Keep "Hangra 107" matching "Hangar 107", but don't combine "pizza" with the
  // unrelated street number 224 when someone enters the short address "Nizza 224".
  if (weakest === TYPO && tokens.some(token => isCivic(token) && !entry.nameWords.includes(token))) return;
  if (locality) {
    const span = tokens.slice(locality.start, locality.end);
    if (span.every(token => entry.nameWords.includes(token))) score += span.length * 2;
    else if (!span.every(token => entry.addressWords.includes(token))) {
      if (distanceMeters(entry.place.coordinate, locality.locality.coordinate) > locality.locality.radiusMeters) return;
      weakest = Math.min(weakest, FIELD);
    }
  }
  const phrase = addressPhrase(tokens, entry.addressWords);
  if (couldBeShortAddress(plan)) {
    // A literal address beats a partial brand match. Preserve the usual tie-breaks
    // when several businesses are listed there.
    if (phrase === 2) return { rank: 5.5, score };
    const number = tokens[1]!;
    const at = entry.addressWords.indexOf(number);
    // A subunit such as “230/14” cannot supply the house number for “Nizza 14”.
    if (at > 0 && isCivic(entry.addressWords[at - 1]!) && !entry.nameWords.includes(number)) return;
  }
  // A typed prefix of the title is more useful than isolated initials
  // deep in a long company name, e.g. “Torino P” in “Torino S.p.A.”.
  if (weakest === NAME && tokens.at(-1)?.length === 1 && entry.name.startsWith(plan.normalized)) score += 2;
  return { rank: weakest === NAME ? 5 : weakest === FIELD ? 3 : 2, score: score + phrase * 2 };
}

/** A single typed word usually matches the start of many names. Check word
 * boundaries directly in the indexed text before allocating word arrays. */
function wordMatch(field: string, token: string, exact: boolean) {
  let prefix = false;
  for (let i = field.indexOf(token); i >= 0; i = field.indexOf(token, i + 1)) {
    if (i && field[i - 1] !== ' ') continue;
    if (i + token.length === field.length || field[i + token.length] === ' ') return 2;
    prefix = true;
  }
  return !exact && prefix ? 1 : 0;
}

function oneWord(entry: Entry, token: string, exact: boolean) {
  if (entry.name === token) return { rank: 6, score: 0 };
  const name = wordMatch(entry.name, token, exact);
  const address = name === 2 ? 0 : wordMatch(entry.index.addresses[entry.row]!, token, exact);
  if (name) return { rank: 5, score: name === 2 || address === 2 ? 3 : 2 };
  if (address) return { rank: 3, score: address === 2 ? 1 : 0 };
  if (token.length >= 4 && entry.nameWords.some(word => oneTypo(token, word))) return { rank: 2, score: 0 };
}

type Rated = { entry: Entry; rank: number; score: number; distance: number };
const preference = (a: Rated, b: Rated) => b.rank - a.rank || b.score - a.score;

/** Bound the number of records we unpack even for broad prefixes. Different
 * identity keys cannot be combined. Once enough distinct keys outrank the rest,
 * keep every possible contributor to those names, including lower ranked hits.
 * Reconciliation can shift either pin by MERGE_METERS, hence twice that as a tie margin. */
function shortlist(hits: Rated[], limit: number, radius: number) {
  if (hits.length <= limit * 2) return hits;
  hits.sort((a, b) => preference(a, b) || a.distance - b.distance);
  const seen = new Set<string>();
  const guaranteed = new Set<string>();
  let last: Rated | undefined;
  const kept: Rated[] = [];
  for (const hit of hits) {
    const { index, row } = hit.entry;
    const alias = index.resolved.get(row);
    const identity = alias ? venueKey(alias.name) : index.identities[row]!;
    if (last && (preference(last, hit) < 0 || hit.distance > last.distance + 2 * MERGE_METERS)) {
      if (!seen.has(identity)) continue;
    } else {
      seen.add(identity);
      if (!last && hit.distance <= radius - MERGE_METERS) {
        guaranteed.add(identity);
        if (guaranteed.size >= limit) last = hit;
      }
    }
    kept.push(hit);
  }
  return kept;
}

export function matchingEntries(sources: Index[], plan: QueryPlan, center: Coordinate, limit: number,
  radius = categoryRadius(plan) ?? Infinity): Match[] {
  const matches: Match[] = [];
  const area = plan.locality?.locality;
  const number = civicIndex(plan);
  // Prefer the literal street over a longer name. A translated city suffix should not affect the order.
  const civic = number < 0 ? null : plan.tokens.slice(0, number + 1);
  const focus = plan.nearbyName ? center : area?.coordinate ?? center;
  const single = plan.tokens.length === 1 && !area && !plan.categoryTerms.length && !termsFor(plan.normalized);
  const exact = isCivic(plan.normalized) || STREET.has(plan.normalized);
  const initials = plan.street < 0 && /(?:^| )[a-z](?: [a-z])+$/.test(plan.normalized);
  const rated: Rated[] = [];
  const supermarket = plan.categoryTerms.includes('supermarket');
  const areaTitle = area && plan.city && area !== plan.city && plan.categoryTerms.length
    ? plan.normalized.replace(new RegExp('^' + plan.city.words.join(' ') + ' | ' + plan.city.words.join(' ') + '$'), '')
    : undefined;
  // Limit this cheap longitude prefilter to the latitude band of the local catalogs.
  const longitudeMargin = (radius + MERGE_METERS) / 70_000;
  for (const index of sources) {
    const categories = namedCategories(index, plan);
    for (const ref of candidates(index, plan, focus, radius, initials)) {
      if (plan.categoryTerms.length && Math.abs(focus.latitude) < 47) {
        const delta = Math.abs(focus.longitude - index.catalog.longitude(ref));
        if (delta < 30 && delta > longitudeMargin) continue;
      }
      const entry = new Entry(index, ref);
      const rating = single ? oneWord(entry, plan.normalized, exact) : relevance(entry, plan, civic, categories, initials);
      if (!rating) continue;
      const point = { latitude: index.catalog.latitude(entry.row), longitude: index.catalog.longitude(entry.row) };
      const distance = distanceMeters(focus, point);
      if (distance <= radius + MERGE_METERS) rated.push({ entry, rank: rating.rank, score: rating.score, distance });
    }
  }
  // The supermarket priority is computed at the final coordinate, after resolving aliases.
  for (const rating of supermarket ? rated : shortlist(rated, limit, radius)) {
    const { entry } = rating;
    if (disputedRow(entry.index, entry.row, entry.place)) continue;
    const { place, name, catalogIds } = entry.canonical();
    // A merged venue displays one category and appears only in the lists it fits.
    if (catalogIds && plan.categoryTerms.length && place.category !== entry.place.category &&
        !plan.categoryTerms.some(term => place.category === term || place.hierarchy.includes(term))) continue;
    const fromArea = catalogIds ? distanceMeters(focus, place.coordinate) : rating.distance;
    if (fromArea > radius || (catalogIds && plan.city && !matchesCity(plan.city, place))) continue;
    if (fromArea <= 350 && supermarket &&
        (entry.place.category === 'supermarket' || /\b(?:(?:super|iper)mercat[oi]|supermarket)\b/.test(entry.name))) rating.score++;
    if (areaTitle && (entry.name === areaTitle || name === areaTitle)) rating.rank = 6;
    matches.push({
      place, name, catalogId: place.id, catalogIds, rank: rating.rank, score: rating.score,
      distanceMeters: area ? distanceMeters(center, place.coordinate) : fromArea, distance: fromArea,
    });
  }
  return matches;
}
