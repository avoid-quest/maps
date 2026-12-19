import type { Place, Stop } from '../domain/types';
import { disputedPin } from './branch-review';
import { normalize, validCoordinate } from './geo';
import { savedPlace } from './saved-place';

export const HISTORY_KEY = '@avoid-maps/history-v1';
/** The earlier opt-in list of opened places, migrated once into the history. */
export const LEGACY_RECENTS_KEY = '@avoid-maps/recent-places-v1';
export const HISTORY_LIMIT = 50;
const MAX_BYTES = 256 * 1024;
const MAX_PLACE_BYTES = 8192;

/** What the user did, newest first: a submitted search, an opened place, a route destination or a stop. */
export type HistoryEntry =
  | { kind: 'query'; text: string; at: number }
  | { kind: 'place' | 'route'; place: Place; at: number }
  | { kind: 'stop'; stop: Stop; at: number };
export type PlaceVisit = Extract<HistoryEntry, { place: Place }>;
export const placeVisit = (entry: HistoryEntry): entry is PlaceVisit => entry.kind === 'place' || entry.kind === 'route';
export type HistoryInput =
  | { kind: 'query'; text: string }
  | { kind: 'place' | 'route'; place: Place }
  | { kind: 'stop'; stop: Stop };
export interface HistorySnapshot {
  ready: boolean;
  enabled: boolean;
  entries: readonly HistoryEntry[];
  error?: 'read' | 'write';
}
interface Storage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const label = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/** A place opens again as the same published record. Dropped points, the
 * device position and disputed branches are never kept. */
function publishedPlace(value: unknown) {
  const place = savedPlace(value);
  if (!place || !/^(?:osm|overture|locality|rail|geonames|parking):./.test(place.id) || disputedPin(place)) return;
  return JSON.stringify(place).length <= MAX_PLACE_BYTES ? place : undefined;
}

/** Identity, name and lines only: never a distance from the device. */
function stopSnapshot(value: unknown): Stop | undefined {
  if (!record(value) || !label(value.id, 128) || typeof value.code !== 'string' || value.code.length > 128
    || !label(value.name, 256) || !record(value.coordinate)) return;
  const { latitude, longitude } = value.coordinate;
  if (typeof latitude !== 'number' || typeof longitude !== 'number' || !validCoordinate({ latitude, longitude })) return;
  const lines = Array.isArray(value.lines) ? value.lines.filter(line => label(line, 16)).slice(0, 64) : [];
  // Entries from builds with a bundled GTT timetable hold its stop_id; MATO knows the stop by its public code.
  const id = value.id.includes(':') ? value.id : /^\d{1,8}$/.test(value.code) ? `gtt:${value.code}` : undefined;
  return id ? { id, code: value.code, name: value.name, coordinate: { latitude, longitude }, lines } : undefined;
}

function entry(value: unknown): HistoryEntry | undefined {
  if (!record(value)) return;
  const at = typeof value.at === 'number' && Number.isFinite(value.at) && value.at >= 0 ? value.at : 0;
  if (value.kind === 'query') {
    const text = typeof value.text === 'string' ? value.text.trim().replace(/\s+/g, ' ') : '';
    return text && text.length <= 200 && normalize(text) ? { kind: 'query', text, at } : undefined;
  }
  if (value.kind === 'place' || value.kind === 'route') {
    const place = publishedPlace(value.place);
    return place && { kind: value.kind, place, at };
  }
  if (value.kind === 'stop') {
    const stop = stopSnapshot(value.stop);
    return stop && { kind: 'stop', stop, at };
  }
}

/** A place and directions to it share one entry: the latest action wins. */
export function historyKey(item: HistoryInput): string {
  return item.kind === 'query' ? `query:${normalize(item.text)}` : item.kind === 'stop' ? `stop:${item.stop.id}` : `place:${item.place.id}`;
}

function unique(entries: readonly (HistoryEntry | undefined)[]) {
  const seen = new Set<string>();
  return entries.filter((item): item is HistoryEntry => {
    if (!item || seen.has(historyKey(item))) return false;
    seen.add(historyKey(item));
    return true;
  }).slice(0, HISTORY_LIMIT);
}

function encode(enabled: boolean, entries: readonly HistoryEntry[]) {
  let kept = entries;
  let raw = JSON.stringify({ version: 1, enabled, entries: kept });
  while (raw.length > MAX_BYTES && kept.length) raw = JSON.stringify({ version: 1, enabled, entries: kept = kept.slice(0, -1) });
  return raw;
}

