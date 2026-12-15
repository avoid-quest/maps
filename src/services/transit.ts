import { Root } from 'protobufjs/light';
import schema from '../data/gtfs-realtime-schema.json';
import type { Coordinate, Stop, TransitAlert, TransitAlertSnapshot } from '../domain/types';
import { transitAlertWarnings } from '../domain/transit-alert-freshness';
import { BOARD_LIMIT, composeBoard } from '../transit-data/board';
import { GTT_STOP_ENDPOINT } from '../transit-data/config';
import { joinFeed, remapRefreshReason, type FeedJoin } from '../transit-data/identity-join';
import { REMAP_POLICY } from '../transit-data/remap';
import { parseStopLive, stopLiveRows, type StopLiveSnapshot } from '../transit-data/stop-live';
import type { StopBoard } from '../transit-data/board-model';
import { epochMs, indexFeed, type RealtimeSnapshot, type RTAlert, type RTFeed } from '../transit-data/realtime';
import type { RouteInfo, TimetableReader } from '../transit-data/reader';
import { remapService, timetableService } from '../transit-data/runtime';
import { adoptCatalog, catalogStop, catalogStopRoutes, catalogStops, catalogVersion } from '../transit-data/stop-catalog';
import { distanceMeters } from './geo';
import { providerUrl } from './endpoints';
import { checkAbort, fetchResponse, requestQueue, ServiceError } from './network';
import { webAddress } from './place-contacts';
import { decodeUtf8 } from './utf8';
import { diagnostics } from './diagnostics';
import { samePlatform } from './transit-stop-matching';
export type { RTFeed } from '../transit-data/realtime';

const Feed = Root.fromJSON(schema).lookupType('transit_realtime.FeedMessage');
const queue = requestQueue(1500);
/** Arrival boards poll the shared citywide feed at this cadence, only while a board is visible. */
export const ARRIVALS_REFRESH_MS = 30_000;
const SOURCE = 'GTT S.p.A. – Gruppo Torinese Trasporti';

/**
 * Keep the synchronous stop catalog on the active package: at first use (an installed download
 * survives restarts) and after every package switch. Consumers re-render via subscribeCatalog.
 */
let catalogFollowing = false;
function followActiveCatalog() {
  if (catalogFollowing) return;
  catalogFollowing = true;
  const sync = () => { void timetableService.current().then(dataset => adoptCatalog(dataset.reader)).catch(() => undefined); };
  timetableService.subscribe(() => {
    const meta = timetableService.status().meta;
    if (meta && meta.packageHash !== catalogVersion().packageHash) sync();
  });
}
/** The catalog of the active package, adopting it first when it is not current yet. */
async function currentCatalog() {
  followActiveCatalog();
  const dataset = await timetableService.current().catch(() => undefined);
  if (dataset) await adoptCatalog(dataset.reader).catch(() => undefined);
  return dataset?.reader;
}

export function getNearbyStops(center: Coordinate, options: { limit?: number; radiusMeters?: number } = {}): Stop[] {
  // The compact index is enough for nearby stops. The timetable can wait for an actual board.
  const radius = options.radiusMeters ?? 1800;
  const nearby: (Stop & { distanceMeters: number })[] = [];
  for (const stop of catalogStops()) {
    if (!stop.lines.length || Math.abs(stop.coordinate.latitude - center.latitude) * 111_000 > radius) continue;
    const distance = distanceMeters(center, stop.coordinate);
    if (distance <= radius) nearby.push({ ...stop, distanceMeters: distance });
  }
  return nearby.sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, options.limit ?? 18);
}
export function getStop(stopId: string): Stop | undefined { return catalogStop(stopId); }

