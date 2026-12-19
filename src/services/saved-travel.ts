import { roadManeuver } from '../domain/road-maneuver';
import { journeyKeyForPlan, routeQueryKey, savedEndpointLabel } from '../domain/route-endpoints';
import type { Coordinate, RouteIntermediateStop, RouteLeg, RoutePlan, RouteStep, RouteStop, Stop, TransitTime, TravelMode } from '../domain/types';
import { isMatoId } from './mato-transit';
import { diagnostics } from './diagnostics';
import { resolveTransitTime } from './transit-time';

export const JOURNEY_STORAGE_KEY = '@avoid-maps/saved-journey-v1';
export const STOPS_STORAGE_KEY = '@avoid-maps/saved-stops-v1';
export const MAX_JOURNEY_BYTES = 512 * 1024;
// Keep the entire collection in one atomic write, below Android's SQLite
// cursor window. Never make space by silently throwing away another trip.
export const MAX_SAVED_JOURNEYS = 12;
export const MAX_JOURNEYS_BYTES = 1024 * 1024;
export const MAX_STOPS_BYTES = 64 * 1024;
export const MAX_SAVED_STOPS = 100;
const MAX_JOURNEY_POINTS = 20_000;

export interface SavedJourneyInput {
  query: { from: Coordinate; to: Coordinate; mode: TravelMode; transitTime: TransitTime };
  originLabel: string;
  destinationLabel: string;
  plan: RoutePlan;
}
export interface SavedJourney extends SavedJourneyInput { savedAt: number }
/** A MATO stop. Saves from versions with a bundled GTT timetable are read with the stop's MATO ID. */
export interface SavedStop {
  id: string; code: string; name: string; coordinate: Coordinate;
  /** Kept for older app versions, which require it; the value is not interpreted. */
  datasetVersion: string;
  /** The public line selected at save time. Never inferred from a departure. */
  line?: string;
}
export interface SavedStopEntry {
  saved: SavedStop;
  /** The saved stop, opened on MATO; its board confirms whether MATO still lists it. */
  current: Stop;
  line?: string;
}
export type SavedTravelFailure = 'invalid-data' | 'too-large' | 'storage-unavailable' | 'stop-unavailable' | 'line-unavailable' | 'limit-reached' | 'journeys-full' | 'not-ready';
/** Diagnostic events deliberately carry no saved values, identifiers or raw errors. */
export type SavedTravelFailureEvent = 'read-failed' | 'write-failed' | 'remove-failed' | 'invalid';
type LoadStatus = 'loading' | 'ready' | 'unavailable';
export interface SavedTravelSnapshot {
  journeys: readonly SavedJourney[];
  stops: readonly SavedStopEntry[];
  journeyStatus: LoadStatus;
  stopsStatus: LoadStatus;
  journeyFailure: SavedTravelFailure | null;
  stopsFailure: SavedTravelFailure | null;
}
export interface SavedTravelStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
}
export interface StoreOptions {
  now?: () => number;
  onFailure?: (state: SavedTravelFailureEvent) => void;
}

class InvalidSavedTravel extends Error {
  constructor(readonly reason: SavedTravelFailure = 'invalid-data') { super(reason); }
}
function invalid(reason: SavedTravelFailure = 'invalid-data'): never { throw new InvalidSavedTravel(reason); }
function reason(error: unknown): SavedTravelFailure {
  return error instanceof InvalidSavedTravel ? error.reason : 'invalid-data';
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function list(value: unknown, maximum: number, minimum = 0): unknown[] {
  if (!Array.isArray(value) || value.length < minimum) invalid();
  if (value.length > maximum) invalid('too-large');
  // map and every skip sparse entries. A missing point must never pass as an identical path.
  for (let i = 0; i < value.length; i++) if (value[i] === undefined) invalid();
  return value;
}
function finite(value: unknown, maximum: number, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > maximum) invalid();
  return value;
}
function timestamp(value: unknown): number {
  const at = finite(value, 4102444800000, 946684800000);
  if (!Number.isInteger(at)) invalid();
  return at;
}
function bool(value: unknown): boolean { if (typeof value !== 'boolean') invalid(); return value; }
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) invalid();
  return value as T;
}
function text(value: unknown, maximum = 512): string {
  if (typeof value !== 'string' || !value.trim()) invalid();
  if (value.length > maximum) invalid('too-large');
  return value;
}
function coordinate(value: unknown): Coordinate {
  const point = record(value);
  return { latitude: finite(point.latitude, 90, -90), longitude: finite(point.longitude, 180, -180) };
}
function optional<T>(value: unknown, parse: (value: unknown) => T): T | undefined {
  return value === undefined ? undefined : parse(value);
}

