import type { TransitRealtimeState, TransitTimeBasis } from '../domain/types';
import { GTT_ATTRIBUTION, GTT_URL, headlineAt, LABELS, LIVE_MAX_AGE_MS, modeForRouteType, shownUntil, type BoardNotice, type GttBoardRow, type GttRealtimeDetail, type RealtimeSummary, type StopBoard } from './board-model';
import { joinFeed, type FeedJoin } from './identity-join';
import { frequencyInstances, predictEvent, updateForEvent, type Prediction, type RealtimeSnapshot } from './realtime';
import type { TimetableReader } from './reader';
import { confirmedAt, scheduleNotices, type RefreshState } from './refresh-policy';
import { DEFAULT_WINDOW, eventsForTrips, scheduledEvents, scheduledSeconds, type BoardWindow, type ScheduledEvent } from './scheduled-board';
import { stopCoverageNotice } from './stop-coverage';

export const BOARD_LIMIT = 40;
export const NEXT_SERVICE_HORIZON_MS = 18 * 3_600_000;
export const SOURCES_URL = 'https://www.gtt.to.it/gtt_gtfs_license.html';

export interface RealtimeInput {
  snapshot?: RealtimeSnapshot;
  /** Feed-wide join (trip_id, then schedule identity); computed by trip_id only when absent. */
  join?: FeedJoin;
  error?: string;
}

const parseTime = (value?: string | null) => { const time = value ? Date.parse(value) : NaN; return Number.isFinite(time) ? time : undefined; };

const NEUTRAL: Record<GttRealtimeDetail, { state: TransitRealtimeState; basis: TransitTimeBasis }> = {
  fresh: { state: 'realtime-with-source-time', basis: 'predicted' },
  stale: { state: 'unknown', basis: 'predicted' },
  'no-trip-update': { state: 'scheduled', basis: 'scheduled' },
  'no-data': { state: 'scheduled', basis: 'scheduled' },
  'not-provided': { state: 'scheduled', basis: 'scheduled' },
  cancelled: { state: 'cancelled', basis: 'scheduled' },
  skipped: { state: 'cancelled', basis: 'scheduled' },
  unavailable: { state: 'unknown', basis: 'scheduled' },
  unverifiable: { state: 'unknown', basis: 'scheduled' },
  expired: { state: 'unknown', basis: 'scheduled' },
  'before-first-update': { state: 'unknown', basis: 'scheduled' },
  'stop-live': { state: 'declared-realtime-no-source-time', basis: 'predicted' },
};

function toRow(event: ScheduledEvent, prediction: Prediction, context: {
  stop: { id: string; name: string }; line: string; mode: GttBoardRow['mode']; operator?: string; feedVersion: string;
  retrievedAt: number; scheduleUpdatedAt?: number; joinedBy?: 'trip_id' | 'identity';
}): GttBoardRow {
  const detail = prediction.state;
  const predicted = (detail === 'fresh' || detail === 'stale') && prediction.predictedAt !== undefined;
  // An arrival-only prediction is presented as an arrival, with the scheduled arrival beside it.
  const event_ = predicted && prediction.predictedEvent === 'arrival' ? 'arrival' : 'departure';
  const scheduledAt = event.scheduledAt === undefined ? undefined
    : event_ === 'arrival' ? event.origin + scheduledSeconds(event, event.position, 'arrival') * 1000 : event.scheduledAt;
  // 'realtime-with-source-time' is claimed only with the provider's own timestamp beside it.
  const neutral = detail === 'fresh' && prediction.updatedAt === undefined ? NEUTRAL.unverifiable : NEUTRAL[detail];
  const note = detail === 'not-provided' ? LABELS.metroScheduledOnly
    : detail === 'before-first-update' ? 'Il mezzo potrebbe essere già transitato: previsioni disponibili solo per le fermate successive.'
    : event.extended ? 'Corsa fuori dal calendario installato. Orari del pacchetto abbinati ai dati GTT per linea, direzione, percorso e partenza.' : undefined;
  return {
    // Headway rows and realtime-named instances of the same frequency must not share a key.
    id: `gtt:${event.trip.tripId}:${event.serviceDate}:${event.position}:${event.start}${event.frequency ? ':headway' : event.inexact ? ':instance' : ''}`,
    provider: 'gtt',
    upstream: { ...(context.operator ? { operator: context.operator } : {}), attribution: GTT_ATTRIBUTION, dataset: `gtt_gtfs.zip ${context.feedVersion}` },
    event: event_, mode: context.mode, line: context.line,
    ...(event.trip.headsign ? { headsign: event.trip.headsign } : {}),
    stop: context.stop,
    ...(scheduledAt !== undefined ? { scheduledAt } : {}),
    ...(detail === 'fresh' ? { predictedAt: prediction.predictedAt } : detail === 'stale' ? { providerTimeAt: prediction.predictedAt } : {}),
    // A stale report without a usable prediction (e.g. an aged cancellation) shows only the scheduled time.
    timeBasis: predicted && prediction.propagated ? 'propagated' : !predicted && neutral.basis === 'predicted' ? 'scheduled' : neutral.basis,
    realtimeState: neutral.state,
    tripCancelled: detail === 'cancelled',
    tripRef: `gtt:${event.trip.tripId}:${event.serviceDate}`,
    retrievedAt: context.retrievedAt,
    // Only the provider's own feed/entity timestamps; never the retrieval time.
    ...((predicted || prediction.report) && prediction.updatedAt !== undefined ? { sourceUpdatedAt: prediction.updatedAt } : {}),
    gtt: {
      routeId: event.trip.routeId, tripId: event.trip.tripId, serviceDate: event.serviceDate, realtime: detail,
      ...(predicted ? {
        ...(prediction.delaySeconds !== undefined ? { delaySeconds: prediction.delaySeconds } : {}),
        ...(prediction.propagated ? { propagated: true } : {}),
        ...(prediction.uncertaintySeconds !== undefined ? { uncertaintySeconds: prediction.uncertaintySeconds } : {}),
      } : {}),
      ...(prediction.report && prediction.updatedAt !== undefined ? { report: { kind: prediction.report, reportedAt: prediction.updatedAt } } : {}),
      ...(event.frequency ? { frequency: { headwaySeconds: event.frequency.headwaySeconds, from: event.frequency.from, until: event.frequency.until } } : {}),
      ...(context.scheduleUpdatedAt !== undefined ? { scheduleUpdatedAt: context.scheduleUpdatedAt } : {}),
      ...(note ? { note } : {}),
      ...(context.joinedBy ? { joinedBy: context.joinedBy } : {}),
      ...(event.extended ? { calendar: 'realtime-identity' as const } : {}),
    },
  };
}