interface FeedSnapshot { readonly feed: RTFeed; readonly fetchedAt: number }
const cache = new Map<string, FeedSnapshot>();
/** One citywide retrieval per interval, shared by every consumer; the selected stop is never sent. */
async function fetchFeed(file: string, maxAge: number, signal?: AbortSignal): Promise<FeedSnapshot> {
  checkAbort(signal); const stored = cache.get(file); const now = Date.now();
  if (stored && now >= stored.fetchedAt && now - stored.fetchedAt < maxAge) return stored;
  return queue(async () => {
    const current = cache.get(file); const now = Date.now();
    if (current && now >= current.fetchedAt && now - current.fetchedAt < maxAge) return current;
    const provider = file === 'trip_update.aspx' ? 'gtt-arrivals' : file === 'alerts.aspx' ? 'gtt-alerts' : 'other';
    const response = await fetchResponse(providerUrl('gtt', `/das_gtfsrt/${file}`), { signal }, provider);
    try {
      const decoded = Feed.decode(new Uint8Array(await response.arrayBuffer()));
      checkAbort(signal);
      const feed = Feed.toObject(decoded, { longs: Number, enums: String }) as RTFeed;
      if (!feed.header?.gtfsRealtimeVersion) throw new Error('missing feed header');
      if (feed.header.incrementality === 'DIFFERENTIAL') throw new Error('unsupported differential feed');
      // Protobuf omits an empty repeated field; an empty FULL_DATASET is a valid no-predictions snapshot.
      feed.entity ??= [];
      const snapshot = Object.freeze({ feed, fetchedAt: Date.now() });
      cache.set(file, snapshot); return snapshot;
    } catch {
      checkAbort(signal);
      diagnostics.record({ type: 'service', state: 'invalid', provider });
      throw new ServiceError('GTT ha restituito un feed non valido. Nessuna previsione inventata.', 'invalid');
    }
  }, signal);
}

/**
 * Join diagnostics are bounded: a state is recorded when it first appears and then at most every
 * 30 minutes, so a board polling every 30 s cannot flood the 120-event buffer.
 */
const JOIN_DIAGNOSTIC_INTERVAL_MS = 30 * 60_000;
const lastJoinRecord = new Map<string, number>();
export function recordJoin(state: 'realtime-unmatched' | 'realtime-partial' | 'realtime-identity' | undefined, count: number, now = Date.now()) {
  if (!state) return;
  const last = lastJoinRecord.get(state);
  if (last !== undefined && now - last < JOIN_DIAGNOSTIC_INTERVAL_MS && now >= last) return;
  lastJoinRecord.set(state, now);
  diagnostics.record({ type: 'timetable', state, count });
}

interface Joined { snapshot: RealtimeSnapshot; joins: Map<string, Promise<FeedJoin>> }
const joined = new WeakMap<FeedSnapshot, Joined>();
/**
 * Index the feed once and join it once per installed package and remap version: by trip_id,
 * then by schedule identity for trip IDs GTT has re-issued. Live trip IDs unknown to both start
 * one conditional, at-most-daily remap read of GTT's own export.
 */
async function realtimeFor(feed: FeedSnapshot, reader: TimetableReader): Promise<{ snapshot: RealtimeSnapshot; join: FeedJoin }> {
  let entry = joined.get(feed);
  if (!entry) joined.set(feed, entry = { snapshot: indexFeed(feed.feed, feed.fetchedAt), joins: new Map() });
  const { snapshot } = entry;
  const remapMeta = await remapService.store.meta().catch(() => undefined);
  const remapVersion = remapMeta?.fetchedAt ?? 0;
  const key = `${reader.meta.packageHash}|${remapVersion}`;
  let join = entry.joins.get(key);
  if (!join) {
    join = joinFeed(snapshot, reader, remapService.store).then(result => {
      const unmatched = snapshot.tripUpdates - result.matchedTrips;
      // Unmatched counts are diagnostics, not board content.
      recordJoin(snapshot.tripUpdates && !result.matchedTrips ? 'realtime-unmatched' : unmatched ? 'realtime-partial' : undefined, unmatched);
      recordJoin(result.identityMatched ? 'realtime-identity' : undefined, result.identityMatched);
      return result;
    });
    join.catch(() => entry!.joins.delete(key));
    entry.joins.set(key, join);
  }
  const result = await join;
  // The optional remap failed: exact joins stand; discard the damaged store so it is rebuilt.
  if (result.remapFailed) void remapService.recover();
  const reason = remapRefreshReason(result, remapMeta?.fetchedAt, Date.now(), REMAP_POLICY.minIntervalMs);
  if (reason) refreshRemap(reason);
  return { snapshot, join: result };
}

