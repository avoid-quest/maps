import type { Coordinate, Place, Stop } from '../domain/types';
import { GTT_ATTRIBUTION, GTT_URL } from '../transit-data/board-model';
import { catalogStops, catalogVersion, lineDestinations, lineDirections, lineType, prepareCatalogStops } from '../transit-data/stop-catalog';
import { distanceMeters, normalize } from './geo';
import { deferredSearchData, prepareInSlices } from './search-preparation';
import { RAIL_PILOT_DATA, type RailPilotStation } from './transitous-stations';

/** Stops and lines named by a search, from the bundled GTT stop catalog (no request leaves the device). */
export interface TransitSearch {
  /** The stop whose code was typed ("472", "fermata 472"). */
  code: Stop | null;
  /** A line typed by name ("15", "M1", "linea 4") and its stops nearest the reference point. */
  line: { name: string; stops: Stop[] } | null;
  /** Stops whose names contain every typed word, nearest first. */
  named: Stop[];
  /** The query asked for transport explicitly ("fermata …", "linea …"), so these lead the results. */
  explicit: boolean;
  /** A bare short number also matches a stop code. Lead with the line and retain the stop below it. */
  preferLine?: boolean;
}

export const EMPTY_TRANSIT_SEARCH: TransitSearch = { code: null, line: null, named: [], explicit: false };
const STOP_WORDS = new Set(['fermata', 'fermate', 'stop']);
const METRO_WORDS = new Set(['metro', 'metropolitana', 'm1']);
const LINE_WORDS = new Set(['linea', 'linee', 'line', 'bus', 'autobus', 'tram', ...METRO_WORDS]);
const DIRECTION_WORDS = new Set(['verso', 'direzione', 'direz', 'dir', 'per']);
const NEARBY_METERS = 1800;
/** Generic station requests should not send users to another metropolitan area. */
export const STATION_SEARCH_RADIUS_METERS = 30_000;
/** Nearby stops offered for a line. */
export const LINE_STOP_LIMIT = 3;
const NAMED_LIMIT = 3;

const CODE_OR_LINE = /^(?:\d{1,5}|[a-z]{1,2}\d{1,4}[a-z]?|\d{1,4}[a-z]|spx|vex)$/;
const COMPOUND_LINE = /^(?:star ?[12]|16 ?c[ds])$/;
const STOP_NUMBER = /^\d{1,6}$/;
const NEARBY = /(?:^| )(?:(?:piu )?vicin[aoei](?: a me| qui)?|qui(?: vicin[aoei]| intorno)?|nelle vicinanze|nei (?:dintorni|pressi)|in (?:questa )?zona|intorno a me|near me)$/;
const justNearby = (words: string[]) => NEARBY.exec(words.join(' '))?.index === 0;
// GTFS publishes distinct routes "13" vs "13+" and "58" vs "58/".
const lineSuffix = (query: string) => query.match(/\d([+/])(?=\s|[-=]?>|[→➜]|$)/)?.[1] ?? '';

function stopByCode(code: string, stops = catalogStops()) {
  const index = indexFor(stops);
  // Checking a pasted address must not force completion of the full text index.
  return index.ready() ? index.read().codes.get(code) : stops.find(stop => stop.code === code);
}

/** A number before a name is usually an address. Accept only the complete published GTT label. */
export function isPublishedStopLabel(query: string, stops?: readonly Stop[]): boolean {
  const label = /^(?:fermata\s+)?(\d{1,6})(?:\s*[-–—]\s*|\s+)(.+)$/i.exec(query.trim());
  if (!label || !/[a-z]/i.test(label[2]!)) return false;
  const stop = stopByCode(label[1]!, stops);
  return !!stop && normalize(stopTitle(stop)) === normalize(label[2]!);
}

// Only rewrite these spellings within a metro request. A number in an ordinary address must survive.
function metroSpelling(name: string) {
  return name.replace(/\b18 dicembre\b/, 'xviii dicembre').replace(/\bitalia 61\b/, 'italia61')
    .replace(/\bprincipi d(?:i)? acaja\b/, 'principi acaja');
}

