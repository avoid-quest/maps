import type { Place } from '../domain/types';
import { disputedPin } from './branch-review';
import { savedPlace } from './saved-place';

const KEY = '@avoid-maps/recent-places-v1';
export const RECENT_LIMIT = 6;
interface Storage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

interface Snapshot {
  ready: boolean;
  enabled: boolean;
  places: readonly Place[];
  error?: 'read' | 'write';
}

// Only published places explicitly opened from result rows qualify.
// Never persist input, a dropped point, a device location, or a stop snapshot.
function recent(value: unknown) {
  const place = savedPlace(value);
  if (!place || !/^(?:osm|overture|locality|rail|geonames):./.test(place.id) || disputedPin(place)) return;
  return JSON.stringify(place).length <= 8192 ? place : undefined;
}

function read(raw: string | null): Snapshot {
  if (raw === null) return { ready: true, enabled: false, places: [] };
  if (raw.length > 64 * 1024) throw new Error();
  const data = JSON.parse(raw);
  if (data?.version !== 1 || data.enabled !== true || !Array.isArray(data.places) || data.places.length > RECENT_LIMIT) throw new Error();
  const places: Place[] = [];
  for (const row of data.places) {
    const place = recent(row);
    if (place && !places.some(item => item.id === place.id)) places.push(place);
  }
  return { ready: true, enabled: true, places };
}

/** The preference and its entries have one storage key. Turning it off
 * withdraws the list synchronously, then removes that key after any older
 * write. A damaged preference never grants permission to start collecting. */
export function createRecentPlaces() {
  let snapshot: Snapshot = { ready: false, enabled: false, places: [] };
  let storage: Storage | undefined;
  let init: Promise<void> | undefined;
  let queue = Promise.resolve();
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot) => { snapshot = next; listeners.forEach(listener => listener()); };

  function commit(enabled: boolean, places: readonly Place[]) {
    if (!snapshot.ready || !storage) return Promise.resolve();
    const target = storage;
    const next = { ready: true, enabled, places };
    publish(next);
    queue = queue.then(async () => {
      if (snapshot !== next) return;
      try {
        if (enabled) await target.setItem(KEY, JSON.stringify({ version: 1, enabled, places }));
        else await target.removeItem(KEY);
      } catch {
        if (snapshot === next) publish({ ...next, error: 'write' });
      }
    });
    return queue;
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    initialize(target: Storage) {
      storage ??= target;
      return init ??= (async () => {
        try { publish(read(await target.getItem(KEY))); }
        catch { publish({ ready: true, enabled: false, places: [], error: 'read' }); }
      })();
    },
    setEnabled(enabled: boolean) {
      if (enabled && snapshot.error) return Promise.resolve();
      return commit(enabled, enabled ? snapshot.places : []);
    },
    remember(value: Place) {
      if (!snapshot.enabled || snapshot.error) return Promise.resolve();
      const place = recent(value);
      if (!place) return Promise.resolve();
      return commit(true, [place, ...snapshot.places.filter(p => p.id !== place.id)].slice(0, RECENT_LIMIT));
    },
    remove(id: string) {
      if (!snapshot.enabled) return Promise.resolve();
      return commit(true, snapshot.places.filter(place => place.id !== id));
    },
    clear() { return commit(snapshot.enabled, []); },
    retry() { return snapshot.error === 'write' ? commit(snapshot.enabled, snapshot.places) : Promise.resolve(); },
  };
}

export const recentPlaces = createRecentPlaces();
