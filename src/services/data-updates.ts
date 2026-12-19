import { romeMoment } from '../domain/rome-calendar';
import { REFRESHABLE_PACKS } from './data-pack-names';
import { discardStoredPacks, packRevision, peekPack, preloadPack, readPack, storePack } from './data-packs';
import { providerUrl } from './endpoints';
import { fetchStopList } from './mato-transit';
import { checkAbort, fetchJSON, fetchResponse } from './network';
import { acceptableStopList, buildStopListInSlices, type StopListPackage } from './stop-list-build';
import { acceptableUpdate, build, QUERY, type OverpassExport, type SurveillancePackage } from './surveillance-build';
import { decodeUtf8 } from './utf8';
import { acceptableFeed, parseAccessControl, ZTL_FEED_PATH, type ZtlFeedPackage } from './ztl-feed';

export const DATA_UPDATES_KEY = '@avoid-maps/data-updates-v1';
/** A copy older than this is refreshed the next time the app is open. */
const UPDATE_INTERVAL_MS = 7 * 86_400_000;
/** After an attempt the source did not answer, the app waits this long before trying again on its own. */
const RETRY_INTERVAL_MS = 86_400_000;
const DATASETS = REFRESHABLE_PACKS;
export type DatasetId = typeof REFRESHABLE_PACKS[number];
/** `kept`: the source answered, but its data did not pass the checks and the copy in use stays. */
export type UpdateOutcome = 'updated' | 'kept' | 'failed' | 'skipped';
export interface DataUpdateStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
}
export interface DataUpdatesSnapshot {
  ready: boolean;
  /** Whether the app refreshes these files on its own while it is open. */
  automatic: boolean;
  storage: 'loading' | 'local' | 'unavailable';
  updating: boolean;
  /** Changes when a refreshed copy replaces the one in use. */
  revision: number;
}
interface Stored { version: 1; automatic: boolean; app: string; checkedAt: Partial<Record<DatasetId, number>>; attemptedAt: Partial<Record<DatasetId, number>> }

const OVERPASS_PATH = '/api/interpreter';

/**
 * Shared refresh pipeline for every whole-region dataset: fetch, parse/build (malformed answers
 * count as refused/'kept', never retried daily), preload & validate against the copy in use, then
 * write atomically off the JS thread. Storage failures propagate as 'failed' without advancing
 * `checkedAt`.
 */
async function applyUpdate<Raw, Pack>(
  id: DatasetId,
  signal: AbortSignal,
  fetchRaw: () => Promise<Raw>,
  parse: (raw: Raw) => Pack | null | Promise<Pack | null>,
  accept: (next: Pack, previous: Pack) => boolean,
): Promise<boolean> {
  const raw = await fetchRaw();
  let next: Pack | null;
  // A malformed answer is refused. Leaving the app or switching updates off mid-read is a cancellation instead.
  try { next = await parse(raw); } catch { checkAbort(signal); return false; }
  if (!next) return false;
  await preloadPack(id);
  // A cancelled refresh replaces nothing. The store checks once more before its rename; a rename already
  // done is a finished update and is recorded as one.
  checkAbort(signal);
  if (!accept(next, readPack<Pack>(id))) return false;
  await storePack(id, next, signal);
  return true;
}

/**
 * Each dataset is one whole-region file, the same request for every user: the source learns an
 * address and a time, nothing about where the user is or what they look at. The bundled copy is
 * the first-launch and offline seed. A fetched copy replaces it only after the same builder and
 * checks accept it; any failure keeps the copy in use.
 */
