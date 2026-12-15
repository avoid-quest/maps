/**
 * GTT stop board expressed in the provider-neutral board model (src/domain/types.ts:
 * TransitBoardRow / TransitBoardSnapshot), so one board type renders GTT and other providers.
 * GTT-specific provenance lives under `gtt` on each row and at board level.
 *
 * State mapping (GTFS-RT → neutral):
 * - fresh prediction (feed and entity timestamps present, plausible, ≤2 min) → 'realtime-with-source-time'
 * - prediction older than 2 min (≤30 min) → 'unknown', time kept only as providerTimeAt with sourceUpdatedAt (explicit age);
 *   beyond 5 min the timetable time leads and the estimate is shown beside it with its age
 * - NO_DATA, no TripUpdate for the trip, metro (no GTT realtime) → 'scheduled'
 * - trip CANCELED → 'cancelled' + tripCancelled; stop SKIPPED → 'cancelled' (this stop only)
 * - realtime unavailable / not joinable / missing timestamps → 'unknown' with the timetable time
 * - an arrival-only prediction makes the row's `event` 'arrival' (scheduled and predicted arrival)
 */
import type { TransitBoardMode, TransitBoardRow, TransitBoardSnapshot } from '../domain/types';

export type GttRealtimeDetail =
  | 'fresh' | 'stale' | 'no-trip-update' | 'no-data' | 'cancelled' | 'skipped'
  | 'not-provided' // GTT publishes no realtime for this mode (metro)
  | 'unavailable' // feed not retrieved or not joinable to the installed schedule
  | 'unverifiable' // TripUpdate without usable timestamps or event values
  | 'expired' // prediction older than 30 minutes
  | 'before-first-update' // the trip's updates start after this stop: the vehicle may have passed
  | 'stop-live'; // opt-in per-stop GTT endpoint: minute precision, retrieval time only, not trip-linked

export interface GttRowDetail {
  routeId: string;
  /** Absent for per-stop rows, which GTT does not link to a trip. */
  tripId?: string;
  serviceDate?: string;
  realtime: GttRealtimeDetail;
  /** Seconds; zero and negative allowed. Present for fresh and stale predictions. */
  delaySeconds?: number;
  /** Delay came from an earlier stop of the same trip (GTFS-RT propagation). */
  propagated?: boolean;
  /** StopTimeEvent.uncertainty (seconds) behind the prediction, when supplied. */
  uncertaintySeconds?: number;
  /** A cancellation/skip report, kept with its time even after it stops being definite. */
  report?: { kind: 'cancelled' | 'skipped'; reportedAt: number };
  /** 'stop': a per-stop GTT row (no trip link, retrieval time only). */
  source?: 'stop';
  /** How the live update was joined: GTT trip_id, or schedule identity after a trip_id re-issue. */
  joinedBy?: 'trip_id' | 'identity';
  /** 'realtime-identity': the installed calendar does not run this schedule today; a live identity match does. */
  calendar?: 'realtime-identity';
  /** Frequency-based service without exact times: a service level, never a fabricated time. */
  frequency?: { headwaySeconds: number; from: number; until: number };
  /** When the schedule source was last modified upstream (ms). */
  scheduleUpdatedAt?: number;
  note?: string;
}
export interface GttBoardRow extends TransitBoardRow { provider: 'gtt'; gtt: GttRowDetail }

export type BoardNoticeCode =
  | 'schedule-outside-coverage' | 'schedule-partial' | 'schedule-unknown' | 'schedule-unconfirmed' | 'schedule-expiring'
  | 'realtime-unmatched' | 'realtime-unavailable' | 'realtime-feed-stale';
export interface BoardNotice { code: BoardNoticeCode; text: string; action?: 'update-schedules' }