/** "Aggiorna orari": manifest check plus a direct (rate-limited) check of GTT's export. */
export function updateSchedulesNow(): void {
  void timetableService.check('manual');
  refreshRemap('manual');
}

function refreshRemap(reason: 'unknown-trips' | 'manual' | 'stale') {
  void remapService.refresh(reason).then(report => {
    const state = report.outcome === 'updated' ? 'remap-updated' : report.outcome === 'not-modified' || report.outcome === 'package-current' ? 'remap-current' : report.outcome === 'failed' ? 'remap-failed' : undefined;
    if (state) diagnostics.record({ type: 'timetable', state });
  });
}

interface StopLiveEntry { snapshot: StopLiveSnapshot; at: number }
const stopLiveCache = new Map<string, StopLiveEntry>();
let lastStopLiveRequest = -Infinity;
const STOP_LIVE_CACHE_MS = 25_000; const STOP_LIVE_SPACING_MS = 30_000;
/**
 * Opt-in only, for the visible board: GTT's per-stop endpoint with the stop's public code (GTT
 * learns which stop is viewed). No location, no cookies, at most one request per 30 s.
 */
async function stopLiveFor(stopId: string, reader: TimetableReader, signal?: AbortSignal): Promise<StopLiveSnapshot | undefined> {
  if (!timetableService.status().refresh.stopLive) return undefined;
  const stop = await reader.stop(stopId);
  if (!stop?.code || !/^\d+$/.test(stop.code)) return undefined;
  // Only urban stops are ever cached, so a fresh cache entry answers before any network-wide query.
  const now = Date.now();
  const cached = stopLiveCache.get(stop.code);
  if (cached && now - cached.at < STOP_LIVE_CACHE_MS && now >= cached.at) return cached.snapshot;
  if (now - lastStopLiveRequest < STOP_LIVE_SPACING_MS && now >= lastStopLiveRequest) return cached?.snapshot;
  // Urban (bus/tram) routes only: the endpoint is queried with bacino=U; metro stays scheduled.
  const [stopRoutes, routes] = await Promise.all([reader.stopRoutes(), reader.routes()]);
  if (!(stopRoutes.get(stopId) ?? []).some(routeId => { const route = routes.get(routeId); return route?.agencyId === 'U' && (route.routeType === 0 || route.routeType === 3); })) return undefined;
  // Reading route membership can suspend for SQLite. Recheck both consent and rate limits
  // before disclosing a stop, then cancel even a pending response if consent is withdrawn.
  checkAbort(signal);
  if (!timetableService.status().refresh.stopLive) return undefined;
  const started = Date.now();
  if (started >= lastStopLiveRequest && started - lastStopLiveRequest < STOP_LIVE_SPACING_MS) return cached?.snapshot;
  lastStopLiveRequest = started;
  const request = new AbortController();
  const abort = () => request.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const unsubscribe = timetableService.subscribe(() => {
    if (!timetableService.status().refresh.stopLive) abort();
  });
  const url = `${GTT_STOP_ENDPOINT}?option=com_gtt&task=palina.getTransitiOld&palina=${encodeURIComponent(stop.code)}&bacino=U&realtime=true&get_param=value`;
  try {
    const response = await fetchResponse(url, { signal: request.signal, credentials: 'omit' }, 'gtt-stop');
    // Decoded explicitly: React Native's text() can misread UTF-8 (accented directions) as Latin-1.
    const snapshot = parseStopLive(JSON.parse(decodeUtf8(await response.arrayBuffer())), stop.code, Date.now());
    checkAbort(request.signal);
    stopLiveCache.set(stop.code, { snapshot, at: snapshot.retrievedAt });
    if (stopLiveCache.size > 8) stopLiveCache.delete(stopLiveCache.keys().next().value!);
    return snapshot;
  } catch (error) {
    checkAbort(signal);
    if (request.signal.aborted) return undefined;
    diagnostics.record({ type: 'service', state: error instanceof ServiceError ? error.kind : 'invalid', provider: 'gtt-stop' });
    return cached?.snapshot;
  } finally {
    unsubscribe();
    signal?.removeEventListener('abort', abort);
  }
}

