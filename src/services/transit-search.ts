import type { Coordinate, Place, Stop, StopMode } from '../domain/types';
import { distanceMeters, normalize } from './geo';
import { MATO_SOURCE, MATO_URL, type LineStops } from './mato-transit';
import { RAIL_PILOT_DATA, type RailPilotStation } from './transitous-stations';

/**
 * What a typed query asks of public transport, read from its words alone. Stop codes and stop
 * names are then looked up in the list on the device and lines on MATO; the typed text itself is
 * never sent there.
 */
export interface TransitIntent {
  /** Transport words or a code/line-shaped query: answered only by transport lookups, never a geocoder. */
  only: boolean;
  /** The query asked for transport explicitly ("fermata …", "linea …"), so stops lead the results. */
  explicit: boolean;
  /** A public stop code; its stop must also carry every word in `words`. */
  code?: { value: string; words: string[] };
  /** A line by public name, qualified by a direction (headsign) or by stop names. */
  line?: { name: string; words: string[]; direction: boolean };
  /** Stops named by every word, among the listed stops around the map centre. */
  named?: { words: string[]; mode?: StopMode };
  /** Limit results to about 1.8 km ("vicino a me", "in zona"). */
  nearby: boolean;
  /** A bare short number: lead with the line and keep the stop code below it. */
  preferLine?: boolean;
  /** "metro Torino": the line anywhere, not only near the map. */
  citywide?: boolean;
}

/** Stops and lines named by a search, resolved from the stop list and MATO's line answer. */
export interface TransitSearch {
  /** The stop whose code was typed ("472", "fermata 472"). */
  code: Stop | null;
  /** A line typed by name ("15", "M1", "linea 4") and its stops nearest the reference point. */
  line: { name: string; mode?: StopMode; stops: Stop[] } | null;
  /** Stops whose names contain every typed word, nearest first. */
  named: Stop[];
  explicit: boolean;
  preferLine?: boolean;
}
export const EMPTY_TRANSIT_SEARCH: TransitSearch = { code: null, line: null, named: [], explicit: false };

const STOP_WORDS = new Set(['fermata', 'fermate', 'stop']);
const METRO_WORDS = new Set(['metro', 'metropolitana', 'm1']);
const MODE_WORDS: Record<string, StopMode> = { bus: 'bus', autobus: 'bus', tram: 'tram', metro: 'metro', metropolitana: 'metro', m1: 'metro' };
const LINE_WORDS = new Set(['linea', 'linee', 'line', ...Object.keys(MODE_WORDS)]);
const DIRECTION_WORDS = new Set(['verso', 'direzione', 'direz', 'dir', 'per']);
const LINKING = new Set(['di', 'del', 'della', 'dell', 'dello', 'dei', 'degli', 'delle', 'gtt', 'n', 'num', 'numero']);
const NEARBY_METERS = 1800;
/** Generic metro requests should not send users to another metropolitan area. */
export const STATION_SEARCH_RADIUS_METERS = 30_000;
export const LINE_STOP_LIMIT = 3;
const NAMED_LIMIT = 3;

const CODE_OR_LINE = /^(?:\d{1,5}|[a-z]{1,2}\d{1,4}[a-z]?|\d{1,4}[a-z]|spx|vex)$/;
const COMPOUND_LINE = /^(?:star ?[12]|16 ?c[ds])$/;
const STOP_NUMBER = /^\d{1,6}$/;
const NEARBY = /(?:^| )(?:(?:piu )?vicin[aoei](?: a me| qui)?|qui(?: vicin[aoei]| intorno)?|nelle vicinanze|nei (?:dintorni|pressi)|in (?:questa )?zona|intorno a me|near me)$/;
const CITY = /(?:^| )(?:a |di )?torino$/;
// GTFS publishes distinct routes "13" vs "13+" and "58" vs "58/".
const lineSuffix = (query: string) => query.match(/\d([+/])(?=\s|[-=]?>|[→➜]|$)/)?.[1] ?? '';

