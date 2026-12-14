import { realtimeStateLabel, REALTIME_STATE_LABELS } from "../../domain/transit-board";
import { agedRow, headlineAt, LABELS, oldEstimate, preciseEnoughForCountdown, provenanceLabel, shownUntil, type GttBoardRow, type StopBoard } from "../../transit-data/board-model";
import { addDays, romeDate } from "../../transit-data/calendar";
import { journeyTime } from "../planner/journey-presentation";

export interface RowPresentation {
  row: GttBoardRow;
  timeText: string;
  statusText: string;
  /** Source and currency of the displayed time. */
  provenance: string;
  live: boolean;
  /** The instant behind timeText, for its day label. */
  at?: number;
  /** An old estimate gave way to the timetable time, which leads in the scheduled tone. */
  scheduledHeadline: boolean;
  /** Explanation shown under the row: calendar extension or identity-joined provenance. */
  note?: string;
}

/**
 * Rows still worth showing now. Between refreshes (and while realtime retries back off), a row
 * whose time has passed is dropped at render time rather than lingering as departed. A vehicle
 * with an estimate stays for a short grace after it, labelled as due.
 */
export function visibleRows(rows: readonly GttBoardRow[], now: number): GttBoardRow[] {
  return rows.filter(input => {
    const row = agedRow(input, now);
    // Outside the installed service calendar, the live match was our only
    // evidence that this trip runs today. It cannot age into a timetable row.
    if (row.gtt.calendar === "realtime-identity" && row.gtt.realtime === "expired") return false;
    if (row.gtt.frequency && row.scheduledAt === undefined) return row.gtt.frequency.until >= now;
    const until = shownUntil(row, now);
    return until === undefined ? row.gtt.realtime !== "expired" : until >= now;
  });
}

/** The row's time has passed, including any grace for a due vehicle. */
export function departedRow(row: GttBoardRow, now: number): boolean {
  const until = shownUntil(agedRow(row, now), now);
  return until !== undefined && until < now;
}

/** A stop can show tomorrow’s first service while today’s last one is still visible. */
export function departureDay(at: number | undefined, now: number): string | undefined {
  if (at === undefined) return undefined;
  const day = romeDate(at);
  const today = romeDate(now);
  if (day === today) return undefined;
  return day === addDays(today, 1) ? 'Domani' : [day.slice(6), day.slice(4, 6)].join('/');
}

/** Only bare timetable departures can share a direction and a source.
 * A report, estimate or warning always keeps its own row, even after expiry. */
function ordinarySchedule(row: GttBoardRow): row is GttBoardRow & { scheduledAt: number } {
  const { gtt } = row;
  if (row.scheduledAt === undefined || row.predictedAt !== undefined || row.providerTimeAt !== undefined || row.sourceUpdatedAt !== undefined ||
      row.timeBasis !== "scheduled" || row.event !== "departure" || row.tripCancelled || row.platform ||
      gtt.propagated || gtt.delaySeconds !== undefined || gtt.uncertaintySeconds !== undefined ||
      gtt.report || gtt.calendar || gtt.source || gtt.frequency || gtt.joinedBy === "identity" ||
      (gtt.note && gtt.note !== LABELS.metroScheduledOnly)) return false;
  if (gtt.realtime === "unavailable") return row.realtimeState === "unknown";
  return row.realtimeState === "scheduled" &&
    (gtt.realtime === "no-trip-update" || gtt.realtime === "no-data" || gtt.realtime === "not-provided");
}

export interface DepartureGroup {
  row: GttBoardRow;
  /** One to three scheduled times. Detailed rows use rowPresentation instead. */
  times?: number[];
}

/** Bundle adjacent departures only. Never sort past a different service, a disruption or midnight. */
export function departureGroups(rows: readonly GttBoardRow[]) {
  const groups: DepartureGroup[] = [];
  for (const row of rows) {
    if (!ordinarySchedule(row)) { groups.push({ row }); continue; }
    const previous = groups.at(-1);
    const first = previous?.row;
    if (previous?.times && previous.times.length < 3 && first &&
        row.line && row.line === first.line && row.headsign && row.headsign === first.headsign &&
        row.stop.id === first.stop.id && row.mode === first.mode && row.gtt.routeId === first.gtt.routeId &&
        row.gtt.realtime === first.gtt.realtime && row.gtt.serviceDate === first.gtt.serviceDate &&
        row.upstream.operator === first.upstream.operator && row.upstream.dataset === first.upstream.dataset &&
        row.upstream.attribution === first.upstream.attribution && row.gtt.scheduleUpdatedAt === first.gtt.scheduleUpdatedAt &&
        row.scheduledAt - previous.times.at(-1)! >= 60_000 &&
        romeDate(row.scheduledAt) === romeDate(previous.times[0]!)) {
      previous.times.push(row.scheduledAt);
    } else groups.push({ row, times: [row.scheduledAt] });
  }
  return groups;
}