/**
 * Scheduled-first board: every row comes from the installed timetable; realtime only refines
 * rows joined by exact trip_id and service date. Unmatched feed counts stay out of the rows.
 */
export async function composeBoard(reader: TimetableReader, stopId: string, now: number, options: {
  refresh: RefreshState; updatesConfigured?: boolean; realtime?: RealtimeInput; window?: BoardWindow; limit?: number; nextRefreshAt?: number; line?: string;
}): Promise<StopBoard> {
  const { meta } = reader;
  const manifest = meta.manifest;
  const [scheduled, routes, agencies, stopInfo] = await Promise.all([
    scheduledEvents(reader, stopId, now, options.window ?? DEFAULT_WINDOW, { early: true }), reader.routes(), reader.agencies(), reader.stop(stopId),
  ]);
  const realtime = options.realtime;
  const snapshot = realtime?.snapshot;
  const tripUpdates = snapshot?.tripUpdates ?? 0;
  const join = snapshot ? realtime?.join ?? await joinFeed(snapshot, reader) : undefined;
  const matchedTrips = join?.matchedTrips ?? 0;
  const summary: RealtimeSummary = !realtime ? { state: 'not-requested', tripUpdates: 0, matchedTrips: 0, unmatchedTrips: 0 }
    : !snapshot ? { state: 'unavailable', tripUpdates: 0, matchedTrips: 0, unmatchedTrips: 0, ...(realtime.error ? { error: realtime.error } : {}) }
    : { state: tripUpdates > 0 && matchedTrips === 0 ? 'unmatched' : 'ok', feedUpdatedAt: snapshot.feedUpdatedAt, retrievedAt: snapshot.retrievedAt, tripUpdates, matchedTrips, unmatchedTrips: tripUpdates - matchedTrips };
  const joinable = summary.state === 'ok';
  const scheduleUpdatedAt = parseTime(manifest.source_last_modified);
  const confirmed = Math.max(parseTime(manifest.upstream_checked_at) ?? 0, confirmedAt(options.refresh) ?? 0);
  const retrievedAt = snapshot?.retrievedAt ?? now;
  const stop = { id: stopId, name: stopInfo?.name ?? stopId };

  const rows: (GttBoardRow & { sortAt: number })[] = [];
  // Live trips re-issued under new IDs whose local schedule is outside the installed calendar.
  const extended = joinable && join?.extensions.length ? await eventsForTrips(reader, stopId, join.extensions, now, options.window ?? DEFAULT_WINDOW) : [];
  for (const scheduledEvent of [...scheduled.events, ...extended]) {
    const route = routes.get(scheduledEvent.trip.routeId);
    const line = route?.shortName || scheduledEvent.trip.routeId;
    if (options.line && line !== options.line) continue;
    const mode = modeForRouteType(route?.routeType);
    // Inexact frequency service: the headway row stays; realtime may name concrete instances.
    const instances = scheduledEvent.frequency && joinable && snapshot ? frequencyInstances(snapshot, scheduledEvent) : [];
    for (const event of [scheduledEvent, ...instances]) {
      const joined = joinable && join && !event.frequency ? updateForEvent(join, event) : undefined;
      const update = joined?.update;
      let prediction: Prediction = joinable && snapshot ? (event.frequency ? { state: 'no-trip-update' } : predictEvent(event, update, snapshot.feedUpdatedAt, now))
        : { state: summary.state === 'not-requested' ? 'no-trip-update' : 'unavailable' };
      // GTT publishes no metro TripUpdates; a matched update would still be used if one appears.
      if (mode === 'metro' && !update) prediction = { state: 'not-provided' };
      // A realtime-named instance is shown only with something the realtime actually said.
      if (event.inexact && prediction.predictedAt === undefined && !prediction.report) continue;
      // An extension exists only through its live update; without usable realtime it is not shown.
      if (event.extended && prediction.predictedAt === undefined && !prediction.report) continue;
      // Scheduled after the horizon: only an early prediction brings it onto the board.
      if (event.beyondHorizon && !((prediction.predictedAt ?? Infinity) <= now + (options.window ?? DEFAULT_WINDOW).horizonMs)) continue;
      const row = toRow(event, prediction, {
        stop, line, mode, operator: route ? agencies.get(route.agencyId) : undefined,
        feedVersion: meta.feedVersion, retrievedAt, scheduleUpdatedAt, joinedBy: joined?.via,
      });
      const template = event.origin + (event.start + event.vector.departures[event.position]!) * 1000;
      // Order by the time the row leads with: an old estimate gives way to the timetable.
      const sortAt = headlineAt(row, now) ?? row.providerTimeAt ?? (event.frequency ? Math.max(now, event.frequency.from) : template);
      // A timetable departure leaves the board as its time passes. An estimate keeps its
      // vehicle for a short grace: it is due, often still arriving, not gone.
      if ((shownUntil(row, now) ?? sortAt) < now) continue;
      rows.push({ ...row, sortAt });
    }
  }
  // Keep the next two departures of a sparse line visible as the first one enters
  // the three-hour window. An unfiltered board only needs the overnight fallback.
  if (!options.window && scheduled.coverage === 'covered') {
    let needed = Math.min(options.line ? 2 : 1, options.limit ?? BOARD_LIMIT);
    for (const row of rows) {
      if (row.realtimeState === 'cancelled' || row.gtt.report || row.gtt.realtime === 'before-first-update') continue;
      // A vehicle due now is about to leave; it does not stand in for the next departure.
      if (row.sortAt < now) continue;
      if (--needed <= 0) break;
    }
    if (needed > 0) return composeBoard(reader, stopId, now, {
      ...options, window: { ...DEFAULT_WINDOW, horizonMs: NEXT_SERVICE_HORIZON_MS },
      realtime: realtime && join ? { ...realtime, join } : realtime,
    });
  }
  // The package and SQLite can enumerate same-line departures in a different order.
  // Resolve ties before clipping so refreshing cannot swap a row at the cutoff.
  rows.sort((a, b) => a.sortAt - b.sortAt
    || (a.line ?? '').localeCompare(b.line ?? '')
    || (a.headsign ?? '').localeCompare(b.headsign ?? '')
    || a.id.localeCompare(b.id));

  const notices: BoardNotice[] = scheduleNotices(meta, options.refresh, now, { updatesConfigured: options.updatesConfigured });
  const warning = scheduled.coverage === 'covered' ? await stopCoverageNotice(reader, stopId, options.line, now) : undefined;
  if (warning) notices.unshift(warning.notice);
  if (summary.state === 'unmatched') notices.push({ code: 'realtime-unmatched', text: LABELS.unmatched, action: 'update-schedules' });
  else if (summary.state === 'unavailable') notices.push({ code: 'realtime-unavailable', text: `Tempo reale GTT non disponibile: mostrati gli orari programmati.${realtime?.error ? ` ${realtime.error}` : ''}` });
  else if (summary.state === 'ok' && (summary.feedUpdatedAt === undefined || now - summary.feedUpdatedAt > LIVE_MAX_AGE_MS)) notices.push({ code: 'realtime-feed-stale', text: 'Il feed tempo reale GTT non è aggiornato: le previsioni sono mostrate con la loro età.' });

  return {
    provider: 'gtt', event: 'departure',
    stop: { ...stop, ...(stopInfo ? { coordinate: { latitude: stopInfo.lat, longitude: stopInfo.lon } } : {}) },
    rows: rows.slice(0, options.limit ?? BOARD_LIMIT).map(({ sortAt: _sortAt, ...row }) => row),
    retrievedAt, nextRefreshAt: options.nextRefreshAt ?? retrievedAt,
    attributions: [`${GTT_ATTRIBUTION} (${GTT_URL})`], sourcesUrl: SOURCES_URL,
    warnings: notices.map(notice => notice.text),
    generatedAt: now,
    schedule: {
      packageHash: meta.packageHash, feedVersion: meta.feedVersion, validFrom: meta.validFrom, validTo: meta.validTo,
      packageSource: meta.source, coverage: warning?.coverage ?? scheduled.coverage,
      ...(scheduleUpdatedAt !== undefined ? { sourceUpdatedAt: scheduleUpdatedAt } : {}),
      ...(confirmed ? { upstreamCheckedAt: confirmed } : {}),
      ...(parseTime(manifest.built_at) !== undefined ? { builtAt: parseTime(manifest.built_at) } : {}),
    },
    realtime: summary, notices,
  };
}