// Asking for times can identify a boarding point. Only an explicit board action fetches departures.
const BOARD_REQUEST = '(?:(?:orario?|tabellone)(?: (?:di )?(?:partenz[ae]|arriv[oi]))?|partenz[ae]|arriv[oi]|binario?)';
const BOARD_PREFIX = new RegExp('^' + BOARD_REQUEST + '(?: (?:di|dei|degli|del|della|delle))?(?: |$)');
const BOARD_SUFFIX = new RegExp(' ' + BOARD_REQUEST + '$');
export function timetableTarget(text: string) {
  return text.replace(BOARD_PREFIX, '').replace(BOARD_SUFFIX, '');
}

/** A pasted public label such as "Fermata 472 - CASTELLO". */
export function isPublishedStopLabel(query: string): boolean {
  const label = /^(?:fermata\s+)?(\d{1,6})\s*[-–—]\s*(.+)$/i.exec(query.trim());
  return !!label && /[a-z]/i.test(label[2]!) && !/\/\/|www\.|@/i.test(label[2]!);
}

// Only rewrite these spellings within a metro request. A number in an ordinary address must survive.
const metroSpelling = (words: string[]) => words.join(' ').replace(/\b18 dicembre\b/, 'xviii dicembre')
  .replace(/\bitalia 61\b/, 'italia61').replace(/\bprincipi d(?:i)? acaja\b/, 'principi acaja').split(' ').filter(Boolean);
const meaningful = (words: string[]) => words.filter(word => !LINKING.has(word));

function lineToken(words: string[], query: string) {
  const pair = words.slice(0, 2).join(' ');
  const size = COMPOUND_LINE.test(pair) ? 2 : CODE_OR_LINE.test(words[0] ?? '') ? 1 : 0;
  return size ? { name: words.slice(0, size).join(size === 2 ? ' ' : '') + lineSuffix(query), size } : undefined;
}

/** A line followed by a direction or a stop name; anything else is not a line request. */
function qualifiedLine(name: string, rest: string[]): TransitIntent['line'] | undefined {
  let words = rest;
  if ((words[0] === 'in' || LINE_WORDS.has(words[0] ?? '')) && DIRECTION_WORDS.has(words[1] ?? '')) words = words.slice(1);
  if (DIRECTION_WORDS.has(words[0] ?? '')) return { name, words: meaningful(words.slice(1)), direction: true };
  if (STOP_WORDS.has(words[0] ?? '')) return { name, words: meaningful(words.slice(1)), direction: false };
  return undefined;
}

function metroIntent(rest: string[], base: Omit<TransitIntent, 'only' | 'explicit'>): TransitIntent {
  let words = rest;
  if (words[0] === 'm1' || words[0] === '1') words = words.slice(1);
  if (DIRECTION_WORDS.has(words[0] ?? '') || (words[0] === 'in' && DIRECTION_WORDS.has(words[1] ?? ''))) {
    return { ...base, only: true, explicit: true, line: qualifiedLine('M1', words)! };
  }
  words = meaningful(words.filter(word => word !== 'stazione' && word !== 'stazioni' && word !== 'fermata'));
  if (!words.length) return { ...base, only: true, explicit: true, line: { name: 'M1', words: [], direction: false } };
  return { ...base, only: true, explicit: true, named: { words: metroSpelling(words), mode: 'metro' } };
}

/**
 * Read a query's transport intent without any data. Returns null when the text cannot name a
 * stop or line at all. `only` keeps transport requests away from the online geocoder.
 */