export interface ScheduleProvenance {
  packageHash: string;
  feedVersion: string;
  validFrom: string;
  validTo: string;
  packageSource: 'bundled' | 'downloaded';
  sourceUpdatedAt?: number;
  upstreamCheckedAt?: number;
  builtAt?: number;
  coverage: 'covered' | 'partial' | 'unknown' | 'outside';
}
export interface RealtimeSummary {
  state: 'ok' | 'unmatched' | 'unavailable' | 'not-requested';
  feedUpdatedAt?: number;
  retrievedAt?: number;
  tripUpdates: number;
  matchedTrips: number;
  unmatchedTrips: number;
  error?: string;
}
export interface StopBoard extends TransitBoardSnapshot {
  provider: 'gtt';
  rows: GttBoardRow[];
  generatedAt: number;
  schedule: ScheduleProvenance;
  realtime: RealtimeSummary;
  notices: BoardNotice[];
}

export const GTT_ATTRIBUTION = 'Data source: GTT S.p.A. – Gruppo Torinese Trasporti';
export const GTT_URL = 'https://www.gtt.to.it';
export const LIVE_MAX_AGE_MS = 120_000;
export const STALE_MAX_AGE_MS = 30 * 60_000;
/**
 * A vehicle reaching its estimated time is due, not gone: estimates are minute-granular and the
 * vehicle is often still arriving. Rows with an estimate stay listed this long after it.
 */
export const DUE_GRACE_MS = 60_000;
/** An estimate older than this no longer leads: the timetable time does, with the estimate and its age beside it. */
export const HEADLINE_ESTIMATE_MAX_AGE_MS = 5 * 60_000;
export const LABELS = {
  scheduled: 'Programmato · GTT',
  realtime: 'Tempo reale · GTT',
  stale: 'Dati non aggiornati · GTT',
  staleStop: 'Dati non aggiornati · GTT (fermata)',
  metroScheduledOnly: 'Solo orari programmati — tempo reale non disponibile',
  unmatched: 'Tempo reale non associabile agli orari disponibili',
  stopLive: 'Tempo reale · GTT (fermata)',
} as const;

export function modeForRouteType(routeType: number | undefined): TransitBoardMode {
  if (routeType === undefined || routeType < 0) return 'unknown';
  // GTFS basic types, then the extended (HVT) ranges.
  if (routeType === 0 || (routeType >= 900 && routeType < 1000)) return 'tram';
  if (routeType === 1 || (routeType >= 400 && routeType <= 404)) return 'metro';
  if (routeType === 2 || routeType === 12 || (routeType >= 100 && routeType < 200) || (routeType >= 300 && routeType < 400)) return 'rail';
  if (routeType === 3 || routeType === 11 || (routeType >= 700 && routeType < 900)) return 'bus';
  if (routeType >= 200 && routeType < 300) return 'coach';
  if (routeType === 7 || routeType === 1400) return 'funicular';
  if (routeType === 4 || routeType === 1000 || routeType === 1200) return 'ferry';
  if (routeType === 6 || routeType === 1300) return 'aerial-lift';
  return 'other';
}

/**
 * Render-time aging, identical for predictions, cancellations and skipped stops: definite up to
 * 2 minutes after the oldest of feed and entity timestamps; then 'unknown' with the time kept as
 * providerTimeAt (or the report kept) and shown with its age; after 30 minutes no longer current,
 * keeping only a cancellation/skip report with its age.
 */
export function agedRow(row: GttBoardRow, now: number): GttBoardRow {
  if (row.gtt.realtime === 'stop-live' || (row.gtt.source === 'stop' && row.gtt.realtime !== 'expired')) return agedStopRow(row, now);
  const definite = row.gtt.realtime === 'fresh' || row.gtt.realtime === 'cancelled' || row.gtt.realtime === 'skipped';
  if (row.sourceUpdatedAt === undefined || !(definite || row.gtt.realtime === 'stale')) return row;
  const age = now - row.sourceUpdatedAt;
  if (age > STALE_MAX_AGE_MS) {
    const { predictedAt: _p, providerTimeAt: _t, sourceUpdatedAt: _s, ...rest } = row;
    const { delaySeconds: _d, propagated: _r, uncertaintySeconds: _u, ...detail } = row.gtt;
    return { ...rest, ...(row.gtt.report ? { sourceUpdatedAt: row.sourceUpdatedAt } : {}), realtimeState: 'unknown', timeBasis: 'scheduled', tripCancelled: false, gtt: { ...detail, realtime: 'expired' } };
  }
  if (age > LIVE_MAX_AGE_MS && definite) {
    const { predictedAt, ...rest } = row;
    return { ...rest, realtimeState: 'unknown', tripCancelled: false, ...(predictedAt !== undefined ? { providerTimeAt: predictedAt } : {}), gtt: { ...row.gtt, realtime: 'stale' } };
  }
  return row;
}