interface StopBoardOptions {
  signal?: AbortSignal;
  line?: string;
  /** Only the explicitly opened stop sheet may request per-stop estimates, after opt-in. */
  includeStopLive?: boolean;
}

async function withStopLive(board: StopBoard, reader: TimetableReader, options: StopBoardOptions): Promise<StopBoard> {
  if (!options.includeStopLive) return board;
  const snapshot = await stopLiveFor(board.stop.id, reader, options.signal);
  if (!snapshot) return board;
  const [routes, agencies] = await Promise.all([reader.routes(), reader.agencies()]);
  if (!timetableService.status().refresh.stopLive) return board;
  const now = Date.now();
  const extra = stopLiveRows(snapshot, board, { now, routes, operator: agencyId => agencies.get(agencyId) }).filter(row => !options.line || options.line === row.line);
  if (!extra.length) return board;
  const time = (row: StopBoard['rows'][number]) => row.predictedAt ?? row.providerTimeAt ?? row.scheduledAt ?? row.gtt.frequency?.from ?? now;
  // One bounded board: per-stop passages compete for the same row budget, by time.
  return { ...board, rows: [...board.rows, ...extra].sort((a, b) => time(a) - time(b)).slice(0, BOARD_LIMIT) };
}

async function boardReader(selected: Stop | string, mode: 'scheduled' | 'live') {
  let dataset;
  try {
    dataset = await (mode === 'scheduled' ? timetableService.forScheduledBoard() : timetableService.current());
  } catch { throw new ServiceError('Orari GTT non disponibili sul dispositivo.', 'unavailable'); }
  followActiveCatalog();
  if (dataset.meta.packageHash === timetableService.status().meta?.packageHash) void adoptCatalog(dataset.reader).catch(() => undefined);
  const stopId = typeof selected === 'string' ? selected : selected.id;
  const platform = stopId && await dataset.reader.stop(stopId);
  if (!platform) throw new ServiceError('Fermata non presente nel pacchetto orari installato.', 'invalid');
  // The reader can change before its stop catalogue reaches React. Verify the stop
  // the user opened before fetching even the citywide feed or the opt-in stop code.
  if (typeof selected !== 'string' && !samePlatform(selected, {
    id: platform.stopId, code: platform.code, coordinate: { latitude: platform.lat, longitude: platform.lon },
  })) throw new ServiceError('Fermata cambiata nei nuovi orari. Cercala in Trasporti.', 'invalid');
  return { reader: dataset.reader, stopId };
}

/** Realtime failed: the error carries the scheduled board so the UI keeps rows while the refresh backs off. */
export class RealtimeUnavailableError extends ServiceError {
  constructor(message: string, readonly board: StopBoard, kind: ServiceError['kind']) { super(message, kind); this.name = 'RealtimeUnavailableError'; }
}

/** Local scheduled rows only: no network, rendered immediately. */
export async function getScheduledBoard(selected: Stop | string, options: { signal?: AbortSignal; now?: number; line?: string } = {}): Promise<StopBoard> {
  const { reader, stopId } = await boardReader(selected, 'scheduled');
  checkAbort(options.signal);
  return composeBoard(reader, stopId, options.now ?? Date.now(), { line: options.line, refresh: timetableService.status().refresh, updatesConfigured: timetableService.status().updateSupported });
}