function read(raw: string): Pick<HistorySnapshot, 'enabled' | 'entries'> {
  if (raw.length > MAX_BYTES * 2) throw new Error();
  const data = JSON.parse(raw);
  if (data?.version !== 1 || typeof data.enabled !== 'boolean' || !Array.isArray(data.entries) || data.entries.length > HISTORY_LIMIT) throw new Error();
  return { enabled: data.enabled, entries: data.enabled ? unique(data.entries.map(entry)) : [] };
}

/** Only an enabled earlier list holds places; anything else carries nothing over. */
function legacy(raw: string | null): HistoryEntry[] {
  try {
    const data = raw === null ? null : JSON.parse(raw);
    if (data?.version !== 1 || data.enabled !== true || !Array.isArray(data.places)) return [];
    // Those places carry no time. Their order is kept and the time stays unknown (0).
    return unique(data.places.map((place: unknown) => entry({ kind: 'place', place, at: 0 })));
  } catch { return []; }
}

/**
 * On-device history, on unless the user turns it off. Turning it off deletes
 * the entries and stops recording; nothing here is ever sent anywhere. Every
 * change is visible at once, and writes are serialized so a later change wins.
 * Unreadable data pauses recording until the user clears it.
 */
export function createSearchHistory({ now = Date.now }: { now?: () => number } = {}) {
  let snapshot: HistorySnapshot = { ready: false, enabled: true, entries: [] };
  let storage: Storage | undefined;
  let init: Promise<void> | undefined;
  let queue = Promise.resolve();
  const listeners = new Set<() => void>();
  const publish = (next: HistorySnapshot) => { snapshot = next; listeners.forEach(listener => listener()); };

  function commit(enabled: boolean, entries: readonly HistoryEntry[]) {
    if (!snapshot.ready || !storage) return Promise.resolve();
    const target = storage;
    const next: HistorySnapshot = { ready: true, enabled, entries };
    publish(next);
    queue = queue.then(async () => {
      if (snapshot !== next) return;
      try { await target.setItem(HISTORY_KEY, encode(enabled, entries)); }
      catch { if (snapshot === next) publish({ ...next, error: 'write' }); }
    });
    return queue;
  }
  const unreadable = () => publish({ ready: true, enabled: false, entries: [], error: 'read' });
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    initialize(target: Storage) {
      storage ??= target;
      return init ??= (async () => {
        let raw: string | null, old: string | null;
        try { [raw, old] = await Promise.all([target.getItem(HISTORY_KEY), target.getItem(LEGACY_RECENTS_KEY)]); }
        catch { unreadable(); return; }
        if (raw !== null) {
          try { publish({ ready: true, ...read(raw) }); } catch { unreadable(); return; }
        } else {
          publish({ ready: true, enabled: true, entries: legacy(old) });
          if (snapshot.entries.length) await commit(true, snapshot.entries);
        }
        // Keep the old list until its places are safely in the history.
        if (old !== null && !snapshot.error) await target.removeItem(LEGACY_RECENTS_KEY).catch(() => {});
      })();
    },
    setEnabled(enabled: boolean) {
      if (snapshot.error === 'read') return Promise.resolve();
      return commit(enabled, enabled ? snapshot.entries : []);
    },
    record(input: HistoryInput) {
      if (!snapshot.ready || !snapshot.enabled || snapshot.error) return Promise.resolve();
      const item = entry({ ...input, at: now() });
      if (!item) return Promise.resolve();
      const key = historyKey(item);
      return commit(true, [item, ...snapshot.entries.filter(other => historyKey(other) !== key)].slice(0, HISTORY_LIMIT));
    },
    remove(key: string) {
      if (!snapshot.entries.some(item => historyKey(item) === key)) return Promise.resolve();
      return commit(snapshot.enabled, snapshot.entries.filter(item => historyKey(item) !== key));
    },
    /** Also resets unreadable data, after which recording resumes. */
    clear() { return commit(snapshot.error === 'read' || snapshot.enabled, []); },
    retry() { return snapshot.error === 'write' ? commit(snapshot.enabled, snapshot.entries) : Promise.resolve(); },
  };
}

export type SearchHistory = ReturnType<typeof createSearchHistory>;
export const searchHistory = createSearchHistory();