/** “Marconi M1” names a station, while “Bar Metro” can be a business.
 * Check against the active package without forcing the full index to finish. */
function isMetroStation(name: string, stops = catalogStops()) {
  const index = indexFor(stops);
  const candidates = index.ready() ? index.read().lines.get('m1')?.stops ?? [] : stops;
  return candidates.some(stop => stop.lines.includes('M1') && withoutMetro(normalize(stopTitle(stop))) === name);
}

function metroSuffix(words: string[], stops?: readonly Stop[]) {
  const mode = words.findIndex(word => METRO_WORDS.has(word));
  if (mode <= 0) return;
  const tail = words.slice(mode + 1);
  const qualifier = tail.join(' ').replace(NEARBY, '');
  if (qualifier && !/^(?:a |di )?torino$/.test(qualifier)) return;
  const title = metroSpelling(words.slice(0, mode).join(' ')
    .replace(/^(?:stazione|fermata) (?:di )?| (?:stazione|fermata)$/g, '')
    .replace(/^torino | (?:a |di )?torino$/g, ''));
  if (isMetroStation(title, stops)) return ['metro', ...title.split(' '), ...tail];
}

// Asking for times can identify a boarding point. Only an explicit board action fetches departures.
const BOARD_REQUEST = '(?:(?:orario?|tabellone)(?: (?:di )?(?:partenz[ae]|arriv[oi]))?|partenz[ae]|arriv[oi]|binario?)';
const BOARD_PREFIX = new RegExp('^' + BOARD_REQUEST + '(?: (?:di|dei|degli|del|della|delle))?(?: |$)');
const BOARD_SUFFIX = new RegExp(' ' + BOARD_REQUEST + '$');
export function timetableTarget(text: string) {
  return text.replace(BOARD_PREFIX, '').replace(BOARD_SUFFIX, '');
}

/** Reuse the same interpretation for the local lookup and the geocoder privacy gate. */
function transitWords(query: string, stops?: readonly Stop[]) {
  const text = normalize(query.replace(/[-=]?>|[→➜]/g, ' verso '))
    .replace(/\bin direzione\b/g, 'direzione')
    .replace(/^((?:(?:piu )?vicin[aoei]|intorno) a me|near me) (.+)$/, '$2 $1');
  const target = timetableTarget(text);
  const words = target.split(' ').filter(Boolean);
  const operator = words[0] === 'gtt';
  if (operator) words.shift();
  const first = words[0] ?? '';
  if (/^(?:staz(?:ione|ioni)?|line[ae])$/.test(first)) {
    const mode = /^(?:di|del|della|1)$/.test(words[1] ?? '') ? 2 : 1;
    if (METRO_WORDS.has(words[mode] ?? '')) return words.slice(mode);
  }
  const namedMetro = metroSuffix(words, stops);
  if (namedMetro) return namedMetro;
  if (LINE_WORDS.has(first) || STOP_WORDS.has(first)) {
    if (words[1] === 'gtt') words.splice(1, 1);
    const mode = /^(?:del|della|dell)$/.test(words[1] ?? '') ? 2 : 1;
    return STOP_WORDS.has(first) && LINE_WORDS.has(words[mode] ?? '') ? words.slice(mode) : words;
  }
  if (first === 'mezzi') {
    const rest = words.slice(words[1] === 'pubblici' ? 2 : 1);
    if (!rest.length || justNearby(rest)) return ['fermate', ...rest];
  }
  if (STOP_NUMBER.test(first)) {
    if (words.length > 1 && isPublishedStopLabel(query, stops)) return ['fermata', ...words];
    // Two GTT stops have six-digit codes. Keep unrelated international postcodes searchable.
    if (words.length === 1 && first.length === 6 && stopByCode(first, stops)) return ['fermata', first];
  }
  const length = COMPOUND_LINE.test(words.slice(0, 2).join(' ')) ? 2 : 1;
  if (CODE_OR_LINE.test(first) || COMPOUND_LINE.test(words.slice(0, length).join(' '))) {
    if (justNearby(words.slice(length)) && transitIndex(stops ?? catalogStops()).lines.has(words.slice(0, length).join('') + lineSuffix(query))) {
      return ['linea', ...words];
    }
    if ((words[length] === 'in' || LINE_WORDS.has(words[length] ?? '')) &&
      DIRECTION_WORDS.has(words[length + 1] ?? '')) words.splice(length, 1);
    const qualifier = words[length] ?? '';
    const stop = STOP_WORDS.has(qualifier);
    if (stop && /^\d{3,5}$/.test(first)) return ['fermata', first, ...words.slice(2)];
    if (DIRECTION_WORDS.has(qualifier) || stop) return ['linea', ...words];
    if (operator && !qualifier) return words;
    if (target !== text && !qualifier) {
      const index = transitIndex(stops ?? catalogStops());
      const suffix = lineSuffix(query);
      if (index.lines.has(words.join('') + suffix) || (!suffix && index.codes.has(first))) return words;
    }
  }
  if (operator) return ['fermata', ...words];
  // “Orari U2” and “Orari Bar Metro” may be businesses. Require an explicit transport target.
  return text === target ? words : text.split(' ');
}

