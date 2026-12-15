import { boardDepartures, type Departure, type StopBoard } from '../../services/mato-transit';
import { romeDateTime } from '../../services/transit-time';
import { journeyDate, journeyTime } from '../planner/journey-presentation';

/**
 * A vehicle reaching its predicted time is due, not gone: predictions are minute-granular and the
 * vehicle is often still arriving. A predicted row stays this long after its time.
 */
export const DUE_GRACE_MS = 60_000;
/** A board without a successful fetch for this long is out of date: no countdowns. */
export const STALE_AFTER_MS = 120_000;
/** MATO supplies no source timestamp, so a prediction is never presented as confirmed live data. */
export const LABELS = {
  predicted: 'Previsione MATO',
  stalePrediction: 'Previsione MATO non aggiornata',
  scheduled: 'Programmato',
  cancelled: 'Corsa cancellata',
} as const;

export const boardStale = (board: Pick<StopBoard, 'fetchedAt'>, now: number) =>
  now - board.fetchedAt > STALE_AFTER_MS || board.fetchedAt - now > 60_000;

/** A prediction keeps its vehicle for the due grace; a timetable time leaves as it passes. */
export const shownUntil = (departure: Departure) =>
  departure.state === 'predicted' ? departure.expectedAt + DUE_GRACE_MS : departure.scheduledAt;
export const departedRow = (departure: Departure, now: number) => shownUntil(departure) < now;

/** Rows still worth showing now, re-evaluated between refreshes and while offline. */
export function visibleDepartures(board: Pick<StopBoard, 'departures' | 'patterns'>, now: number, line?: string): Departure[] {
  return boardDepartures(board, line).filter(departure => !departedRow(departure, now));
}

const romeDay = (at: number) => romeDateTime(new Date(at)).date;
/** A stop can show tomorrow’s first service while today’s last one is still visible. */
export function departureDay(at: number | undefined, now: number): string | undefined {
  if (at === undefined) return undefined;
  const day = romeDay(at);
  if (day === romeDay(now)) return undefined;
  return day === romeDay(now + 86_400_000) ? 'Domani' : `${day.slice(8)}/${day.slice(5, 7)}`;
}

export interface DepartureGroup {
  departure: Departure;
  /** Up to three timetable times of the same line and direction. */
  times?: number[];
}

/** Bundle adjacent timetable departures only. Never past a prediction, a cancellation or midnight. */
export function departureGroups(rows: readonly Departure[]): DepartureGroup[] {
  const groups: DepartureGroup[] = [];
  for (const departure of rows) {
    const previous = groups.at(-1);
    const first = previous?.departure;
    if (departure.state === 'scheduled' && previous?.times && previous.times.length < 3 && first
      && departure.line === first.line && departure.headsign && departure.headsign === first.headsign
      && departure.operator === first.operator && departure.scheduledAt - previous.times.at(-1)! >= 60_000
      && romeDay(departure.scheduledAt) === romeDay(previous.times[0]!)) {
      previous.times.push(departure.scheduledAt);
    } else groups.push(departure.state === 'scheduled' ? { departure, times: [departure.scheduledAt] } : { departure });
  }
  return groups;
}

export type DepartureTone = 'prediction' | 'scheduled' | 'cancelled' | 'stale';
export interface DepartureView {
  /** Clock time, "N min" or "Atteso ora". */
  time: string;
  /** Whole minutes for a current prediction within the hour. */
  countdown?: number;
  label: string;
  /** Timetable time beside a different prediction, or the cancelled timetable time. */
  detail?: string;
  tone: DepartureTone;
  /** The instant behind `time`, for its day label. */
  at: number;
}

const minutes = (ms: number) => Math.round(ms / 60_000);
function delayText(departure: Departure): string {
  const delay = minutes(departure.expectedAt - departure.scheduledAt);
  if (!delay) return 'in orario';
  return `${delay > 0 ? 'ritardo' : 'anticipo'} ${Math.abs(delay)} min · programmato ${journeyTime(departure.scheduledAt)}`;
}

/**
 * Re-evaluated every render. A current prediction counts down and is due at its time; on a stale
 * board it shows only an approximate clock time. Timetable and cancelled rows never count down.
 */
export function departureView(departure: Departure, now: number, stale: boolean): DepartureView {
  if (departure.state === 'cancelled') {
    return { time: '—', label: LABELS.cancelled, detail: `Programmato ${journeyTime(departure.scheduledAt)}`, tone: 'cancelled', at: departure.scheduledAt };
  }
  if (departure.state === 'scheduled') {
    return { time: journeyTime(departure.scheduledAt), label: LABELS.scheduled, tone: 'scheduled', at: departure.scheduledAt };
  }
  const at = departure.expectedAt;
  if (stale) return { time: `~${journeyTime(at)}`, label: LABELS.stalePrediction, detail: delayText(departure), tone: 'stale', at };
  const left = at - now;
  if (left <= 0) return { time: 'Atteso ora', label: LABELS.predicted, detail: delayText(departure), tone: 'prediction', at };
  const countdown = Math.ceil(left / 60_000);
  return countdown < 60
    ? { time: `${countdown} min`, countdown, label: LABELS.predicted, detail: delayText(departure), tone: 'prediction', at }
    : { time: journeyTime(at), label: LABELS.predicted, detail: delayText(departure), tone: 'prediction', at };
}

/** When the data was received and whether it can still be trusted, in one line above the rows. */
export function boardStatus(board: Pick<StopBoard, 'fetchedAt'>, rows: readonly Departure[], now: number, failure?: 'offline' | 'failed') {
  const time = journeyTime(board.fetchedAt);
  const today = !departureDay(board.fetchedAt, now);
  const scheduledOnly = rows.length > 0 && rows.every(row => row.state !== 'predicted');
  const suffix = scheduledOnly ? ' · solo orari programmati' : '';
  if (failure) {
    const data = today ? `Dati delle ${time}` : `Dati del ${journeyDate(board.fetchedAt)} alle ${time}`;
    return { text: `${data} · ${failure === 'offline' ? 'senza connessione' : 'aggiornamento non riuscito'}${suffix}`, caution: true };
  }
  const updated = today ? `Aggiornato alle ${time}` : `Aggiornato il ${journeyDate(board.fetchedAt)} alle ${time}`;
  return boardStale(board, now) ? { text: `${updated} · da aggiornare${suffix}`, caution: true } : { text: updated + suffix, caution: false };
}
