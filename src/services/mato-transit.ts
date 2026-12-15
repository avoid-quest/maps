import type { Coordinate, Stop, StopMode, TransitAlert } from '../domain/types';
import { matoGraphqlUrl } from './endpoints';
import { validCoordinate } from './geo';
import { checkAbort, fetchJSON, parseServiceData, requestQueue, ServiceError } from './network';
import { webAddress } from './place-contacts';
import { romeDateTime } from './transit-time';

/**
 * Stops, departures and lines from MATO (5T's keyless regional OpenTripPlanner), on demand.
 * Requests (to `matoGraphqlUrl()`) carry a stop ID, a public line name or a map centre rounded to
 * 3 decimals; never the device position. Times are seconds since `serviceDay`, the start of the service day.
 */
export const MATO_SOURCE = 'MATO / 5T';
export const MATO_URL = 'https://mato.muoversiatorino.it/';
export const AREA_RADIUS_METERS = 1500;
const AREA_LIMIT = 50;
/** Departures requested per pattern (line and direction) at a stop. */
export const PATTERN_DEPARTURES = 5;
/** A departure that just passed stays requested, so a due vehicle survives a refresh. */
const LOOKBACK_SECONDS = 120;

export type DepartureState = 'predicted' | 'scheduled' | 'cancelled';
export interface Departure {
  /** Trip and service day: unique on one board. */
  id: string;
  /** MATO trip gtfsId, e.g. `gtt:28558133U`. */
  tripId: string;
  /** Service date (YYYYMMDD, Europe/Rome), as in planner legs. */
  serviceDate: string;
  line: string;
  mode?: StopMode;
  color?: string;
  textColor?: string;
  headsign?: string;
  operator?: string;
  scheduledAt: number;
  /** MATO's expected time; equals `scheduledAt` without a prediction. */
  expectedAt: number;
  state: DepartureState;
  pattern: string;
}
/** A pattern returned as many departures as requested: later ones of that pattern were omitted. */
export interface PatternWindow { code: string; line: string; full: boolean; lastAt: number }
export interface StopBoard {
  stop: Stop;
  departures: Departure[];
  patterns: PatternWindow[];
  alerts: TransitAlert[];
  /** When this device received the response; MATO supplies no source timestamp. */
  fetchedAt: number;
  /** Some rows or lines were unreadable and are not shown. */
  incomplete: boolean;
}
export interface LineStop { stop: Stop; directions: { direction: number; headsign: string }[] }
export interface LineStops { id: string; name: string; mode?: StopMode; stops: LineStop[] }

const queue = requestQueue(400);
const flights = new Map<string, { promise: Promise<unknown>; controller: AbortController; users: number }>();
const abortError = () => Object.assign(new Error('Request cancelled'), { name: 'AbortError' });

/** One in-flight request per key. Each caller can cancel its own wait; the request
 * itself stops only when every caller has gone. */
function shared<T>(key: string, run: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
  checkAbort(signal);
  let flight = flights.get(key);
  if (!flight) {
    const controller = new AbortController();
    const promise = run(controller.signal);
    const entry = { promise, controller, users: 0 };
    flights.set(key, entry);
    const forget = () => { if (flights.get(key) === entry) flights.delete(key); };
    promise.then(forget, forget);
    flight = entry;
  }
  const current = flight;
  current.users++;
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const leave = () => {
      if (settled) return false;
      settled = true;
      signal?.removeEventListener('abort', abort);
      current.users--;
      return true;
    };
    function abort() {
      if (!leave()) return;
      if (current.users === 0) { current.controller.abort(); if (flights.get(key) === current) flights.delete(key); }
      reject(abortError());
    }
    signal?.addEventListener('abort', abort, { once: true });
    current.promise.then(value => { if (leave()) resolve(value as T); }, error => { if (leave()) reject(error); });
  });
}

interface GraphQLResponse { data?: Record<string, unknown> | null; errors?: unknown[] }
function invalid(): never { throw new ServiceError('MATO ha restituito dati non validi.', 'invalid'); }

