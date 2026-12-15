import { districtCities, searchCities } from '../data/osm-manifest.json';
import type { Place } from '../domain/types';
import { distanceMeters, normalize } from './geo';
import { italianTown } from './italian-towns';
import { LOCAL_SEARCH_RADIUS_METERS } from './place-coverage';
import type { Locality, QueryPlan } from './search-language';
import { cityKey, splitWords } from './street-index-language';
import { RAIL_PILOT_STATIONS } from './transitous-stations';

type Span = NonNullable<QueryPlan['locality']>;
type City = [name: string, kind: string, aliases: string[] | null, id: number, x: number, y: number];

// Keep planning independent of the street directory. The manifest contains
// the same OSM nodes with only the fields needed to locate a category.
const cities = new Map<string, Locality>();
const districtTowns: Record<string, string> = districtCities;
const prefixes = new Map<string, Locality | null>();
for (const [name, kind, aliases, id, x, y] of searchCities as City[]) {
  const locality: Locality = {
    name, kind, id: 'node/' + id, coordinate: { longitude: x / 1e6, latitude: y / 1e6 },
    radiusMeters: kind === 'city' ? LOCAL_SEARCH_RADIUS_METERS : kind === 'town' ? 3000 : 1500,
    words: splitWords(normalize(name)),
  };
  for (const spelling of [name, ...(aliases ?? [])]) {
    const key = normalize(spelling);
    cities.set(key, locality);
    for (let i = 4; i < key.length; i++) {
      const prefix = key.slice(0, i);
      prefixes.set(prefix, (prefixes.has(prefix) && prefixes.get(prefix) !== locality) ? null : locality);
    }
  }
}

/** A complete city at an edge of a business title is also a location
 * qualifier. The listing may spell it differently (e.g. Turin/Torino). */
export function titleInCity(query: string) {
  const words = splitWords(query);
  for (let size = Math.min(3, words.length - 1); size; size--) {
    const suffix = cities.get(words.slice(-size).join(' '));
    if (suffix) return { city: suffix, title: words.slice(0, -size).join(' ').replace(/ (?:a|di)$/, '') };
    const prefix = cities.get(words.slice(0, size).join(' '));
    if (prefix) return { city: prefix, title: words.slice(size).join(' ') };
  }
}

/** Prefer a complete municipality over a shorter prefix or a name
 * inside it. "San Donato Milanese" is not the San Donato district. */
function townSpan(tokens: string[], street: number, neighborhood: Span | null, end: number): Span | undefined {
  if (tokens.length < 2) return;
  if (tokens[end - 1] === 'storico' && tokens[end - 2] === 'centro') end -= 2;
  else if (tokens[end - 1] === 'centro') end--;
  for (let size = Math.min(7, tokens.length - 1, end); size > 0; size--) {
    for (const start of [end - size, 0]) {
      // "Via Milano" is a street. "Piazza Armerina" is a complete municipality.
      if (street >= 0 && (street < start || street >= start + size)) continue;
      if (neighborhood && !(start <= neighborhood.start && start + size >= neighborhood.end &&
          size > neighborhood.end - neighborhood.start)) continue;
      const key = tokens.slice(start, start + size).join(' ');
      const town = italianTown(key);
      if (!town) continue;
      const [name, , , seat, latitude, longitude, , , , large] = town;
      const canonical = normalize(name);
      // The local parser also handles district and province qualifiers.
      if (cities.has(canonical)) return;
      const article = start > 0 && tokens[start - 1] === 'nel' && key.startsWith('comune di ');
      return { start: article ? start - 1 : start, end: start + size, locality: {
        id: 'geonames:' + seat, name, kind: large ? 'city' : 'town', coordinate: { latitude, longitude },
        radiusMeters: large ? LOCAL_SEARCH_RADIUS_METERS : 3000, words: splitWords(canonical),
      } };
    }
  }
}

function citySpan(tokens: string[], street: number, neighborhood: Span | null, nearby: boolean): Span | undefined {
  for (let size = Math.min(3, tokens.length - 1); size > 0; size--) {
    for (let start = 0; start + size <= tokens.length; start++) {
      const end = start + size;
      // Keep Cit Turin together. The Torino in Via Torino is a street name.
      if (neighborhood && neighborhood.start < end && start < neighborhood.end) continue;
      if (street >= 0 && (start === street + 1 || (start > street && /^\d/.test(tokens[end] ?? '')))) continue;
      const key = tokens.slice(start, end).join(' ');
      // “Caffè Villar vicino a me” must not silently switch to Villarbasse.
      const locality = cities.get(key) ?? (!nearby && street < 0 && (end === tokens.length || !start) && prefixes.get(key));
      if (locality) return { locality, start, end };
    }
  }
}

// The same published coordinates as the departure board. A kilometre is
// a straight-line discovery radius, never a promise about walking time.
type StationName = { locality: Locality; words: string[]; needsLabel: boolean };
const stations = new Map<string, StationName[]>();
for (const { key, name, coordinate } of RAIL_PILOT_STATIONS) {
  const full = normalize(name);
  const short = full.replace(/^torino /, '');
  const locality: Locality = { id: 'rail:' + key, name, kind: 'station', coordinate, radiusMeters: 1000, words: splitWords(full) };
  // “Lingotto” and “Collegno” are also places in their own right.
  const needsLabel = !short.includes(' ') || cities.has(short);
  for (const label of full === short ? [full] : [full, short + ' torino', short]) {
    const words = splitWords(label);
    const entries = stations.get(words[0]!) ?? [];
    entries.push({ locality, words, needsLabel });
    stations.set(words[0]!, entries);
  }
}
for (const entries of stations.values()) entries.sort((a, b) => b.words.length - a.words.length);