/**
 * The query asks for transport and is answered only from the bundled catalog: it starts with a stop
 * or line word ("fermata", "stop", "linea", "bus", "tram", "metro", …) or is one code-or-line-shaped
 * token ("472", "M1", "10N"). Such text never goes to an online geocoder.
 */
export function isTransitQuery(query: string): boolean {
  const tokens = transitWords(query);
  if (!tokens.length) return false;
  return STOP_WORDS.has(tokens[0]!) || LINE_WORDS.has(tokens[0]!) || (tokens.length === 1 && CODE_OR_LINE.test(tokens[0]!))
    || COMPOUND_LINE.test(tokens.join(' '));
}

/** Remove the operator's prefix only when its code is displayed separately. */
export function stopTitle(stop: Pick<Stop, 'name' | 'code'>): string {
  const match = /^fermata\s+(\d+)\s*-\s*(.+)$/i.exec(stop.name.trim());
  return match && match[1] === stop.code ? match[2]! : stop.name;
}

const lineKey = (name: string) => name.toLowerCase().replace(/\s+/g, '');
const withoutMetro = (label: string) => label.replace(/^metro /, '');
interface LocatedStop { stop: Stop; distance: number }
const closestFirst = (a: LocatedStop, b: LocatedStop) => a.distance - b.distance || a.stop.id.localeCompare(b.stop.id);
const byDistance = (stops: readonly Stop[], center: Coordinate) => stops
  .map(stop => ({ stop, distance: distanceMeters(center, stop.coordinate) }))
  .sort(closestFirst);

interface StopName { words: string[]; stops: Stop[] }
interface NameIndex { groups: StopName[]; prefixes: Map<string, StopName[]> }

// Opposite platforms often share a title. Compare the words once, then rank each stop
// independently so the chosen mode and the map position can distinguish the platforms.
function* buildNames(stops: readonly Stop[]): Generator<void, NameIndex> {
  const titles = new Map<string, StopName>();
  const prefixes = new Map<string, StopName[]>();
  let count = 0;
  for (const stop of stops) {
    const title = stopTitle(stop);
    let group = titles.get(title);
    if (!group) {
      group = { words: normalize(title).split(' '), stops: [] };
      titles.set(title, group);
      for (const word of group.words) {
        if (word.length < 2) continue;
        const key = word.slice(0, 2);
        const bucket = prefixes.get(key);
        if (!bucket) prefixes.set(key, [group]);
        else if (bucket[bucket.length - 1] !== group) bucket.push(group);
      }
    }
    group.stops.push(stop);
    if (++count % 128 === 0) yield;
  }
  return { groups: [...titles.values()], prefixes };
}

/** Every query word must match. Use the smallest available prefix and check all words afterwards. */
function candidates(index: NameIndex, words: string[]) {
  let matches = index.groups;
  for (const word of words) {
    if (word.length < 2) continue;
    const bucket = index.prefixes.get(word.slice(0, 2));
    if (!bucket) return [];
    if (bucket.length < matches.length) matches = bucket;
  }
  return matches;
}