const sources: Record<DatasetId, (signal: AbortSignal, today: string) => Promise<boolean>> = {
  'osm-surveillance': (signal, today) => applyUpdate<OverpassExport, SurveillancePackage>(
    'osm-surveillance', signal,
    () => fetchJSON<OverpassExport>(providerUrl('overpass', OVERPASS_PATH), {
      method: 'POST', signal, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: `data=${encodeURIComponent(QUERY)}`,
    }, 'overpass'),
    // A query the server cut short still answers 200, with a remark and whatever it had collected.
    answer => (!answer || !Array.isArray(answer.elements) || answer.remark !== undefined ? null : build(answer, today)),
    acceptableUpdate,
  ),
  'ztl-gates': (signal, today) => applyUpdate<ArrayBuffer, ZtlFeedPackage>(
    'ztl-gates', signal,
    async () => (await fetchResponse(providerUrl('torino5t', ZTL_FEED_PATH), { signal })).arrayBuffer(),
    buffer => parseAccessControl(decodeUtf8(buffer), today),
    acceptableFeed,
  ),
  'transit-stops': (signal, today) => applyUpdate<Record<string, unknown>, StopListPackage>(
    'transit-stops', signal,
    () => fetchStopList(signal),
    answer => buildStopListInSlices(answer, today, signal),
    acceptableStopList,
  ),
};