/** Replace the loading line in place. The scheduled times underneath do not
 * become more or less certain because the citywide request has finished. */
export function boardTiming(board: StopBoard, rows: readonly GttBoardRow[], loading: boolean, error: string) {
  const scheduled = !!rows.length && rows.every(ordinarySchedule);
  if (scheduled && rows.every(row => row.gtt.realtime === "not-provided")) {
    return { text: LABELS.metroScheduledOnly, scheduled, caution: false };
  }
  if (error || board.realtime.state === "unavailable") {
    const text = /^(Limite di richieste|Il servizio ha limitato le richieste)/.test(error) ? error
      : rows.some(row => row.gtt.source === "stop") ? "Aggiornamento GTT parziale"
      : board.realtime.state === "ok" ? "Aggiornamento GTT non riuscito" : "Tempo reale GTT non disponibile";
    return { text, scheduled, caution: true };
  }
  if (!scheduled || board.realtime.state === "unmatched") return;
  return {
    text: loading && board.realtime.state === "not-requested" ? "Controllo il tempo reale GTT…" : "Nessuna previsione in tempo reale",
    scheduled, caution: false,
  };
}

export const IDENTITY_JOIN_NOTE = 'GTT ha cambiato il codice della corsa. Abbinamento per linea, direzione, percorso e partenza.';
const minutes = (ms: number) => Math.max(0, Math.round(ms / 60_000));

function delayText(delay: number | undefined): string {
  if (delay === undefined) return "";
  if (Math.abs(delay) < 60) return " · in orario";
  return delay > 0 ? ` · ritardo ${minutes(delay * 1000)} min` : ` · anticipo ${minutes(-delay * 1000)} min`;
}

/**
 * Re-evaluated every render: predictions age to "unknown" with their age, then disappear.
 * A fresh or recent estimate leads the row. Past HEADLINE_ESTIMATE_MAX_AGE_MS the timetable
 * time leads (or "—" without one) and the estimate moves into the status with its age.
 */