interface Line { name: string; stops: Stop[] }
function* buildTransitIndex(stops: readonly Stop[]) {
  const codes = new Map<string, Stop>();
  const lines = new Map<string, Line>();
  const published = new Map<string, Line>();
  let count = 0;
  for (const stop of stops) {
    codes.set(stop.code, stop);
    for (const name of stop.lines) {
      let line = published.get(name);
      if (!line) {
        const key = lineKey(name);
        line = lines.get(key) ?? { name, stops: [] };
        published.set(name, line);
        lines.set(key, line);
      }
      line.stops.push(stop);
    }
    if (++count % 128 === 0) yield;
  }
  // A line or code can be used while the more expensive title index is still warming.
  return { codes, lines, stops, names: deferredSearchData(() => buildNames(stops)) };
}

// Search and preparation share one iterator per immutable list. A package switch makes the old
// index unreachable from new searches even if a preparation slice is still in progress.
const makeIndex = (stops: readonly Stop[]) => deferredSearchData(() => buildTransitIndex(stops));
const indexes = new WeakMap<readonly Stop[], ReturnType<typeof makeIndex>>();
function indexFor(stops: readonly Stop[]) {
  let index = indexes.get(stops);
  if (!index) { index = makeIndex(stops); indexes.set(stops, index); }
  return index;
}
function transitIndex(stops: readonly Stop[]) {
  return indexFor(stops).read();
}

let preparation: { hash: string; promise: Promise<void> } | undefined;
/** Warm just the stop index on search focus. No SQLite import, network or timetable check. */
export function prepareTransitSearch(): Promise<void> {
  const hash = catalogVersion().packageHash;
  if (preparation?.hash === hash) return preparation.promise;
  const promise = prepareInSlices((function* () {
    const stops = yield* prepareCatalogStops();
    const index = yield* indexFor(stops).prepare();
    yield* index.names.prepare();
  })()).finally(() => {
    if (preparation?.promise === promise) preparation = undefined;
  });
  preparation = { hash, promise };
  return promise;
}

/** Tap on a map label. Keep both sides of the street if the label is ambiguous. */
export function nearbyNamedStops(name: string, coordinate: Coordinate): Stop[] {
  const target = withoutMetro(normalize(name));
  if (!target) return [];
  const stops = catalogStops();
  const index = indexes.get(stops);
  const names = index?.ready() ? index.read().names : undefined;
  // A map tap must not synchronously build either index.
  const matches = names?.ready()
    ? candidates(names.read(), target.split(' ')).filter(group => withoutMetro(group.words.join(' ')) === target)
      .flatMap(group => group.stops)
    : stops.filter(stop => Math.abs(stop.coordinate.latitude - coordinate.latitude) <= 0.001
      && withoutMetro(normalize(stopTitle(stop))) === target);
  return byDistance(matches, coordinate).filter(item => item.distance <= 100).map(item => item.stop);
}

function lineStops(line: Line, center: Coordinate) {
  const sorted = byDistance(line.stops, center);
  const nearest = sorted.slice(0, LINE_STOP_LIMIT);
  // Three consecutive stops on the same side of the street can all lead away from the destination.
  // Reserve one slot for a nearby different direction without dropping the closest stop.
  const directions = (stop: Stop) => lineDirections(stop, line.name).flatMap(({ direction }) =>
    direction === 0 || direction === 1 ? [direction] : []);
  const offered = new Set(nearest.flatMap(item => directions(item.stop)));
  if (offered.size === 1) {
    const alternative = sorted.slice(LINE_STOP_LIMIT).find(item => item.distance <= 1000 &&
      directions(item.stop).some(direction => !offered.has(direction)));
    if (alternative) nearest[nearest.length - 1] = alternative;
  }
  return nearest.map(item => item.stop);
}

const matchesWords = (query: string[], words: string[]) =>
  query.every(token => /^\d+$/.test(token) ? words.includes(token) : words.some(word => word.startsWith(token)));