export function parseTransitQuery(query: string): TransitIntent | null {
  let text = normalize(query.replace(/[-=]?>|[→➜]/g, ' verso '))
    .replace(/\bin direzione\b/g, 'direzione')
    .replace(/^((?:(?:piu )?vicin[aoei]|intorno) a me|near me) (.+)$/, '$2 $1');
  if (!text) return null;
  const target = timetableTarget(text);
  const timetable = target !== text;
  text = target;
  const nearbyMatch = NEARBY.exec(text);
  const nearby = !!nearbyMatch && nearbyMatch.index > 0;
  if (nearby) text = text.slice(0, nearbyMatch!.index).trim();
  else if (nearbyMatch) return { only: true, explicit: true, nearby: true, named: { words: [] } };
  const city = CITY.exec(text);
  const citywide = !!city && city.index > 0;
  if (citywide) text = text.slice(0, city!.index).trim();
  let words = text.split(' ').filter(Boolean);
  // The operator's name alone asks for its stops nearby.
  if (words[0] === 'gtt' && words.length === 1) return { only: true, explicit: true, nearby, named: { words: [] } };
  if (words[0] === 'gtt') words = words.slice(1);
  // "stazione (della) metro Marconi", "linea della metropolitana".
  if (/^(?:staz(?:ione|ioni)?|line[ae])$/.test(words[0] ?? '')) {
    const next = /^(?:di|del|della)$/.test(words[1] ?? '') ? 2 : 1;
    if (METRO_WORDS.has(words[next] ?? '')) words = words.slice(next);
  }
  if (words[0] === 'mezzi') {
    const rest = words.slice(words[1] === 'pubblici' ? 2 : 1);
    if (!rest.length) return { only: true, explicit: true, nearby, named: { words: [] } };
  }
  const base = { nearby, ...(citywide ? { citywide } : {}) };
  const first = words[0] ?? '';
  if (!first) return nearby ? { ...base, only: true, explicit: true, named: { words: [] } } : null;

  if (STOP_WORDS.has(first)) {
    let rest = words.slice(1);
    if (/^(?:del|della|dell)$/.test(rest[0] ?? '')) rest = rest.slice(1);
    const plural = first === 'fermate';
    const mode = MODE_WORDS[rest[0] ?? ''];
    if (mode === 'metro') return metroIntent(rest.slice(1), base);
    if (mode || rest[0] === 'linea') {
      const line = lineToken(rest.slice(1), query);
      if (line) return { ...base, only: true, explicit: true, line: { name: line.name, words: [], direction: false } };
      return { ...base, only: true, explicit: true, named: { words: meaningful(rest.slice(1)), ...(mode ? { mode } : {}) } };
    }
    rest = rest.filter(word => !LINKING.has(word));
    const index = rest.findIndex(word => STOP_NUMBER.test(word));
    const number = rest[index];
    if (!number) return { ...base, only: true, explicit: true, named: { words: rest } };
    const others = rest.filter((_, position) => position !== index);
    const line = plural && /^\d{1,2}$/.test(number) && !others.length ? { name: number, words: [], direction: false } : undefined;
    // "fermata Casale N.472" and "fermata 66 Martiri" also name stops: try the words as a name too.
    return {
      ...base, only: true, explicit: true, code: { value: number, words: others },
      ...(others.length ? { named: { words: rest } } : {}), ...(line ? { line, preferLine: true } : {}),
    };
  }

  if (LINE_WORDS.has(first)) {
    const mode = MODE_WORDS[first];
    let rest = words.slice(1);
    if (mode === 'metro') return metroIntent(rest, base);
    if (/^(?:del|della|dell)$/.test(rest[0] ?? '')) rest = rest.slice(1);
    const line = lineToken(rest, query);
    if (!line) return { ...base, only: true, explicit: true, named: { words: meaningful(rest), ...(mode ? { mode } : {}) } };
    const after = rest.slice(line.size);
    const qualified = after.length ? qualifiedLine(line.name, after) ?? { name: line.name, words: meaningful(after), direction: false } : undefined;
    return { ...base, only: true, explicit: true, line: qualified ?? { name: line.name, words: [], direction: false } };
  }

  // "Marconi M1" names a metro station; "Porta Susa metro" may also be a business called Metro.
  const last = words.at(-1)!;
  if (words.length > 1 && METRO_WORDS.has(last)) {
    const intent = metroIntent(words.slice(0, -1), base);
    const station = last === 'm1' || words.includes('stazione') || words.includes('fermata');
    return station ? intent : { ...intent, only: false, explicit: false };
  }

  const line = lineToken(words, query);
  if (line) {
    const after = words.slice(line.size);
    const number = /^\d{1,6}$/.test(words[0]!) ? words[0]! : undefined;
    if (!after.length) {
      // Two published GTT stops have six-digit codes; a lone six-digit number is more often a postcode.
      if (number && number.length === 6) return timetable ? { ...base, only: true, explicit: true, code: { value: number, words: [] } } : null;
      const code = number && !lineSuffix(query) ? { value: number, words: [] } : undefined;
      const short = !!number && number.length <= 2;
      // GTT also publishes four-digit lines (e.g. 3990); MATO answers which one exists.
      const asLine = !number || number.length <= 4 || !!lineSuffix(query);
      // "U2 vicino a me" is more often a shop than a line: look it up without hiding the shop.
      const only = !nearby || !!number || /^m\d/.test(words[0]!);
      return {
        ...base, only, explicit: only && (nearby || timetable),
        ...(code ? { code } : {}), ...(asLine ? { line: { name: line.name, words: [], direction: false } } : {}),
        ...(short && code && asLine ? { preferLine: true } : {}),
      };
    }
    const qualified = qualifiedLine(line.name, after);
    if (qualified) return { ...base, only: true, explicit: true, line: qualified };
    // "472 Castello" can be a public label; "15 marzo" or "2 Via del Porto" usually is not.
    if (number && /[a-z]/.test(after.join(''))) {
      return { ...base, only: isPublishedStopLabel(query), explicit: false, code: { value: number, words: meaningful(after) } };
    }
    return null;
  }
  if (text.length < 3 || /^\d+$/.test(text)) return null;
  return { ...base, only: false, explicit: false, named: { words: meaningful(words) } };
}