export function rowPresentation(input: GttBoardRow, now: number): RowPresentation {
  const row = agedRow(input, now);
  const live = row.realtimeState === "realtime-with-source-time";
  const scheduled = row.scheduledAt !== undefined ? `Programmato ${journeyTime(row.scheduledAt)}` : "";
  const event = row.event === "arrival" ? "Arrivo previsto" : "Partenza prevista";
  const age = row.sourceUpdatedAt !== undefined ? minutes(now - row.sourceUpdatedAt) : undefined;
  const old = oldEstimate(row, now);
  const at = headlineAt(row, now);
  const scheduledHeadline = old && row.scheduledAt !== undefined && at === row.scheduledAt;
  let timeText: string;
  if (row.realtimeState === "cancelled") timeText = "—";
  else if (row.gtt.frequency && row.scheduledAt === undefined) timeText = `ogni ${minutes(row.gtt.frequency.headwaySeconds * 1000)} min`;
  else if (live && row.predictedAt! > now && preciseEnoughForCountdown(row)) timeText = `${Math.ceil((row.predictedAt! - now) / 60_000)} min`;
  else if (old && at === undefined) timeText = "—";
  else {
    // An old estimate that still leads (its timetable time has passed) is approximate.
    const approximate = (old && !scheduledHeadline) || (!preciseEnoughForCountdown(row) && row.providerTimeAt === undefined && row.predictedAt !== undefined);
    timeText = `${approximate ? "~" : ""}${journeyTime(at)}`;
  }
  // A highly uncertain prediction is never a plain countdown: it carries its "± N min".
  const uncertainty = row.gtt.uncertaintySeconds !== undefined && !preciseEnoughForCountdown(row) ? ` · ±${minutes(row.gtt.uncertaintySeconds * 1000)} min` : "";
  const report = row.gtt.report;
  const reported = (current: boolean) => report?.kind === "skipped"
    ? `Salto della fermata segnalato ${age ?? "?"} min fa, ${current ? "non confermato" : "non più attuale"}`
    : `Cancellazione segnalata ${age ?? "?"} min fa, ${current ? "non confermata" : "non più attuale"}`;
  let statusText: string;
  const consulted = minutes(now - row.retrievedAt);
  if (row.gtt.source === "stop") {
    // Per-stop passages have no timetable time: an old one is only a note.
    const passage = row.predictedAt ?? row.providerTimeAt;
    const statusText = row.gtt.realtime === "stop-live" ? `Passaggio previsto al minuto · consultato alle ${journeyTime(row.retrievedAt)}`
      : row.gtt.realtime === "stale" ? `Previsione dalla fermata consultata ${consulted} min fa${old ? `: ${journeyTime(passage)}` : ""}`
      : "Previsione dalla fermata non più attuale";
    const shown = row.gtt.realtime !== "expired" && !old;
    return {
      row, timeText: shown ? journeyTime(passage) : "—", statusText, provenance: provenanceLabel(row), live: false,
      ...(shown ? { at: passage } : {}), scheduledHeadline: false,
    };
  }
  switch (row.gtt.realtime) {
    case "fresh": {
      // At its estimated time the vehicle is due: no countdown, and no claim that it has left.
      const due = row.predictedAt !== undefined && row.predictedAt <= now;
      const propagated = row.gtt.propagated ? " (da fermata precedente)" : "";
      statusText = `${due ? "Atteso ora" : event}${delayText(row.gtt.delaySeconds)}${uncertainty}${propagated}`;
      break;
    }
    case "stale": {
      // An old estimate is no longer the headline: name it with its age and time.
      const estimate = `di ${age ?? "?"} min fa: ${journeyTime(row.providerTimeAt)}${uncertainty}`;
      if (report) statusText = `${reported(true)}${scheduled ? ` · ${scheduled}` : ""}`;
      // A late vehicle: the old estimate leads, with its age and the passed timetable time.
      else if (old && !scheduledHeadline) statusText = `${row.event === "arrival" ? "Arrivo" : "Partenza"} · previsione di ${age ?? "?"} min fa${uncertainty}${scheduled ? ` · ${scheduled}` : ""}`;
      else if (old) statusText = row.event === "arrival" ? `Arrivo · previsione ${estimate}` : `Previsione ${estimate}`;
      else statusText = `${row.event === "arrival" ? "Arrivo" : "Partenza"} · previsione di ${age ?? "?"} min fa${uncertainty}${scheduled ? ` · ${scheduled}` : ""}`;
      break;
    }
    case "expired":
      statusText = report
        ? `${reported(false)}${scheduled ? ` · ${scheduled}` : ""}`
        : realtimeStateLabel(row);
      break;
    case "not-provided": statusText = row.gtt.note ?? LABELS.metroScheduledOnly; break;
    case "before-first-update": statusText = row.gtt.note ?? realtimeStateLabel(row); break;
    case "no-trip-update":
      statusText = row.gtt.frequency && row.scheduledAt === undefined ? `Frequenza programmata fino alle ${journeyTime(row.gtt.frequency.until)}` : realtimeStateLabel(row); break;
    default: statusText = `${realtimeStateLabel(row)}${row.realtimeState === "cancelled" && scheduled ? ` · ${scheduled}` : ""}`;
  }
  // The calendar-extension note explains why a row outside the installed calendar is shown at
  // all; an identity join otherwise gets its own provenance line. Only while realtime backs it.
  const backed = row.gtt.realtime === "fresh" || row.gtt.realtime === "stale" || row.gtt.realtime === "cancelled" || row.gtt.realtime === "skipped";
  // Both notes describe a live match: once the realtime behind the row has expired, neither applies.
  const note = !backed ? undefined : row.gtt.calendar === "realtime-identity" ? row.gtt.note : row.gtt.joinedBy === "identity" ? IDENTITY_JOIN_NOTE : undefined;
  // The source of the headline: an old estimate leaves the timetable time in front.
  const provenance = scheduledHeadline ? LABELS.scheduled : provenanceLabel(row);
  return {
    row, timeText, statusText, provenance, live,
    ...(at !== undefined ? { at } : {}), scheduledHeadline, ...(note ? { note } : {}),
  };
}

/**
 * The written lines under a row's destination. A timetable-only row would otherwise say the same thing
 * twice ("Orario programmato · nessun dato in tempo reale" and "Programmato · GTT"); it gets one quiet
 * line that still states the absence of realtime in words.
 */
export function rowStatusLines(view: RowPresentation): { status?: string; provenance: string } {
  if (view.statusText === REALTIME_STATE_LABELS.scheduled && view.provenance === LABELS.scheduled) {
    return { provenance: `Programmato, senza tempo reale · GTT` };
  }
  return { status: view.statusText, provenance: view.provenance };
}