export function createDataUpdates(now: () => number = Date.now) {
  let snapshot: DataUpdatesSnapshot = { ready: false, automatic: false, storage: 'loading', updating: false, revision: packRevision() };
  let state: Stored = { version: 1, automatic: true, app: '', checkedAt: {}, attemptedAt: {} };
  let storage: DataUpdateStorage | undefined;
  let initialization: Promise<void> | undefined;
  let writes = Promise.resolve(true);
  let running: { promise: Promise<Record<DatasetId, UpdateOutcome>>; manual: boolean; controller: AbortController } | undefined;
  const listeners = new Set<() => void>();
  function update(next: Partial<DataUpdatesSnapshot>) {
    snapshot = { ...snapshot, ...next, revision: packRevision() };
    listeners.forEach(listener => listener());
  }
  function persist(): Promise<boolean> {
    if (!storage) return Promise.resolve(false);
    const target = storage, value = JSON.stringify(state);
    writes = writes.then(async () => {
      try { await target.setItem(DATA_UPDATES_KEY, value); update({ storage: 'local' }); return true; } catch { update({ storage: 'unavailable' }); return false; }
    });
    return writes;
  }
  function retryReady(id: DatasetId): boolean {
    const attempted = state.attemptedAt[id];
    return attempted === undefined || now() - attempted >= RETRY_INTERVAL_MS;
  }
  function staleAt(id: DatasetId, confirmed: number): boolean {
    return now() - confirmed >= UPDATE_INTERVAL_MS && retryReady(id);
  }
  /** Known confirmation instant without touching disk: stored timestamp, or an already-loaded pack's date. */
  function knownConfirmedAt(id: DatasetId): number | undefined {
    const checked = state.checkedAt[id];
    if (checked !== undefined) return checked;
    const loaded = peekPack<{ retrievedAt?: string }>(id);
    if (!loaded) return undefined;
    return typeof loaded.retrievedAt === 'string' ? Date.parse(loaded.retrievedAt) || 0 : 0;
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /** `app` is the installed version: a newer app brings its own seed, which may be the fresher copy. */
    initialize(target: DataUpdateStorage, app: string): Promise<void> {
      if (initialization) return initialization;
      storage = target;
      initialization = (async () => {
        let known = true;
        try {
          const raw = await target.getItem(DATA_UPDATES_KEY);
          if (raw !== null) {
            if (raw.length > 2048) throw new Error('Invalid data update state');
            const value = JSON.parse(raw) as Partial<Stored> | null;
            if (!value || value.version !== 1 || typeof value.automatic !== 'boolean' || typeof value.app !== 'string') throw new Error('Invalid data update state');
            const times = (input: unknown) => Object.fromEntries(DATASETS.flatMap(id => {
              const at = (input as Record<string, unknown> | undefined)?.[id];
              return typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= now() ? [[id, at]] : [];
            })) as Stored['checkedAt'];
            state = { version: 1, automatic: value.automatic, app: value.app, checkedAt: times(value.checkedAt), attemptedAt: times(value.attemptedAt) };
          }
        } catch {
          // Off is what gets written from here on: only the switch turns automatic requests back on.
          known = false;
          state = { ...state, automatic: false, app };
        }
        if (known && state.app !== app) {
          discardStoredPacks(REFRESHABLE_PACKS);
          state = { ...state, app, checkedAt: {}, attemptedAt: {} };
          void persist();
        }
        // An unreadable choice makes no request on its own until the user chooses again.
        update({ ready: true, automatic: known && state.automatic, storage: known ? 'local' : 'unavailable' });
      })();
      return initialization;
    },
    setAutomatic(automatic: boolean): Promise<boolean> {
      if (!snapshot.ready) return Promise.resolve(false);
      state = { ...state, automatic };
      update({ automatic });
      // Off also stops the request already on its way. One the user asked for goes on: a tap is a choice.
      if (!automatic && running && !running.manual) running.controller.abort();
      return persist();
    },
    /** Stops a refresh in progress, asked for or not: the app left the foreground. */
    cancel() { running?.controller.abort(); },
    /** Refreshes what is due, or everything when the user asks. Never runs twice at once. */
    refresh({ manual = false }: { manual?: boolean } = {}): Promise<Record<DatasetId, UpdateOutcome>> {
      if (running) return running.promise;
      const skipped = Object.fromEntries(DATASETS.map(id => [id, 'skipped'])) as Record<DatasetId, UpdateOutcome>;
      if (!snapshot.ready || (!manual && !snapshot.automatic)) return Promise.resolve(skipped);
      const wanted: DatasetId[] = manual ? [...DATASETS] : [];
      const unseeded: DatasetId[] = [];
      if (!manual) {
        for (const id of DATASETS) {
          const known = knownConfirmedAt(id);
          if (known === undefined) { if (retryReady(id)) unseeded.push(id); }
          else if (staleAt(id, known)) wanted.push(id);
        }
      }
      if (!wanted.length && !unseeded.length) return Promise.resolve(skipped);
      // Reading the bundled dates is busy too: a tap on "Aggiorna ora" meanwhile would join a run that fetches nothing.
      update({ updating: true });
      const controller = new AbortController();
      const promise = (async () => {
        const outcome = { ...skipped };
        let seeded = false;
        // First launch after install/upgrade: read each bundled copy's date off-thread once and
        // persist it so subsequent launches within the week read no packs at all.
        for (const id of unseeded) {
          if (controller.signal.aborted) break;
          await preloadPack(id);
          if (controller.signal.aborted) break;
          let seed = 0;
          try { seed = Date.parse(readPack<{ retrievedAt: string }>(id).retrievedAt) || 0; } catch { seed = 0; }
          if (seed > 0 && seed <= now() && state.checkedAt[id] === undefined) {
            state = { ...state, checkedAt: { ...state.checkedAt, [id]: seed } };
            seeded = true;
          }
          if (staleAt(id, seed)) wanted.push(id);
        }
        if (wanted.length && !controller.signal.aborted) {
          const today = romeMoment(new Date(now())).date;
          for (const id of wanted) {
            if (controller.signal.aborted) break;
            try {
              const stored = await sources[id](controller.signal, today);
              outcome[id] = stored ? 'updated' : 'kept';
              // The source answered. Refused today, the same answer would be refused tomorrow: a week either way.
              state = { ...state, checkedAt: { ...state.checkedAt, [id]: now() } };
            } catch { outcome[id] = 'failed'; }
            // A cancelled request is not a failed attempt: the next visit tries again.
            if (controller.signal.aborted) { if (outcome[id] === 'failed') outcome[id] = 'skipped'; break; }
            state = { ...state, attemptedAt: { ...state.attemptedAt, [id]: now() } };
          }
          await persist();
        } else if (seeded && snapshot.storage === 'local') {
          await persist();
        }
        return outcome;
      })().finally(() => { running = undefined; if (snapshot.updating) update({ updating: false }); });
      running = { promise, manual, controller };
      return promise;
    },
  };
}

export const dataUpdates = createDataUpdates();