/** Text answered by transport lookups alone; it never goes to an online geocoder. */
export function isTransitQuery(query: string): boolean {
  return parseTransitQuery(query)?.only === true;
}

/** What an intent needs: a stop code, a line, and whether stops around the centre are needed. */
export function transitLookups(intent: TransitIntent | null) {
  return {
    code: intent?.code?.value,
    line: intent?.line?.name,
    area: !!intent?.named,
  };
}

/** Remove the operator's prefix only when its code is displayed separately. */
export function stopTitle(stop: Pick<Stop, 'name' | 'code'>): string {
  const match = /^fermata\s+(\d+)\s*-\s*(.+)$/i.exec(stop.name.trim());
  return match && match[1] === stop.code ? match[2]! : stop.name;
}

// Names are matched against thousands of stops of the list on the device: cache one space-padded
// normalized string per stop so per-keystroke matching needs no word-array or closure allocations.
const titles = new WeakMap<Stop, string>();
const pad = (text: string) => ` ${normalize(text).replace(/^metro /, '')} `;
function titleText(stop: Stop): string {
  let value = titles.get(stop);
  if (value === undefined) titles.set(stop, value = pad(stopTitle(stop)));
  return value;
}
const compileTokens = (query: readonly string[]) => query.map(token => /^\d+$/.test(token) ? ` ${token} ` : ` ${token}`);
function matchesTokens(haystack: string, needles: readonly string[]): boolean {
  for (let i = 0; i < needles.length; i++) if (!haystack.includes(needles[i]!)) return false;
  return true;
}
const byDistance = (stops: readonly Stop[], center: Coordinate) => stops
  .map(stop => ({ stop, distance: distanceMeters(center, stop.coordinate) }))
  .sort((a, b) => a.distance - b.distance || a.stop.id.localeCompare(b.stop.id));

/** Three nearest stops, reserving one for a nearby stop in another direction. */
function lineStops(line: LineStops, stops: LineStops['stops'], center: Coordinate): Stop[] {
  const sorted = byDistance(stops.map(item => item.stop), center);
  const nearest = sorted.slice(0, LINE_STOP_LIMIT);
  const directions = (stop: Stop) => line.stops.find(item => item.stop.id === stop.id)?.directions.map(item => item.direction) ?? [];
  const offered = new Set(nearest.flatMap(item => directions(item.stop)));
  if (offered.size === 1) {
    const alternative = sorted.slice(LINE_STOP_LIMIT).find(item => item.distance <= 1000 &&
      directions(item.stop).some(direction => !offered.has(direction)));
    if (alternative) nearest[nearest.length - 1] = alternative;
  }
  return nearest.map(item => item.stop);
}