/** Keep only the three visible results. Latitude alone can rule out a more distant stop. */
function nearestNamed(stops: readonly Stop[], center: Coordinate, limited: boolean, mode?: number) {
  const nearest: LocatedStop[] = [];
  let radius = limited ? NEARBY_METERS : Infinity;
  for (const stop of stops) {
    if ((limited && !stop.lines.length) || Math.abs(stop.coordinate.latitude - center.latitude) * 111_000 > radius) continue;
    const distance = distanceMeters(center, stop.coordinate);
    if (distance > radius || (mode !== undefined && !stop.lines.some(name => lineType(name) === mode))) continue;
    nearest.push({ stop, distance });
    nearest.sort(closestFirst);
    if (nearest.length >= NAMED_LIMIT) {
      nearest.length = NAMED_LIMIT;
      radius = nearest[NAMED_LIMIT - 1]!.distance;
    }
  }
  return nearest.map(item => item.stop);
}

/** Qualify an explicit line by stop name or by a published example direction. */
function qualifiedLine(index: ReturnType<typeof transitIndex>, tokens: string[], center: Coordinate): TransitSearch['line'] {
  const compound = tokens.length > 2 ? index.lines.get(tokens.slice(0, 2).join('')) : undefined;
  const split = compound?.name.includes(' ') ? 2 : 1;
  const line = split === 2 ? compound : index.lines.get(tokens[0] ?? '');
  const words = tokens.slice(split);
  if (!line || !words.length) return null;
  const direction = DIRECTION_WORDS.has(words[0]!);
  if (direction || words[0] === 'fermata') words.shift();
  if (!words.length) return null;
  const stops = line.stops.filter(stop => {
    const labels = direction ? lineDestinations(stop, line.name) : [stopTitle(stop)];
    return labels.some(label => matchesWords(words, normalize(label).split(' ')));
  });
  return stops.length ? { name: line.name, stops: lineStops({ name: line.name, stops }, center) } : null;
}

export function searchTransit(query: string, center: Coordinate, stops?: readonly Stop[]): TransitSearch {
  const normalized = transitWords(query, stops).join(' ');
  if (!normalized || (normalized.length < 3 && !isTransitQuery(query))) return EMPTY_TRANSIT_SEARCH;
  const [first, ...tokens] = normalized.split(' ');
  const askedStop = STOP_WORDS.has(first!);
  const askedLine = LINE_WORDS.has(first!);
  const explicit = askedStop || askedLine;
  const metro = METRO_WORDS.has(first!);
  const genericMetro = metro && first !== 'm1' && !tokens.length;
  const index = transitIndex(stops ?? catalogStops());
  const suffix = lineSuffix(query);
  const nearby = explicit && NEARBY.exec(tokens.join(' '));
  if (nearby) tokens.splice(-nearby[0].trim().split(' ').length);
  // Only strip a stop-number prefix. "CASALE N.472" is itself the name of a different stop.
  if (askedStop && /^(?:n|num|numero)$/.test(tokens[0] ?? '') && STOP_NUMBER.test(tokens[1] ?? '')) tokens.shift();
  if (askedLine && tokens.at(-1) === 'torino') {
    const city = tokens.at(-2) === 'a' || tokens.at(-2) === 'di' ? -2 : -1;
    if ((metro && tokens.length === -city) || index.lines.has(tokens.slice(0, city).join('') + suffix)) tokens.splice(city);
  }
  if (metro && (tokens[0] === 'm1' || tokens[0] === '1')) tokens.shift();
  const text = explicit ? tokens.join(' ') : normalized;
  if (suffix && tokens.length) tokens[0] += suffix;
  const key = metro && !text ? 'm1' : lineKey(text) + suffix;
  // Accept a pasted GTT label such as "Fermata 472 - CASTELLO", but reject a conflicting name.
  const number = askedStop ? tokens.find(token => STOP_NUMBER.test(token)) : text;
  const candidate = !askedLine && !suffix && number && STOP_NUMBER.test(number) ? index.codes.get(number) : undefined;
  const code = candidate && (!nearby || distanceMeters(center, candidate.coordinate) <= NEARBY_METERS)
    && (!askedStop || matchesWords(tokens.filter(word => word !== number), normalize(stopTitle(candidate)).split(' '))) ? candidate : null;
  // "Fermata 4" asks for a code. "Fermate 4" can also mean the boarding points for line 4.
  const plural = first === 'fermate';
  const serving = (askedStop && !plural) || (metro && key !== 'm1') ? undefined : index.lines.get(key);
  const line = serving ? { name: serving.name, stops: lineStops(serving, center) }
    : metro && DIRECTION_WORDS.has(tokens[0] ?? '') ? qualifiedLine(index, ['m1', ...tokens], center)
      : askedLine && !metro ? qualifiedLine(index, tokens, center) : null;
  if (line && (nearby || genericMetro)) {
    const radius = nearby ? NEARBY_METERS : STATION_SEARCH_RADIUS_METERS;
    line.stops = line.stops.filter(stop => distanceMeters(center, stop.coordinate) <= radius);
    if (!line.stops.length) return { ...EMPTY_TRANSIT_SEARCH, explicit, code };
  }
  const preferLine = !!line && !!code && (plural || !explicit && /^\d{1,2}$/.test(text));
  const answer = { code, line, named: [] as Stop[], explicit, ...(preferLine ? { preferLine } : {}) };
  if (line || code || /^\d+$/.test(text)) return answer;
  const generic = explicit && !text;
  const limited = generic || !!nearby;
  if (!generic && text.length < 3) return answer;
  const mode = metro ? 1 : first === 'tram' ? 0 : first === 'bus' || first === 'autobus' ? 3 : undefined;
  const words = (metro ? metroSpelling(text) : text).split(' ').filter(token => token !== 'di' && (token !== 'torino' || text === 'torino'));
  const leadingNumber = explicit && STOP_NUMBER.test(words[0] ?? '') ? words[0] : undefined;
  const matching = generic ? index.stops : candidates(index.names.read(), words).filter(group => {
    // A conflicting code or line must not fall through to a building number. "66 MARTIRI" is a real title.
    if (leadingNumber && group.words[0] !== leadingNumber) return false;
    return words.length && matchesWords(words, group.words);
  }).flatMap(group => group.stops);
  return { ...answer, named: nearestNamed(matching, center, limited, mode) };
}

