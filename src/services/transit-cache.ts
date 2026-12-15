import type { Coordinate, Stop, StopMode, TransitAlert } from '../domain/types';
import { distanceMeters, validCoordinate } from './geo';
import { areaKey, isMatoId, type Departure, type PatternWindow, type StopBoard } from './mato-transit';

/**
 * The last successful MATO answers, for a disconnected or failing network. Memory holds boards per
 * stop and stop lists per rounded map centre. The device keeps at most 20 boards and 6 stop lists,
 * each under 6 hours old, and never a map centre or the device position: an offline stop list is
 * chosen by the distance of its own public stops. The stored stops still reveal recently opened
 * stops and viewed areas, which Impostazioni can clear.
 */
export const TRANSIT_CACHE_KEY = '@avoid-maps/transit-cache-v1';
export const CACHE_MAX_AGE_MS = 6 * 3_600_000;
const MAX_BOARDS = 20;
const MAX_AREAS = 6;
/** A stored stop list answers a centre with one of its stops this close. */
const AREA_MATCH_METERS = 400;
/** A board refreshed every 30 s reaches storage at most this often. */
const BOARD_WRITE_INTERVAL_MS = 5 * 60_000;
const MAX_BYTES = 512 * 1024;

export interface CacheStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
  removeItem(key: string): Promise<unknown>;
}
export interface CachedArea { stops: Stop[]; fetchedAt: number; exact: boolean }

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const string = (value: unknown, maximum = 200): value is string => typeof value === 'string' && value.length <= maximum;
const instant = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 946_684_800_000 && value < 4_102_444_800_000;
const MODES: readonly StopMode[] = ['metro', 'tram', 'bus', 'rail'];

function storedStop(value: unknown): Stop | null {
  const item = record(value), point = record(item?.coordinate);
  const coordinate = { latitude: point?.latitude as number, longitude: point?.longitude as number };
  if (!item || !string(item.id, 81) || !isMatoId(item.id) || !string(item.name) || !item.name || !string(item.code, 16)
    || typeof coordinate.latitude !== 'number' || typeof coordinate.longitude !== 'number' || !validCoordinate(coordinate)
    || !Array.isArray(item.lines) || item.lines.length > 200 || !item.lines.every(line => string(line, 32) && line)) return null;
  const mode = MODES.find(candidate => candidate === item.mode);
  return { id: item.id, code: item.code, name: item.name, coordinate, lines: item.lines as string[], ...(mode ? { mode } : {}) };
}

function storedDeparture(value: unknown): Departure | null {
  const item = record(value);
  if (!item || !string(item.id) || !string(item.tripId, 81) || !isMatoId(item.tripId) || !string(item.serviceDate, 8)
    || !/^\d{8}$/.test(item.serviceDate) || !string(item.line, 32) || !item.line || !string(item.pattern, 120)
    || !instant(item.scheduledAt) || !instant(item.expectedAt)
    || (item.state !== 'predicted' && item.state !== 'scheduled' && item.state !== 'cancelled')) return null;
  const optional = (key: string, maximum = 200) => string(item[key], maximum) ? { [key]: item[key] } : {};
  const mode = MODES.find(candidate => candidate === item.mode);
  return {
    id: item.id, tripId: item.tripId, serviceDate: item.serviceDate, line: item.line, pattern: item.pattern,
    scheduledAt: item.scheduledAt, expectedAt: item.expectedAt, state: item.state,
    ...(mode ? { mode } : {}), ...optional('headsign'), ...optional('operator'), ...optional('color', 6), ...optional('textColor', 6),
  };
}

function storedAlert(value: unknown): TransitAlert | null {
  const item = record(value), target = record(item?.target);
  if (!item || !string(item.id) || !string(item.title, 500) || !string(item.description, 5000) || !string(item.source)
    || (item.url !== undefined && !string(item.url, 4096)) || !target || (target.scope !== 'stop' && target.scope !== 'route')
    || !Array.isArray(target.lines) || !target.lines.every(line => string(line, 32))) return null;
  return {
    id: item.id, title: item.title, description: item.description, source: item.source,
    ...(item.url ? { url: item.url as string } : {}), target: { scope: target.scope, lines: target.lines as string[] },
  };
}

function storedBoard(value: unknown): StopBoard | null {
  const item = record(value);
  const stop = storedStop(item?.stop);
  if (!item || !stop || !instant(item.fetchedAt) || !Array.isArray(item.departures) || !Array.isArray(item.patterns) || !Array.isArray(item.alerts)) return null;
  const departures = item.departures.map(storedDeparture);
  const alerts = item.alerts.map(storedAlert);
  const patterns = item.patterns.map(value => {
    const pattern = record(value);
    return pattern && string(pattern.code, 120) && string(pattern.line, 32) && typeof pattern.full === 'boolean'
      && typeof pattern.lastAt === 'number' ? { code: pattern.code, line: pattern.line, full: pattern.full, lastAt: pattern.lastAt } : null;
  });
  // A partly unreadable board would hide departures: discard it whole.
  if (departures.includes(null) || alerts.includes(null) || patterns.includes(null)) return null;
  return {
    stop, fetchedAt: item.fetchedAt, departures: departures as Departure[], alerts: alerts as TransitAlert[],
    patterns: patterns as PatternWindow[], incomplete: item.incomplete === true,
  };
}