async function query(text: string, variables: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>> {
  const body = JSON.stringify({ query: text, variables });
  const response = await queue(() => fetchJSON<GraphQLResponse>(matoGraphqlUrl(), {
    method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body,
  }, 'mato-stops'), signal);
  checkAbort(signal);
  return parseServiceData('mato-stops', () => {
    if (!response || typeof response !== 'object') invalid();
    if (Array.isArray(response.errors) && response.errors.length) {
      throw new ServiceError('MATO non è riuscito a rispondere. Riprova più tardi.', 'unavailable');
    }
    if (!response.data || typeof response.data !== 'object') invalid();
    return response.data;
  });
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
function text(value: unknown, maximum = 200): string | undefined {
  return typeof value === 'string' && value.trim() && value.length <= maximum ? value.trim() : undefined;
}
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const ID = /^[A-Za-z0-9]{1,16}:[A-Za-z0-9_.-]{1,64}$/;
export const isMatoId = (value: string) => ID.test(value);
const MODES: Record<string, StopMode> = { SUBWAY: 'metro', TRAM: 'tram', BUS: 'bus', RAIL: 'rail' };
const modeOf = (value: unknown) => typeof value === 'string' ? MODES[value.toUpperCase()] : undefined;
const RANK: StopMode[] = ['metro', 'tram', 'bus', 'rail'];
const byLine = (a: string, b: string) => a.localeCompare(b, 'it', { numeric: true });
const hex = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{6}$/i.test(value) ? value : undefined;

/** Strict stop: a GTT stop without a public code (the metro) keeps its numeric ID as code. */
export function parseStop(value: unknown): Stop | null {
  const item = record(value);
  const id = text(item?.gtfsId, 81);
  const name = text(item?.name);
  const coordinate = { latitude: item?.lat as number, longitude: item?.lon as number };
  if (!item || !id || !ID.test(id) || !name || typeof item.lat !== 'number' || typeof item.lon !== 'number' || !validCoordinate(coordinate)) return null;
  const local = id.slice(id.indexOf(':') + 1);
  const code = text(item.code, 16) ?? (id.startsWith('gtt:') && /^\d{1,8}$/.test(local) ? local : '');
  const lines = new Set<string>();
  const modes = new Set<StopMode>();
  for (const route of list(item.routes)) {
    const line = text(record(route)?.shortName, 32);
    const mode = modeOf(record(route)?.mode);
    if (line) lines.add(line);
    if (mode) modes.add(mode);
  }
  const mode = RANK.find(candidate => modes.has(candidate)) ?? modeOf(item.vehicleMode);
  return { id, code, name, coordinate, lines: [...lines].sort(byLine), ...(mode ? { mode } : {}) };
}

/** Rail stations keep their Transitous boards. A stop without a public code or service is not listed. */
export function parseAreaStops(data: Record<string, unknown>): Stop[] {
  const connection = record(data.stopsByRadius);
  if (!connection || !Array.isArray(connection.edges)) invalid();
  const nearest = new Map<string, Stop & { distanceMeters: number }>();
  for (const edge of connection.edges) {
    const node = record(record(edge)?.node);
    const stop = parseStop(node?.stop);
    const distance = node?.distance;
    if (!stop || !stop.code || !stop.lines.length || stop.mode === 'rail' || typeof distance !== 'number' || !(distance >= 0)) continue;
    // MATO can list one stop twice (once per street access). Keep the shorter walk.
    const known = nearest.get(stop.id);
    if (!known || distance < known.distanceMeters) nearest.set(stop.id, { ...stop, distanceMeters: distance });
  }
  return [...nearest.values()].sort((a, b) => a.distanceMeters - b.distanceMeters);
}

/** Service date of a service day start, in Europe/Rome. Noon avoids DST edges. */
export function serviceDate(serviceDaySeconds: number): string {
  return romeDateTime(new Date(serviceDaySeconds * 1000 + 12 * 3_600_000)).date.replace(/-/g, '');
}

function departureState(realtime: unknown, state: unknown): DepartureState {
  if (state === 'CANCELED') return 'cancelled';
  // A contradictory flag never becomes a prediction: show the timetable time.
  return realtime === true && (state === 'UPDATED' || state === 'ADDED' || state === 'MODIFIED') ? 'predicted' : 'scheduled';
}

function parseAlerts(stop: Record<string, unknown>, now: number): TransitAlert[] {
  const alerts = new Map<string, TransitAlert>();
  const add = (value: unknown, scope: 'stop' | 'route', line?: string) => {
    const item = record(value);
    const title = text(item?.alertHeaderText, 500);
    const description = text(item?.alertDescriptionText, 5000) ?? '';
    const id = text(item?.id, 200) ?? title;
    if (!item || !id || !(title || description)) return;
    const starts = item.effectiveStartDate, ends = item.effectiveEndDate;
    if ((typeof starts === 'number' && starts * 1000 > now) || (typeof ends === 'number' && ends > 0 && ends * 1000 < now)) return;
    const known = alerts.get(id);
    if (known) {
      if (scope === 'stop') known.target!.scope = 'stop';
      if (line && !known.target!.lines.includes(line)) known.target!.lines.push(line);
      return;
    }
    const url = webAddress(item.alertUrl);
    alerts.set(id, {
      id, title: title ?? description.slice(0, 120), description: title ? description : '', source: MATO_SOURCE,
      ...(url ? { url } : {}), target: { scope, lines: line ? [line] : [] },
    });
  };
  for (const alert of list(stop.alerts)) add(alert, 'stop');
  for (const route of list(stop.routes)) {
    const line = text(record(route)?.shortName, 32);
    for (const alert of list(record(route)?.alerts)) add(alert, 'route', line);
  }
  return [...alerts.values()];
}

/** Rows that fail validation are dropped, never repaired. */
export function parseStopBoard(data: Record<string, unknown>, fetchedAt: number): StopBoard {
  const item = record(data.stop);
  if (data.stop === null) throw new ServiceError('Fermata non trovata su MATO.', 'invalid');
  const stop = parseStop(item);
  if (!item || !stop || !Array.isArray(item.stoptimesForPatterns)) invalid();
  const routes = new Map<string, Record<string, unknown>>();
  for (const route of list(item.routes)) {
    const line = text(record(route)?.shortName, 32);
    if (line) routes.set(line, record(route)!);
  }
  const departures = new Map<string, Departure>();
  const patterns: PatternWindow[] = [];
  let incomplete = false;
  for (const entry of item.stoptimesForPatterns) {
    const pattern = record(record(entry)?.pattern);
    const code = text(pattern?.code, 120);
    const line = text(record(pattern?.route)?.shortName, 32);
    const times = list(record(entry)?.stoptimes);
    if (!code || !line) { incomplete = true; continue; }
    const route = routes.get(line);
    let lastAt = -Infinity;
    for (const value of times) {
      const time = record(value);
      const tripId = text(record(time?.trip)?.gtfsId, 81);
      const day = time?.serviceDay;
      const scheduled = time?.scheduledDeparture;
      const expected = time?.realtimeDeparture;
      if (!time || !tripId || !ID.test(tripId) || !integer(day, 946_684_800, 4_102_444_800)
        || !integer(scheduled, -86_400, 4 * 86_400) || !integer(expected, -86_400, 4 * 86_400)) { incomplete = true; continue; }
      const state = departureState(time.realtime, time.realtimeState);
      const scheduledAt = (day + scheduled) * 1000;
      const expectedAt = state === 'predicted' ? (day + expected) * 1000 : scheduledAt;
      lastAt = Math.max(lastAt, Math.min(scheduledAt, (day + expected) * 1000));
      const mode = modeOf(record(pattern?.route)?.mode);
      const headsign = text(time.headsign);
      const operator = text(record(route?.agency)?.name);
      const color = hex(route?.color), textColor = hex(route?.textColor);
      // A loop line can pass the same stop twice on one trip: each visit is its own row.
      const sequence = integer(time.stopSequence, 0, 100_000) ? time.stopSequence : scheduled;
      const id = `${tripId}:${day}:${sequence}`;
      departures.set(id, {
        id, tripId, serviceDate: serviceDate(day), line, pattern: code, scheduledAt, expectedAt, state,
        ...(mode ? { mode } : {}), ...(headsign ? { headsign } : {}), ...(operator ? { operator } : {}),
        ...(color ? { color } : {}), ...(textColor ? { textColor } : {}),
      });
    }
    // MATO returned as many rows as asked, readable or not; a line with none readable sets no window.
    if (lastAt > -Infinity) patterns.push({ code, line, full: times.length >= PATTERN_DEPARTURES, lastAt });
  }
  const sorted = [...departures.values()].sort((a, b) => a.expectedAt - b.expectedAt || byLine(a.line, b.line));
  return { stop, departures: sorted, patterns, alerts: parseAlerts(item, fetchedAt), fetchedAt, incomplete };
}

/**
 * MATO returns the next few departures of every pattern. Past the earliest last departure
 * of a complete pattern, rows of that pattern are missing, so later rows are withheld:
 * a gap on the board must never mean that no vehicle runs.
 */
export function boardDepartures(board: Pick<StopBoard, 'departures' | 'patterns'>, line?: string): Departure[] {
  const cutoff = Math.min(...board.patterns.filter(item => item.full && (!line || item.line === line)).map(item => item.lastAt));
  return board.departures.filter(item => (!line || item.line === line) && Math.min(item.expectedAt, item.scheduledAt) <= cutoff);
}

export function parseLineMatches(data: Record<string, unknown>, name: string): { id: string; name: string; mode?: StopMode }[] {
  if (!Array.isArray(data.routes)) invalid();
  const key = lineKey(name);
  return data.routes.flatMap(value => {
    const route = record(value);
    const id = text(route?.gtfsId, 81), line = text(route?.shortName, 32);
    if (!id || !ID.test(id) || !line || lineKey(line) !== key) return [];
    const mode = modeOf(route!.mode);
    return [{ id, name: line, ...(mode ? { mode } : {}) }];
  });
}

export function parseLineStops(data: Record<string, unknown>): LineStops {
  const route = record(data.route);
  const id = text(route?.gtfsId, 81), name = text(route?.shortName, 32);
  if (!route || !id || !name || !Array.isArray(route.patterns)) invalid();
  const mode = modeOf(route.mode);
  const stops = new Map<string, LineStop>();
  for (const value of route.patterns) {
    const pattern = record(value);
    const direction = pattern?.directionId;
    const headsign = text(pattern?.headsign) ?? '';
    for (const raw of list(pattern?.stops)) {
      const parsed = parseStop(raw);
      if (!parsed || !parsed.code) continue;
      const entry = stops.get(parsed.id) ?? { stop: { ...parsed, lines: [name], ...(mode ? { mode } : {}) }, directions: [] };
      if (typeof direction === 'number' && !entry.directions.some(item => item.direction === direction && item.headsign === headsign)) {
        entry.directions.push({ direction, headsign });
      }
      stops.set(parsed.id, entry);
    }
  }
  return { id, name, ...(mode ? { mode } : {}), stops: [...stops.values()] };
}

export const lineKey = (name: string) => name.toLowerCase().replace(/\s+/g, '');

/** About 110 m north–south and 80 m east–west in Turin. */
export function roundedArea(point: Coordinate): Coordinate {
  return { latitude: Math.round(point.latitude * 1000) / 1000, longitude: Math.round(point.longitude * 1000) / 1000 };
}
export const areaKey = (point: Coordinate) => {
  const { latitude, longitude } = roundedArea(point);
  return `${latitude.toFixed(3)},${longitude.toFixed(3)}`;
};

const STOP_FIELDS = 'gtfsId code name lat lon vehicleMode routes { shortName mode }';
const ALERT_FIELDS = 'id alertHeaderText alertDescriptionText alertUrl effectiveStartDate effectiveEndDate';
const AREA_QUERY = `query Area($lat: Float!, $lon: Float!) {
  stopsByRadius(lat: $lat, lon: $lon, radius: ${AREA_RADIUS_METERS}, first: ${AREA_LIMIT}) { edges { node { distance stop { ${STOP_FIELDS} } } } }
}`;
// OTP omits cancelled trips by default (live schema, 2026-12-15): a board must show them.
const BOARD_QUERY = `query Board($id: String!, $start: Long!) { stop(id: $id) {
  gtfsId code name lat lon vehicleMode alerts { ${ALERT_FIELDS} }
  routes { shortName mode color textColor agency { name } alerts { ${ALERT_FIELDS} } }
  stoptimesForPatterns(startTime: $start, numberOfDepartures: ${PATTERN_DEPARTURES}, omitNonPickups: true, omitCanceled: false) {
    pattern { code route { shortName mode } }
    stoptimes { scheduledDeparture realtimeDeparture realtime realtimeState serviceDay stopSequence headsign trip { gtfsId } }
  }
} }`;
const STOP_QUERY = `query Stop($id: String!) { stop(id: $id) { ${STOP_FIELDS} } }`;
const LINES_QUERY = 'query Lines($name: String!) { routes(name: $name, feeds: ["gtt"]) { gtfsId shortName mode } }';
const LINE_QUERY = `query Line($id: String!) {
  route(id: $id) { gtfsId shortName mode patterns { directionId headsign stops { gtfsId code name lat lon } } }
}`;

/** Stops within walking distance of a rounded map centre, nearest first. */
export function fetchAreaStops(center: Coordinate, signal?: AbortSignal): Promise<Stop[]> {
  const { latitude: lat, longitude: lon } = roundedArea(center);
  if (!validCoordinate(center)) return Promise.reject(new ServiceError('Posizione non valida.', 'invalid'));
  return shared(`area:${areaKey(center)}`, async inner => parseAreaStops(await query(AREA_QUERY, { lat, lon }, inner)), signal);
}

export function fetchStopBoard(stopId: string, signal?: AbortSignal): Promise<StopBoard> {
  if (!ID.test(stopId)) return Promise.reject(new ServiceError('Fermata non valida.', 'invalid'));
  return shared(`board:${stopId}`, async inner => {
    const start = Math.floor(Date.now() / 1000) - LOOKBACK_SECONDS;
    const data = await query(BOARD_QUERY, { id: stopId, start }, inner);
    return parseServiceData('mato-stops', () => parseStopBoard(data, Date.now()));
  }, signal);
}

/** A public GTT stop code, as printed at the stop. */
export function fetchStopByCode(code: string, signal?: AbortSignal): Promise<Stop | null> {
  if (!/^\d{1,6}$/.test(code)) return Promise.resolve(null);
  return shared(`code:${code}`, async inner => {
    const data = await query(STOP_QUERY, { id: `gtt:${code}` }, inner);
    return data.stop === null ? null : parseServiceData('mato-stops', () => parseStop(data.stop) ?? invalid());
  }, signal);
}

/** A GTT line by its exact public name, with the stops of each published direction. */
export function fetchLineStops(name: string, signal?: AbortSignal): Promise<LineStops | null> {
  const key = lineKey(name);
  if (!/^[a-z0-9+/]{1,12}$/.test(key)) return Promise.resolve(null);
  return shared(`line:${key}`, async inner => {
    const found = await query(LINES_QUERY, { name }, inner);
    const matches = parseServiceData('mato-stops', () => parseLineMatches(found, name));
    // Prefer the urban network when an extraurban route shares the name.
    const route = matches.find(item => item.id.endsWith('U')) ?? matches[0];
    if (!route) return null;
    const data = await query(LINE_QUERY, { id: route.id }, inner);
    return parseServiceData('mato-stops', () => parseLineStops(data));
  }, signal);
}