/** A station can be a route endpoint without opening its online board. */
export function stationAsPlace(station: RailPilotStation): Place {
  return {
    id: `rail:${station.key}`, name: station.name, kind: 'place', category: 'station',
    coordinate: { ...station.coordinate }, source: 'Transitous',
    attributions: [
      `${RAIL_PILOT_DATA.attribution} · ${RAIL_PILOT_DATA.sourcesUrl}`,
      `Stazione verificata il ${RAIL_PILOT_DATA.verifiedAt}`,
    ],
  };
}

/** The planner, saved trips and spoken endpoint labels use just the title.
 * Put the public code first so it survives truncation on narrow screens. */
export function stopAsPlace(stop: Stop, requestedLine?: string): Place {
  const line = requestedLine && stop.lines.includes(requestedLine) ? requestedLine : stop.lines[0];
  const direction = line && lineDestinations(stop, line).map(name => name.replace(/^METRO /, '').replace(/,\s*$/, '')).join(' / ');
  const title = stopTitle(stop);
  return {
    id: `stop:${stop.id}`, name: stop.code ? `${stop.code} · ${title}` : title, coordinate: { ...stop.coordinate }, category: 'Fermata GTT',
    address: direction ? `Linea ${line} verso ${direction}`
      : stop.lines.length ? `Linee ${stop.lines.slice(0, 6).join(', ')}` : undefined,
    source: 'GTT', attributions: [`${GTT_ATTRIBUTION} (${GTT_URL})`],
  };
}

/** Keep endpoint order consistent with the search results, including ambiguous short line numbers. */
export function endpointStops(transit: TransitSearch): Stop[] {
  const code = transit.code ? [transit.code] : [];
  const line = transit.line?.stops ?? [];
  const stops = transit.preferLine ? [...line, ...code, ...transit.named] : [...code, ...line, ...transit.named];
  return stops.filter((stop, index) => stops.findIndex(other => other.id === stop.id) === index);
}
