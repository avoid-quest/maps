/** Foreground lookup shared by manual Locate and an already-authorized launch. */
export interface CurrentLocation { coordinate: [number, number]; accuracy: number | null; timestamp: number }
export class LocationError extends Error {
  constructor(public code: 'denied' | 'unavailable' | 'timeout', message: string) { super(message); this.name = 'LocationError'; }
}
export interface LocationSample {
  timestamp: number;
  coords: { longitude: number; latitude: number; accuracy?: number | null };
}
interface LocationSource {
  addListener(listener: (position: LocationSample) => void): void;
  removeListener(listener: (position: LocationSample) => void): void;
  getCurrentPosition(): Promise<LocationSample | undefined>;
}

export const FRESH_LOCATION_MS = 15_000;
export const STREET_ACCURACY_METERS = 100;
const MAX_CACHE_AGE_MS = 60_000;
// One update cycle is enough to prefer a newer sample when the cache is
// already usable. It is not a deadline for the first fix from cold GPS.
const LIVE_UPDATE_WINDOW_MS = 1250;

function accuracyRadius(position: LocationSample) {
  const radius = position.coords.accuracy;
  return radius && radius > 0 && Number.isFinite(radius) ? radius : Infinity;
}

function validCache(position: LocationSample) {
  const { longitude, latitude } = position.coords;
  const age = Date.now() - position.timestamp;
  return age >= 0 && age < MAX_CACHE_AGE_MS && Number.isFinite(position.timestamp)
    && Number.isFinite(longitude) && Math.abs(longitude) <= 180 && Number.isFinite(latitude) && Math.abs(latitude) <= 90;
}

function newer(previous: LocationSample | undefined, next: LocationSample) {
  if (!previous || !validCache(previous) || next.timestamp > previous.timestamp) return next;
  return next.timestamp === previous.timestamp && accuracyRadius(next) < accuracyRadius(previous) ? next : previous;
}

interface LocationOptions { timeoutMs?: number; approximateOnly?: boolean }

export function waitForLocation(source: LocationSource, onInactive: (listener: () => void) => () => void,
  { timeoutMs = 30_000, approximateOnly = false }: LocationOptions = {}): Promise<CurrentLocation> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let fallback: LocationSample | undefined;
    let recent: LocationSample | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;
    let removeActivity = () => {};
    const finish = (position?: LocationSample, error?: LocationError) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearTimeout(grace); removeActivity(); source.removeListener(listener);
      if (error) reject(error);
      else if (position) resolve({ coordinate: [position.coords.longitude, position.coords.latitude], accuracy: position.coords.accuracy ?? null, timestamp: position.timestamp });
    };
    const usable = (position: LocationSample) => Date.now() - position.timestamp < FRESH_LOCATION_MS
      && (approximateOnly || accuracyRadius(position) <= STREET_ACCURACY_METERS);
    const listener = (position: LocationSample) => {
      if (settled || !validCache(position)) return;
      // Both the synchronous JS replay in addListener and Android's
      // getCurrentPosition return cached data. Never stop listening for GPS
      // just because we have a fallback that a route origin must reject.
      fallback = newer(fallback, position);
      if (!usable(position)) return;
      if (Date.now() - position.timestamp < LIVE_UPDATE_WINDOW_MS) {
        finish(position);
        return;
      }
      recent = newer(recent, position);
      grace ??= setTimeout(() => {
        grace = undefined;
        if (recent && validCache(recent) && usable(recent)) finish(recent);
      }, LIVE_UPDATE_WINDOW_MS);
    };
    const timer = setTimeout(() => {
      if (recent && validCache(recent) && usable(recent)) finish(recent);
      else if (fallback && validCache(fallback)) finish(fallback);
      else finish(undefined, new LocationError('timeout', 'Posizione non ancora disponibile. Riprova all’aperto oppure scegli un punto sulla mappa.'));
    }, timeoutMs);
    removeActivity = onInactive(() => finish(undefined, new LocationError('unavailable', 'Richiesta posizione interrotta.')));
    if (settled) { removeActivity(); return; }
    try {
      source.addListener(listener);
      if (!settled) source.getCurrentPosition().then(position => { if (position) listener(position); }).catch(() => {});
    } catch {
      finish(undefined, new LocationError('unavailable', 'Posizione non disponibile. Riprova oppure scegli un punto sulla mappa.'));
    }
  });
}

export function createLocationLookup(authorize: (request: boolean) => Promise<boolean | 'approximate'>, acquire: (options: LocationOptions) => Promise<CurrentLocation>) {
  let pending: Promise<CurrentLocation> | undefined;
  const lookup = async (request: boolean) => {
    const permission = await authorize(request);
    if (!permission) {
      if (!request) return null;
      throw new LocationError('denied', 'Posizione non autorizzata. Puoi comunque cercare sulla mappa.');
    }
    pending ??= acquire({ approximateOnly: permission === 'approximate' }).finally(() => { pending = undefined; });
    return pending;
  };
  return {
    getCurrentLocation: () => lookup(true) as Promise<CurrentLocation>,
    getAuthorizedLocation: () => lookup(false),
    /** Reads whether precise location is granted, without prompting or starting a request.
     * An approximate grant cannot produce a route origin. */
    isAuthorized: async () => (await authorize(false)) === true,
  };
}