/** Per-stop rows have no source time: they age by retrieval time with the same thresholds. */
function agedStopRow(row: GttBoardRow, now: number): GttBoardRow {
  const age = now - row.retrievedAt;
  if (age <= LIVE_MAX_AGE_MS) return row;
  const time = row.predictedAt ?? row.providerTimeAt;
  const { predictedAt: _p, providerTimeAt: _t, ...rest } = row;
  if (age > STALE_MAX_AGE_MS) return { ...rest, realtimeState: 'unknown', gtt: { ...row.gtt, realtime: 'expired', source: 'stop' } };
  return { ...rest, realtimeState: 'unknown', ...(time !== undefined ? { providerTimeAt: time } : {}), gtt: { ...row.gtt, realtime: 'stale', source: 'stop' } };
}

/**
 * An aged estimate too old to lead the row. Trip updates age by their source time,
 * per-stop passages by their retrieval. Pass an aged row: only those keep providerTimeAt.
 */
export function oldEstimate(row: GttBoardRow, now: number): boolean {
  if (row.providerTimeAt === undefined) return false;
  const updatedAt = row.gtt.source === 'stop' ? row.retrievedAt : row.sourceUpdatedAt;
  return updatedAt === undefined || now - updatedAt > HEADLINE_ESTIMATE_MAX_AGE_MS;
}

/** The time a row leads with: a current or recent estimate, otherwise the timetable. A timetable
 * time that has already passed would read as "gone", so a late vehicle's old estimate still leads
 * while it is ahead. Pass an aged row. */
export function headlineAt(row: GttBoardRow, now: number): number | undefined {
  const estimate = row.predictedAt ?? row.providerTimeAt;
  if (!oldEstimate(row, now)) return estimate ?? row.scheduledAt;
  if (row.scheduledAt !== undefined && row.scheduledAt < now && estimate !== undefined && estimate >= now) return estimate;
  return row.scheduledAt;
}

/**
 * The last moment a row still belongs among the coming departures. An estimate keeps its vehicle
 * for DUE_GRACE_MS; a bare timetable time leaves as it passes. An old estimate is weak evidence
 * either way, so its row stays until both times have passed. Pass an aged row.
 */
export function shownUntil(row: GttBoardRow, now: number): number | undefined {
  const estimate = row.predictedAt ?? row.providerTimeAt;
  if (estimate === undefined) return row.scheduledAt;
  const due = estimate + DUE_GRACE_MS;
  return oldEstimate(row, now) && row.scheduledAt !== undefined ? Math.max(due, row.scheduledAt) : due;
}

/** Provenance label beside a row. */
export function provenanceLabel(row: GttBoardRow): string {
  // Identify the provider without calling an old estimate live or turning
  // a per-stop estimate with no timetable into a scheduled departure.
  if (row.gtt.realtime === 'stale') return row.gtt.source === 'stop' ? LABELS.staleStop : LABELS.stale;
  if (row.gtt.realtime === 'expired') return row.scheduledAt !== undefined || row.gtt.frequency ? LABELS.scheduled :
    row.gtt.source === 'stop' ? LABELS.staleStop : LABELS.stale;
  if (row.gtt.source === 'stop' || row.gtt.realtime === 'stop-live') return LABELS.stopLive;
  return row.gtt.realtime === 'fresh' || row.realtimeState === 'cancelled' ? LABELS.realtime : LABELS.scheduled;
}

/** Whether a countdown is honest: no uncertainty, or uncertainty under two minutes. */
export function preciseEnoughForCountdown(row: GttBoardRow): boolean {
  return row.gtt.uncertaintySeconds === undefined || row.gtt.uncertaintySeconds < 120;
}