/** Directions name a published headsign; other words name the boarding stop. */
function resolveLine(intent: NonNullable<TransitIntent['line']>, line: LineStops, center: Coordinate) {
  const words = intent.direction ? metroSpelling(intent.words) : intent.words;
  const needles = compileTokens(words);
  const stops = !needles.length ? line.stops : line.stops.filter(item => intent.direction
    ? item.directions.some(({ headsign }) => matchesTokens(pad(headsign), needles))
    : matchesTokens(titleText(item.stop), needles));
  return stops.length ? { name: line.name, ...(line.mode ? { mode: line.mode } : {}), stops: lineStops(line, stops, center) } : null;
}

/** Combine the answers for an intent. Missing answers leave their part empty. */
export interface TransitAnswers { code?: Stop | null; line?: LineStops | null; area?: readonly Stop[] }
export function resolveTransitSearch(intent: TransitIntent | null, data: TransitAnswers, center: Coordinate): TransitSearch {
  if (!intent) return EMPTY_TRANSIT_SEARCH;
  const within = (stop: Stop, meters: number) => distanceMeters(center, stop.coordinate) <= meters;
  let code = intent.code && data.code && (!intent.code.words.length || matchesTokens(titleText(data.code), compileTokens(intent.code.words))) ? data.code : null;
  if (code && intent.nearby && !within(code, NEARBY_METERS)) code = null;
  let line = intent.line && data.line ? resolveLine(intent.line, data.line, center) : null;
  if (line && (intent.nearby || (line.name === 'M1' && !intent.line!.words.length && !intent.citywide))) {
    const radius = intent.nearby ? NEARBY_METERS : STATION_SEARCH_RADIUS_METERS;
    const stops = line.stops.filter(stop => within(stop, radius));
    line = stops.length ? { ...line, stops } : null;
  }
  let named: Stop[] = [];
  if (intent.named && !code) {
    const { words, mode } = intent.named;
    const source = data.area ?? [];
    const generic = !words.length;
    const needles = generic ? [] : compileTokens(words);
    const maxDistance = generic || intent.nearby ? NEARBY_METERS : Infinity;
    const matched: { stop: Stop; distance: number }[] = [];
    for (let i = 0; i < source.length; i++) {
      const stop = source[i]!;
      if (mode && stop.mode !== mode && !(mode === 'metro' && stop.lines.includes('M1'))) continue;
      if (!generic && !matchesTokens(titleText(stop), needles)) continue;
      const distance = distanceMeters(center, stop.coordinate);
      if (distance <= maxDistance) matched.push({ stop, distance });
    }
    matched.sort((a, b) => a.distance - b.distance || a.stop.id.localeCompare(b.stop.id));
    named = matched.slice(0, NAMED_LIMIT).map(item => item.stop);
  }
  const preferLine = !!line && !!code && !!intent.preferLine;
  return { code, line, named, explicit: intent.explicit, ...(preferLine ? { preferLine } : {}) };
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
  const line = requestedLine && stop.lines.includes(requestedLine) ? requestedLine : undefined;
  const title = stopTitle(stop);
  return {
    id: `stop:${stop.id}`, name: stop.code ? `${stop.code} · ${title}` : title, coordinate: { ...stop.coordinate }, category: 'Fermata',
    address: line ? `Linea ${line}` : stop.lines.length ? `Linee ${stop.lines.slice(0, 6).join(', ')}` : undefined,
    source: MATO_SOURCE, attributions: [`${MATO_SOURCE} (${MATO_URL})`],
  };
}

/** Keep endpoint order consistent with the search results, including ambiguous short line numbers. */
export function endpointStops(transit: TransitSearch): Stop[] {
  const code = transit.code ? [transit.code] : [];
  const line = transit.line?.stops ?? [];
  const stops = transit.preferLine ? [...line, ...code, ...transit.named] : [...code, ...line, ...transit.named];
  return stops.filter((stop, index) => stops.findIndex(other => other.id === stop.id) === index);
}