/** No TextEncoder dependency: Hermes and the browser use the same UTF-8 storage bound. */
export function withinBytes(value: string, maximum: number): void {
  if (value.length > maximum) invalid('too-large');
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++; }
    else bytes += 3;
    if (bytes > maximum) invalid('too-large');
  }
}
function decode(raw: string, maximum: number): Record<string, unknown> {
  withinBytes(raw, maximum);
  let value: unknown;
  try { value = JSON.parse(raw); } catch { invalid(); }
  return record(value);
}
function encode(value: unknown, maximum: number): string {
  const serialized = JSON.stringify(value);
  withinBytes(serialized, maximum);
  return serialized;
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

export function transitTime(value: unknown): TransitTime {
  const time = record(value);
  const kind = choice(time.kind, ['now', 'depart-at', 'arrive-by']);
  if (kind === 'now') return { kind };
  const selected = { kind, date: text(time.date, 10), time: text(time.time, 8) };
  try { resolveTransitTime(selected); } catch { invalid(); }
  return selected;
}

/** Rebuild every nested object. Unknown fields never enter the saved record or UI. */
function journeyInput(value: unknown): SavedJourneyInput {
  const input = record(value); const query = record(input.query);
  let remainingPoints = MAX_JOURNEY_POINTS; let remainingSteps = 2_000; let remainingText = MAX_JOURNEY_BYTES;
  function string(value: unknown, maximum = 512): string {
    const clean = text(value, maximum);
    remainingText -= clean.length;
    if (remainingText < 0) invalid('too-large');
    return clean;
  }
  function point(value: unknown): Coordinate {
    if (--remainingPoints < 0) invalid('too-large');
    return coordinate(value);
  }
  const geometry = (value: unknown) => list(value, MAX_JOURNEY_POINTS).map(point);
  function stop(value: unknown): RouteStop {
    const item = record(value);
    return {
      id: string(item.id, 4096), name: string(item.name),
      code: optional(item.code, value => string(value, 128)),
      platformCode: optional(item.platformCode, value => string(value, 128)),
      coordinate: optional(item.coordinate, point),
    };
  }
  function intermediateStop(value: unknown): RouteIntermediateStop {
    const item = record(value);
    const result: RouteIntermediateStop = { id: string(item.id, 4096), name: string(item.name) };
    const code = optional(item.code, value => string(value, 128));
    const coordinate = optional(item.coordinate, point);
    const arrivalAt = optional(item.arrivalAt, timestamp);
    if (code !== undefined) result.code = code;
    if (coordinate) result.coordinate = coordinate;
    if (arrivalAt !== undefined) result.arrivalAt = arrivalAt;
    return result;
  }
  function step(value: unknown): RouteStep {
    if (--remainingSteps < 0) invalid('too-large');
    const item = record(value);
    const result: RouteStep = { instruction: string(item.instruction, 2048), distanceMeters: finite(item.distanceMeters, 50_000_000), coordinate: optional(item.coordinate, point) };
    if (item.maneuver !== undefined) {
      const turn = record(item.maneuver);
      result.maneuver = roadManeuver(string(turn.type, 128), optional(turn.modifier, value => string(value, 32)),
        optional(turn.exit, value => finite(value, 1000)), optional(turn.drivingSide, value => string(value, 12)));
    }
    return result;
  }
  function leg(value: unknown): RouteLeg {
    const item = record(value);
    const result: RouteLeg = {
      id: string(item.id, MAX_JOURNEY_BYTES / 2), mode: string(item.mode, 64),
      line: optional(item.line, value => string(value, 128)), headsign: optional(item.headsign, string),
      from: string(item.from), to: string(item.to), fromStop: optional(item.fromStop, stop), toStop: optional(item.toStop, stop),
      tripId: optional(item.tripId, value => string(value, 1024)), serviceDate: optional(item.serviceDate, value => string(value, 8)),
      transitLeg: bool(item.transitLeg), interlineWithPreviousLeg: bool(item.interlineWithPreviousLeg),
      timingStatus: choice(item.timingStatus, ['scheduled', 'prediction', 'cancelled', 'unknown']), realTime: bool(item.realTime),
      durationSeconds: finite(item.durationSeconds, 31 * 86400), distanceMeters: finite(item.distanceMeters, 50_000_000),
      departureAt: optional(item.departureAt, timestamp), arrivalAt: optional(item.arrivalAt, timestamp),
      geometry: geometry(item.geometry), steps: list(item.steps, 2_000).map(step),
    };
    const intermediate = optional(item.intermediateStops, value => list(value, 200).map(intermediateStop));
    if (intermediate) result.intermediateStops = intermediate;
    const scheduledDepartureAt = optional(item.scheduledDepartureAt, timestamp);
    const scheduledArrivalAt = optional(item.scheduledArrivalAt, timestamp);
    if (scheduledDepartureAt !== undefined) result.scheduledDepartureAt = scheduledDepartureAt;
    if (scheduledArrivalAt !== undefined) result.scheduledArrivalAt = scheduledArrivalAt;
    if (result.serviceDate) {
      const date = result.serviceDate;
      const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
      const parsed = new Date(`${iso}T12:00:00Z`);
      if (!/^\d{8}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso) invalid();
    }
    if (result.realTime !== (result.timingStatus === 'prediction') || (!result.transitLeg && result.timingStatus !== 'unknown')) invalid();
    return result;
  }
  const item = record(input.plan);
  const plan: RoutePlan = {
    id: string(item.id, MAX_JOURNEY_BYTES / 2), mode: choice(item.mode, ['walk', 'bicycle', 'car', 'transit']),
    distanceMeters: finite(item.distanceMeters, 50_000_000), durationSeconds: finite(item.durationSeconds, 31 * 86400),
    departureAt: optional(item.departureAt, timestamp), arrivalAt: optional(item.arrivalAt, timestamp),
    walkingDurationSeconds: finite(item.walkingDurationSeconds, 31 * 86400), walkingDistanceMeters: finite(item.walkingDistanceMeters, 50_000_000),
    waitingDurationSeconds: finite(item.waitingDurationSeconds, 31 * 86400), transferCount: finite(item.transferCount, 99),
    geometry: geometry(item.geometry), legs: list(item.legs, 100, 1).map(leg),
    source: string(item.source), warnings: list(item.warnings, 32).map(value => string(value, 2048)), fetchedAt: timestamp(item.fetchedAt),
  };
  const mode = choice(query.mode, ['walk', 'bicycle', 'car', 'transit']);
  if (mode !== plan.mode || !Number.isInteger(plan.transferCount) || plan.walkingDurationSeconds > plan.durationSeconds + 1
    || plan.walkingDistanceMeters > plan.distanceMeters + 1 || plan.waitingDurationSeconds > plan.durationSeconds + 1) invalid();
  if (new Set(plan.legs.map(item => item.id)).size !== plan.legs.length) invalid();
  for (const [index, item] of plan.legs.entries()) {
    const previous = plan.legs[index - 1];
    if (item.interlineWithPreviousLeg && (!item.transitLeg || !previous?.transitLeg)) invalid();
    validateTimes(item, mode === 'transit');
    if (item.departureAt !== undefined && previous?.arrivalAt !== undefined && item.departureAt < previous.arrivalAt) invalid();
  }
  validateTimes(plan, mode === 'transit');
  if (plan.departureAt !== undefined && plan.legs[0]!.departureAt !== undefined && plan.departureAt > plan.legs[0]!.departureAt!) invalid();
  if (plan.arrivalAt !== undefined && plan.legs.at(-1)!.arrivalAt !== undefined && plan.arrivalAt < plan.legs.at(-1)!.arrivalAt!) invalid();
  const transfers = Math.max(0, plan.legs.filter(item => item.transitLeg && !item.interlineWithPreviousLeg).length - 1);
  if (plan.transferCount !== transfers) invalid();
  // A road preview has no timetable. Keep a Mezzi comparison time in the
  // open planner only, including when reading an older saved road.
  const when = transitTime(query.transitTime);
  return {
    query: { from: point(query.from), to: point(query.to), mode, transitTime: mode === 'transit' ? when : { kind: 'now' } },
    originLabel: savedEndpointLabel(string(input.originLabel)), destinationLabel: savedEndpointLabel(string(input.destinationLabel)), plan,
  };
}
function validateTimes(value: { departureAt?: number; arrivalAt?: number; durationSeconds: number }, required: boolean): void {
  const { departureAt, arrivalAt } = value;
  if (departureAt === undefined && arrivalAt === undefined && !required) return;
  if (departureAt === undefined || arrivalAt === undefined || arrivalAt < departureAt
    || Math.abs((arrivalAt - departureAt) / 1000 - value.durationSeconds) > 1) invalid();
}
// In version 2 a single road path in [longitude, latitude] order also defines both IDs.
// Keep this formula stable for old saves even if the router changes identity in the future.
function storedRoadId(mode: string, coordinates: readonly unknown[]): string {
  return `road:${mode}:${JSON.stringify(coordinates)}`;
}
export function encodeJourney(journey: SavedJourney | null): string {
  if (!journey) invalid();
  const { plan } = journey;
  const [leg] = plan.legs;
  if (plan.mode !== 'transit' && plan.legs.length === 1 && leg && !leg.transitLeg && leg.mode === plan.mode
    && leg.id === plan.id && plan.geometry.length >= 2 && leg.geometry.length === plan.geometry.length
    && leg.geometry.every(({ longitude, latitude }, i) => longitude === plan.geometry[i]!.longitude && latitude === plan.geometry[i]!.latitude)) {
    const coordinates = plan.geometry.map(({ longitude, latitude }) => [longitude, latitude]);
    if (plan.id === storedRoadId(plan.mode, coordinates)) {
      const compact = { ...plan, id: undefined, geometry: coordinates, legs: [{ ...leg, id: undefined, geometry: undefined }] };
      return encode({ version: 2, journey: { ...journey, plan: compact } }, MAX_JOURNEY_BYTES);
    }
  }
  return encode({ version: 1, journey }, MAX_JOURNEY_BYTES);
}
export function readJourney(raw: string): SavedJourney {
  return readEntry(decode(raw, MAX_JOURNEY_BYTES));
}
function readEntry(envelope: Record<string, unknown>): SavedJourney {
  const journey = record(envelope.journey);
  if (envelope.version === 2) {
    const plan = record(journey.plan);
    const mode = choice(plan.mode, ['walk', 'bicycle', 'car']);
    const leg = record(list(plan.legs, 1, 1)[0]);
    if (leg.mode !== mode || leg.transitLeg !== false || plan.id !== undefined || leg.id !== undefined || leg.geometry !== undefined) invalid();
    const coordinates = list(plan.geometry, MAX_JOURNEY_POINTS / 2, 2);
    const geometry = coordinates.map(value => {
      const pair = list(value, 2, 2);
      return { longitude: finite(pair[0], 180, -180), latitude: finite(pair[1], 90, -90) };
    });
    const id = storedRoadId(mode, coordinates);
    // Expand only this newly parsed record, then apply all the usual aggregate limits.
    Object.assign(plan, { id, geometry });
    Object.assign(leg, { id, geometry });
  } else if (envelope.version !== 1) invalid();
  return { ...journeyInput(journey), savedAt: timestamp(journey.savedAt) };
}

/** Separate directions, modes, dates and transit alternatives are useful
 * independently. A recalculated road with the same endpoints can be updated. */
export function journeyKey({ query, plan }: Pick<SavedJourney, 'query' | 'plan'>): string {
  return journeyKeyForPlan(routeQueryKey(query), plan);
}

function readJourneys(raw: string): SavedJourney[] {
  const envelope = decode(raw, MAX_JOURNEYS_BYTES);
  if (envelope.version !== 3) {
    withinBytes(raw, MAX_JOURNEY_BYTES);
    return [readEntry(envelope)];
  }
  const entries = list(envelope.journeys, MAX_SAVED_JOURNEYS, 1)
    .map(entry => readJourney(text(entry, MAX_JOURNEY_BYTES)));
  if (new Set(entries.map(journeyKey)).size !== entries.length) invalid();
  return entries;
}

function encodeJourneys(values: SavedJourney[]): string {
  if (values.length === 1) return encodeJourney(values[0]!);
  // Embedded v1/v2 snapshots keep their own validation and compression.
  const raw = JSON.stringify({ version: 3, journeys: values.map(encodeJourney) });
  try { withinBytes(raw, MAX_JOURNEYS_BYTES); } catch { invalid('journeys-full'); }
  return raw;
}
const STOP_SOURCE = 'mato';
/** A stop saved with the bundled GTT timetable has a bare GTT stop_id; MATO identifies it by public code. */
function savedStop(value: unknown): SavedStop {
  const item = record(value);
  const code = typeof item.code === 'string' && item.code.length <= 128 ? item.code : invalid();
  const stored = text(item.id, 128);
  const id = !stored.includes(':') && /^\d{1,8}$/.test(code) ? `gtt:${code}` : stored;
  if (!isMatoId(id)) invalid();
  return {
    id, code, name: text(item.name), coordinate: coordinate(item.coordinate),
    datasetVersion: typeof item.datasetVersion === 'string' ? text(item.datasetVersion, 128) : STOP_SOURCE,
    ...(item.line === undefined ? {} : { line: text(item.line, 128) }),
  };
}

function stopList(raw: string): SavedStop[] {
  const envelope = decode(raw, MAX_STOPS_BYTES);
  if (envelope.version !== 1) invalid();
  // An earlier save without a numeric public code has no MATO stop: drop it alone, keep the rest.
  const values = list(envelope.stops, MAX_SAVED_STOPS).filter(value => {
    const item = record(value);
    return typeof item.id !== 'string' || item.id.includes(':') || (typeof item.code === 'string' && /^\d{1,8}$/.test(item.code));
  }).map(savedStop);
  // Two legacy records of one public code become one MATO stop: keep the most recent save.
  return values.filter((item, index) => values.findIndex(other => other.id === item.id) === index);
}

interface SlotState<T> { value: T; status: LoadStatus; failure: SavedTravelFailure | null }

/** Each key owns its committed value and write queue; failed writes never publish a proposed value. */
function createSlot<T>(key: string, empty: T, parse: (raw: string) => T, serialize: (value: T) => string, notify: () => void, onFailure: (state: SavedTravelFailureEvent) => void) {
  let value = freeze(empty); let readStatus: LoadStatus = 'loading'; let readFailure: SavedTravelFailure | null = null;
  let mutationFailure: SavedTravelFailure | null = null;
  let storage: SavedTravelStorage | undefined; let initialization: Promise<void> | undefined;
  let committedMutation = false; let requested = 0; let settled = 0;
  let writes: Promise<unknown> = Promise.resolve();
  const committedState = (): SlotState<T> => ({
    value, status: committedMutation ? 'ready' : readStatus,
    failure: mutationFailure ?? readFailure,
  });
  // A notification from the other key must not expose an obsolete read/write
  // while this key still has a newer replacement or removal pending.
  let visible = committedState();
  function publish() { visible = committedState(); notify(); }
  return {
    state: () => visible,
    initialize(target: SavedTravelStorage): Promise<void> {
      if (initialization) return initialization;
      storage = target;
      initialization = (async () => {
        let loaded = empty; let failure: SavedTravelFailure | null = null;
        try {
          let raw: string | null;
          try { raw = await target.getItem(key); } catch { onFailure('read-failed'); invalid('storage-unavailable'); }
          try { loaded = raw === null ? empty : parse(raw); } catch (error) { onFailure('invalid'); throw error; }
        } catch (error) { failure = reason(error); }
        // Even a read begun before removeItem can complete with the old bytes.
        if (!committedMutation) { value = freeze(loaded); readStatus = failure ? 'unavailable' : 'ready'; readFailure = failure; }
        if (mutationFailure === 'not-ready') mutationFailure = null;
        if (requested === settled) publish();
      })();
      return initialization;
    },
    mutate(change: (previous: T) => T, remove: boolean | ((next: T) => boolean) = false, requireLoaded = false): Promise<boolean> {
      if (!storage) { mutationFailure = 'not-ready'; publish(); return Promise.resolve(false); }
      const target = storage; const operation = ++requested;
      const task = writes.then(async () => {
        try {
          if (requireLoaded && committedState().status !== 'ready') invalid(committedState().failure ?? 'not-ready');
          const next = freeze(change(value));
          const deleting = typeof remove === 'function' ? remove(next) : remove;
          const serialized = deleting ? undefined : serialize(next);
          try {
            if (deleting) await target.removeItem(key);
            else await target.setItem(key, serialized!);
          } catch { onFailure(deleting ? 'remove-failed' : 'write-failed'); invalid('storage-unavailable'); }
          value = next; committedMutation = true; readFailure = null; mutationFailure = null;
          return true;
        } catch (error) { mutationFailure = reason(error); return false; }
        finally { settled = operation; if (operation === requested) publish(); }
      });
      writes = task;
      return task;
    },
  };
}

export function createSavedTravel(options: StoreOptions = {}) {
  const now = options.now ?? Date.now;
  function onFailure(state: SavedTravelFailureEvent) {
    try { options.onFailure?.(state); } catch { /* Diagnostics must not change persistence outcomes. */ }
  }
  const listeners = new Set<() => void>();
  let snapshot: SavedTravelSnapshot = Object.freeze({
    journeys: Object.freeze([]), stops: Object.freeze([]), journeyStatus: 'loading', stopsStatus: 'loading', journeyFailure: null, stopsFailure: null,
  });
  function shortcut(saved: SavedStop): SavedStopEntry {
    const current: Stop = { id: saved.id, code: saved.code, name: saved.name, coordinate: saved.coordinate, lines: saved.line ? [saved.line] : [] };
    return { saved, current, ...(saved.line ? { line: saved.line } : {}) };
  }
  function notify() {
    const journey = journeys.state(); const savedStops = stops.state();
    snapshot = freeze({
      journeys: journey.value, journeyStatus: journey.status, journeyFailure: journey.failure,
      stops: savedStops.value.map(shortcut),
      stopsStatus: savedStops.status, stopsFailure: savedStops.failure,
    });
    for (const listener of listeners) { try { listener(); } catch { /* Observers must not interrupt storage operations. */ } }
  }
  const journeys = createSlot<SavedJourney[]>(JOURNEY_STORAGE_KEY, [], readJourneys, encodeJourneys, notify, onFailure);
  const stops = createSlot<SavedStop[]>(STOPS_STORAGE_KEY, [], stopList,
    value => encode({ version: 1, stops: value }, MAX_STOPS_BYTES), notify, onFailure);
  let initialization: Promise<void> | undefined;
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    initialize(storage: SavedTravelStorage): Promise<void> {
      initialization ??= Promise.all([journeys.initialize(storage), stops.initialize(storage)]).then(() => undefined);
      return initialization;
    },
    saveJourney(input: SavedJourneyInput): Promise<boolean> {
      // Capture the selected plan now: later UI edits cannot change an already queued save.
      let next: SavedJourney; let failure: SavedTravelFailure | undefined;
      try { next = { ...journeyInput(input), savedAt: timestamp(now()) }; } catch (error) { failure = reason(error); }
      return journeys.mutate(previous => {
        if (failure) invalid(failure);
        const key = journeyKey(next!);
        const others = previous.filter(item => journeyKey(item) !== key);
        if (others.length >= MAX_SAVED_JOURNEYS) invalid('journeys-full');
        return [next!, ...others];
      }, false, true);
    },
    // Use the immutable object the user saw. A stale confirmation cannot
    // delete a replacement saved while the original dialog was open.
    removeJourney: (selected: SavedJourney) => journeys.mutate(
      previous => previous.filter(item => item !== selected), next => next.length === 0, true,
    ),
    clearJourneys: () => journeys.mutate(() => [], true),
    /** Save the stop as shown. `line` must be one of the stop's listed lines. */
    saveStop(selected: Stop, line?: string): Promise<boolean> {
      let next: SavedStop; let failure: SavedTravelFailure | undefined;
      try {
        if (line !== undefined && !selected.lines.includes(line)) invalid('line-unavailable');
        next = savedStop({ ...selected, line, datasetVersion: STOP_SOURCE });
        if (next.id !== selected.id) invalid('stop-unavailable');
      } catch (error) { failure = reason(error); }
      return stops.mutate(previous => {
        if (failure) invalid(failure);
        const others = previous.filter(item => item.id !== next!.id);
        if (others.length >= MAX_SAVED_STOPS) invalid('limit-reached');
        return [next!, ...others];
      }, false, true);
    },
    removeStop: (id: string) => stops.mutate(previous => {
      text(id, 128);
      return previous.filter(item => item.id !== id);
    }, false, true),
    clearStops: () => stops.mutate(() => [], true),
    /** Everything saved, in the encodings the store itself writes and validates, for a backup file. */
    exportAll(): { stops: SavedStop[]; journeys: string[] } {
      // An empty list from a store still loading or unreadable would pass for "nothing saved".
      if (stops.state().status !== 'ready' || journeys.state().status !== 'ready') invalid('not-ready');
      return { stops: stops.state().value.slice(), journeys: journeys.state().value.map(encodeJourney) };
    },
    /**
     * Adds the stops and journeys of a backup that are not saved yet, each through the store's own
     * validation. Nothing saved is replaced or removed. What is damaged or does not fit is left out,
     * and `failed` says so: only an entry already saved is skipped silently.
     */
    async importAll(input: { stops?: unknown; journeys?: unknown }): Promise<{ stops: number; journeys: number; failed: boolean }> {
      const newStops: SavedStop[] = [], newJourneys: SavedJourney[] = [];
      const listed = (value: unknown) => Array.isArray(value) ? value : [];
      let damaged = listed(input.stops).length > MAX_SAVED_STOPS || listed(input.journeys).length > MAX_SAVED_JOURNEYS;
      for (const value of listed(input.stops).slice(0, MAX_SAVED_STOPS)) {
        try { newStops.push(savedStop(value)); } catch { damaged = true; /* One damaged entry does not stop the rest. */ }
      }
      for (const value of listed(input.journeys).slice(0, MAX_SAVED_JOURNEYS)) {
        try { newJourneys.push(readJourney(text(value, MAX_JOURNEY_BYTES))); } catch { damaged = true; }
      }
      let addedStops = 0, addedJourneys = 0, stopsLeft = false, journeysLeft = false;
      const stopsStored = !newStops.length || await stops.mutate(previous => {
        const next = previous.slice();
        addedStops = 0; stopsLeft = false;
        for (const item of newStops) {
          if (next.some(other => other.id === item.id)) continue;
          if (next.length >= MAX_SAVED_STOPS) { stopsLeft = true; continue; }
          next.push(item); addedStops++;
        }
        return next;
      }, false, true);
      const journeysStored = !newJourneys.length || await journeys.mutate(previous => {
        let next = previous.slice();
        addedJourneys = 0; journeysLeft = false;
        for (const item of newJourneys) {
          if (next.some(other => journeyKey(other) === journeyKey(item))) continue;
          if (next.length >= MAX_SAVED_JOURNEYS) { journeysLeft = true; continue; }
          try { encodeJourneys([...next, item]); } catch { journeysLeft = true; continue; }
          next = [...next, item]; addedJourneys++;
        }
        return next;
      }, next => next.length === 0, true);
      return {
        stops: stopsStored ? addedStops : 0, journeys: journeysStored ? addedJourneys : 0,
        failed: !stopsStored || !journeysStored || damaged || stopsLeft || journeysLeft,
      };
    },
  };
}

export const savedTravel = createSavedTravel({ onFailure: state => diagnostics.record({ type: 'saved-travel', state }) });