export function createTransitCache(options: { now?: () => number; writeDelayMs?: number } = {}) {
  const now = options.now ?? (() => Date.now());
  const boards = new Map<string, StopBoard>();
  const areas = new Map<string, { stops: Stop[]; fetchedAt: number }>();
  const written = new Map<string, number>();
  let storage: CacheStorage | undefined;
  let loading: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  const fresh = (at: number) => now() - at <= CACHE_MAX_AGE_MS && now() - at >= -60_000;

  function prune() {
    for (const [key, board] of boards) if (!fresh(board.fetchedAt)) boards.delete(key);
    for (const [key, area] of areas) if (!fresh(area.fetchedAt)) areas.delete(key);
    while (boards.size > MAX_BOARDS) boards.delete(boards.keys().next().value!);
    while (areas.size > 30) areas.delete(areas.keys().next().value!);
  }
  function persist() {
    if (!storage) return;
    clearTimeout(timer);
    const target = storage, started = generation;
    timer = setTimeout(() => {
      if (started !== generation) return;
      prune();
      const stored = [...areas.values()].slice(-MAX_AREAS);
      const value = JSON.stringify({ version: 1, boards: [...boards.values()], areas: stored });
      if (value.length > MAX_BYTES) return;
      for (const board of boards.values()) written.set(board.stop.id, board.fetchedAt);
      void target.setItem(TRANSIT_CACHE_KEY, value).catch(() => undefined);
    }, options.writeDelayMs ?? 2_000);
  }

  return {
    /** Read the stored answers once. Unreadable storage leaves only this session's answers. */
    load(target: CacheStorage): Promise<void> {
      storage = target;
      loading ??= (async () => {
        try {
          const raw = await target.getItem(TRANSIT_CACHE_KEY);
          const value = raw && raw.length <= MAX_BYTES ? record(JSON.parse(raw)) : undefined;
          if (value?.version !== 1) return;
          for (const item of Array.isArray(value.boards) ? value.boards.slice(-MAX_BOARDS) : []) {
            const board = storedBoard(item);
            if (board && fresh(board.fetchedAt) && !boards.has(board.stop.id)) boards.set(board.stop.id, board);
          }
          for (const [index, item] of (Array.isArray(value.areas) ? value.areas.slice(-MAX_AREAS) : []).entries()) {
            const area = record(item);
            const stops = Array.isArray(area?.stops) ? area.stops.map(storedStop) : [];
            if (!area || !instant(area.fetchedAt) || !fresh(area.fetchedAt) || !stops.length || stops.includes(null)) continue;
            // Stored lists are found by their stops, never by a stored centre.
            if (!areas.has(`stored:${index}`)) areas.set(`stored:${index}`, { stops: stops as Stop[], fetchedAt: area.fetchedAt });
          }
        } catch { /* An unreadable cache is ignored and replaced by the next answer. */ }
      })();
      return loading;
    },
    board(stopId: string): StopBoard | undefined {
      const board = boards.get(stopId);
      return board && fresh(board.fetchedAt) ? board : undefined;
    },
    putBoard(board: StopBoard) {
      boards.delete(board.stop.id);
      boards.set(board.stop.id, board);
      prune();
      const last = written.get(board.stop.id);
      if (last === undefined || board.fetchedAt - last >= BOARD_WRITE_INTERVAL_MS) persist();
    },
    /** The answer for this rounded centre, else (offline) a stored list with a stop nearby. */
    area(center: Coordinate): CachedArea | undefined {
      const exact = areas.get(areaKey(center));
      if (exact && fresh(exact.fetchedAt)) return { ...exact, exact: true };
      let best: { stops: Stop[]; fetchedAt: number } | undefined;
      for (const area of areas.values()) {
        if (!fresh(area.fetchedAt) || (best && best.fetchedAt >= area.fetchedAt)) continue;
        if (area.stops.some(stop => distanceMeters(center, stop.coordinate) <= AREA_MATCH_METERS)) best = area;
      }
      return best && { ...best, exact: false };
    },
    putArea(center: Coordinate, stops: Stop[], fetchedAt = now()) {
      const key = areaKey(center);
      areas.delete(key);
      areas.set(key, { stops, fetchedAt });
      prune();
      if (stops.length) persist();
    },
    clear(): Promise<void> {
      generation++;
      clearTimeout(timer);
      boards.clear(); areas.clear(); written.clear();
      return storage ? storage.removeItem(TRANSIT_CACHE_KEY).then(() => undefined) : Promise.resolve();
    },
  };
}

export const transitCache = createTransitCache();