/** Scheduled rows refined by the shared citywide TripUpdates feed. */
export async function getStopBoard(selected: Stop | string, options: StopBoardOptions = {}): Promise<StopBoard> {
  const { reader, stopId } = await boardReader(selected, 'live');
  let feed: FeedSnapshot;
  try { feed = await fetchFeed('trip_update.aspx', ARRIVALS_REFRESH_MS - 5_000, options.signal); } catch (error) {
    checkAbort(options.signal);
    const message = error instanceof Error ? error.message : 'Tempo reale non disponibile.';
    // The opt-in per-stop source still works when the citywide feed host is down.
    const board = await withStopLive(await composeBoard(reader, stopId, Date.now(), { line: options.line, refresh: timetableService.status().refresh, updatesConfigured: timetableService.status().updateSupported, realtime: { error: message } }), reader, options);
    throw new RealtimeUnavailableError(message, board, error instanceof ServiceError ? error.kind : 'network');
  }
  checkAbort(options.signal);
  const realtime = await realtimeFor(feed, reader);
  checkAbort(options.signal);
  const board = await withStopLive(await composeBoard(reader, stopId, Date.now(), { line: options.line, refresh: timetableService.status().refresh, updatesConfigured: timetableService.status().updateSupported, realtime, nextRefreshAt: feed.fetchedAt + ARRIVALS_REFRESH_MS }), reader, options);
  // A nonempty feed with zero joins means the installed package is older than GTT's trip IDs.
  if (board.realtime.state === 'unmatched') void timetableService.check('mismatch');
  return board;
}

function text(value?: { translation?: { text?: string; language?: string }[] }): string { return value?.translation?.find(t => t.language === 'it')?.text ?? value?.translation?.[0]?.text ?? ''; }

/** Separate selectors are alternatives. A selector with both stop and route must
 * not link that route at a different stop. Only the timetable names a public line. */
function alertTarget(alert: RTAlert, stopId: string, serving: Set<string>, routes?: Map<string, RouteInfo>): TransitAlert['target'] {
  const lines = new Set<string>();
  const selectors = alert.informedEntity ?? [];
  let atStop = false;
  let onRoute = false;
  let general = !selectors.length;
  for (const selector of selectors) {
    if (selector.stopId && selector.stopId !== stopId) continue;
    if (selector.stopId) atStop = true;
    if (!selector.stopId && !selector.routeId) general = true;
    if (!selector.routeId || !serving.has(selector.routeId)) continue;
    onRoute = true;
    const line = routes?.get(selector.routeId)?.shortName;
    if (line) lines.add(line);
  }
  if (!atStop && !onRoute && !general) return;
  return { scope: atStop ? 'stop' : onRoute ? 'route' : 'general', lines: [...lines] };
}

export async function getTransitAlerts(selected?: Stop | string, options: { signal?: AbortSignal } = {}): Promise<TransitAlertSnapshot> {
  // Stop and route membership come from the active package, never a catalog still being swapped.
  const reader = await currentCatalog();
  checkAbort(options.signal);
  const stopId = typeof selected === 'string' ? selected : selected?.id;
  const stop = stopId === undefined ? undefined : getStop(stopId);
  if (stopId !== undefined && (!stop || (typeof selected === 'object' && !samePlatform(selected, stop)))) {
    throw new ServiceError('Fermata non presente nel pacchetto installato.', 'invalid');
  }
  const routeIds = new Set(stopId ? catalogStopRoutes(stopId) : []);
  const [snapshot, routes] = await Promise.all([
    fetchFeed('alerts.aspx', 5 * 60_000, options.signal),
    stopId && reader?.meta.packageHash === catalogVersion().packageHash ? reader.routes().catch(() => undefined) : undefined,
  ]);
  const { feed, fetchedAt } = snapshot;
  const now = Date.now();
  checkAbort(options.signal);
  const sourceUpdatedAt = epochMs(feed.header?.timestamp);
  const warnings = transitAlertWarnings(sourceUpdatedAt, now);
  const alerts = (feed.entity ?? []).flatMap(entity => {
    const alert = entity.alert; if (!alert || entity.isDeleted) return [];
    if (alert.activePeriod?.length && !alert.activePeriod.some(p => (!epochMs(p.start) || epochMs(p.start)! <= now) && (!epochMs(p.end) || epochMs(p.end)! >= now))) return [];
    const target = stopId ? alertTarget(alert, stopId, routeIds, routes) : undefined;
    if (stopId && !target) return [];
    return [{ id: entity.id ?? text(alert.headerText), title: text(alert.headerText), description: text(alert.descriptionText),
      url: webAddress(text(alert.url)), source: SOURCE, target }];
  });
  // The board groups the complete set for the selected line before paginating.
  return { alerts, fetchedAt, sourceUpdatedAt, source: SOURCE, warnings };
}