/** Only complete labels are rail requests. “Stazione di servizio” and a
 * business with “treno” in its name must keep the rest of the query. */
export function isRailLabel(text: string) {
  return /^(?:staz(?:ione|ioni)?|f ?s|tren[oi])$/.test(text) ||
    /^(?:staz(?:ione|ioni)?|fermat[ae]) (?:ferroviari[ae]|f ?s|(?:(?:del|dei) )?tren[oi])$/.test(text);
}

function stationSpan(tokens: string[]) {
  for (let at = 0; at < tokens.length; at++) {
    const entries = stations.get(tokens[at]!);
    if (!entries) continue;
    for (const { words, locality, needsLabel } of entries) {
      if (!words.every((word, i) => tokens[at + i] === word)) continue;
      const before = tokens[at - 1] === 'di' || tokens[at - 1] === 'a' ? at - 1 : at;
      const after = at + words.length;
      let start = at, end = after;
      // Take the longest complete label on each side, e.g. “stazione dei treni di …” or “… FS”.
      for (let size = 1; size <= 3; size++) {
        if (before >= size && isRailLabel(tokens.slice(before - size, before).join(' '))) start = before - size;
        if (after + size <= tokens.length && isRailLabel(tokens.slice(after, after + size).join(' '))) end = after + size;
      }
      const qualified = start !== at || end !== after;
      if (needsLabel && !qualified) continue;
      return { locality, start, end, qualified };
    }
  }
}

const CENTRAL_AREA = /(?:^| )(?:(?:in|nel|vicin[oaie] al|intorno al) )?centro(?: storico)?(?: (?:a|di))?$/;

/** Strip the location only for the category interpretation. Keep every typed
 * word for a business, street, rail station or online name lookup. */
export function categoryScope(tokens: string[], street: number, neighborhood: Span | null, nearby = false, end = tokens.length) {
  const station = street < 0 && tokens.length >= 2 ? stationSpan(tokens) : undefined;
  const town = !station && !nearby ? townSpan(tokens, street, neighborhood, end) : undefined;
  if (town) neighborhood = null;
  const city = town ?? (station ? undefined : citySpan(tokens, street, neighborhood, nearby));
  const area = station ?? neighborhood ?? city ?? null;
  const spans = [station ?? neighborhood, city].filter((span): span is Span => !!span).sort((a, b) => a.start - b.start);
  const parts: string[] = [];
  let at = 0;
  for (const span of spans) {
    let before = tokens.slice(at, span.start).join(' ');
    if (span === city) before = before.replace(CENTRAL_AREA, '');
    parts.push(before.replace(/(?:^| )(?:in zona|nel quartiere|nel comune di|(?:in |nel )?centro (?:a|di)|(?:(?:piu )?vicin[oaie]|intorno) (?:a|alla)|(?:nei dintorni|nei pressi|nelle vicinanze) (?:di|della)|in|a|alla|di|zona|presso(?: la)?)$/, ''));
    at = span.end;
    if (span === city && tokens[at] === 'centro' && tokens[at + 1] !== 'commerciale' && at !== neighborhood?.start) {
      at += tokens[at + 1] === 'storico' ? 2 : 1;
    }
    if (span === city && tokens[at] === 'to') at++;
  }
  parts.push(tokens.slice(at).join(' '));
  const text = parts.filter(Boolean).join(' ');
  // Only a complete municipality and a matching OSM district node can
  // settle the query locally. A prefix, another city or a brand still
  // needs normal name matching.
  const complete = city && cities.get(tokens.slice(city.start, city.end).join(' ')) === city.locality;
  const namedDistrict = neighborhood && complete && /^(?:quartiere|zona)?$/.test(text) &&
    districtTowns[neighborhood.locality.id.replace(/^osm:node:/, '')] === city.locality.name
    ? neighborhood.locality.words.join(' ') : undefined;
  const cityCenter = (complete || town) && !neighborhood && !text && tokens.includes('centro') ? city?.locality : undefined;
  const railId = station?.qualified ? station.locality.id : undefined;
  const railCity = complete && !neighborhood && city.locality.name === 'Torino';
  return { area, city: city?.locality, text, namedDistrict, cityCenter, railId, railCity };
}

/** A nearby node can stand in for missing location data. An explicit city
 * on a listing takes precedence over proximity or a city in the shop name. */
export function matchesCity(city: Locality, { address, coordinate }: Pick<Place, 'address' | 'coordinate'>) {
  if (address) {
    const tail = address.split(',').at(-1)!.trim().replace(/^\d{5}\s*/, '').replace(/\s*\((?:to|torino|turin)\)$/i, '');
    const key = cityKey(tail);
    const supplied = cities.get(key);
    if (supplied) return supplied === city;
    if (city.id.startsWith('geonames:') && city.words.join(' ') === key) return true;
    if (address.includes(',') && /^[a-z ]{3,}$/.test(key)) return false;
  }
  return distanceMeters(city.coordinate, coordinate) <= city.radiusMeters;
}

export function categoryRadius(plan: QueryPlan) {
  if (plan.nearbyName) return LOCAL_SEARCH_RADIUS_METERS;
  if (!plan.categoryTerms.length || plan.namedHospital || plan.ambiguousLandmark) return null;
  // Large centres often sit at the edge of town. Keep the usual municipal
  // address check and the smaller radius for a particular district or station.
  if (plan.city && plan.locality?.locality === plan.city && plan.categoryTerms.includes('mall')) return LOCAL_SEARCH_RADIUS_METERS;
  // An explicit street can continue beyond a city's central search radius.
  if (plan.pharmacyStreet && !plan.nearMe && plan.locality?.locality === plan.city) return null;
  return plan.locality?.locality.radiusMeters ?? LOCAL_SEARCH_RADIUS_METERS;
}
