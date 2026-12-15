import { delayMinutes, realtimeStateLabel } from '../../domain/transit-board';
import type { TransitBoardMode, TransitBoardRow } from '../../domain/types';
import { agedRow, type StopBoard } from '../../transit-data/board-model';
import type { TransitMode } from '../../ui/transit-line';
import { journeyTime } from '../planner/journey-presentation';
import { departureDay, visibleRows } from './departure-status';

/**
 * Rows from an online provider other than the GTT feed (Transitous). They are rendered on their own
 * board and never merged with GTT rows. Transitous publishes no source timestamp, so a realtime row
 * is "declared" and never shown in the live colour.
 */
export type ProviderTone = 'declared' | 'scheduled' | 'caution' | 'disruption';
export interface ProviderRowView {
  id: string;
  line: string;
  mode?: TransitMode;
  headsign: string;
  /** The time to read: declared realtime when present, else the timetable. */
  time: string;
  day?: string;
  /** Timetable time beside a declared realtime time that differs by a minute or more. */
  scheduled?: string;
  status: string;
  tone: ProviderTone;
  platform?: string;
  /** Upstream operator, kept for provenance. */
  operator?: string;
  accessibilityLabel: string;
}

export function boardModeBadge(mode: TransitBoardMode): TransitMode | undefined {
  if (mode.startsWith('rail')) return 'rail';
  if (mode === 'bus' || mode === 'coach') return 'bus';
  if (mode === 'tram') return 'tram';
  if (mode === 'metro') return 'metro';
  return undefined;
}

function platformText(row: TransitBoardRow): string | undefined {
  const platform = row.platform;
  if (!platform?.current && !platform?.scheduled) return undefined;
  if (platform.changed) return `Binario ${platform.current} · cambiato da ${platform.scheduled}`;
  // A track without a separate timetable track is shown as published, not as a confirmed change.
  return `Binario ${platform.current ?? platform.scheduled}`;
}

/** Use the same timestamp for the visible clock, date and expiry. A stale board must not keep
 * offering a departure that has passed, including while the device is disconnected. */
function shownTime(row: TransitBoardRow) {
  return row.realtimeState === 'declared-realtime-no-source-time' || row.realtimeState === 'realtime-with-source-time'
    ? row.predictedAt ?? row.providerTimeAt ?? row.scheduledAt : row.scheduledAt ?? row.providerTimeAt;
}

export function upcomingProviderRows(rows: readonly TransitBoardRow[], now: number): TransitBoardRow[] {
  return rows.filter(row => (shownTime(row) ?? -Infinity) >= now);
}

export function providerRowView(row: TransitBoardRow, now?: number): ProviderRowView {
  const line = row.displayName ?? [row.line, row.tripNumber].filter(Boolean).join(' ');
  const headsign = row.headsign ?? row.destination ?? 'Destinazione non indicata';
  const event = row.event === 'arrival' ? 'Arrivo' : 'Partenza';
  const at = shownTime(row);
  const time = journeyTime(at);
  const day = now === undefined ? undefined : departureDay(at, now);
  let scheduled: string | undefined;
  let status: string;
  let tone: ProviderTone;
  switch (row.realtimeState) {
    case 'cancelled':
      status = realtimeStateLabel(row);
      tone = 'disruption';
      break;
    case 'declared-realtime-no-source-time':
    case 'realtime-with-source-time': {
      const delay = delayMinutes(row);
      if (delay && row.scheduledAt !== undefined) scheduled = journeyTime(row.scheduledAt);
      const delayText = delay === undefined ? '' : delay === 0 ? ' · in orario' : delay > 0 ? ` · ritardo ${delay} min` : ` · anticipo ${-delay} min`;
      status = `${event}${delayText} · ${realtimeStateLabel(row)}`;
      tone = 'declared';
      break;
    }
    case 'scheduled':
      status = realtimeStateLabel(row);
      tone = 'scheduled';
      break;
    default:
      // An unknown state shows the timetable time and says it is unconfirmed.
      status = realtimeStateLabel(row);
      if (!status.includes('non confermato')) status += ' · orario non confermato';
      tone = 'caution';
  }
  const platform = platformText(row);
  const spokenLine = line || 'Linea non indicata';
  return {
    id: row.id, line, mode: boardModeBadge(row.mode), headsign, time, ...(day ? { day } : {}), ...(scheduled ? { scheduled } : {}), status, tone,
    ...(platform ? { platform } : {}), ...(row.upstream.operator ? { operator: row.upstream.operator } : {}),
    accessibilityLabel: `${spokenLine}, ${headsign}, ${day ? `${day}, ` : ''}${row.realtimeState === 'cancelled' ? 'cancellato' : `alle ${time}`}${scheduled ? `, programmato ${scheduled}` : ''}, ${status}${platform ? `, ${platform}` : ''}`,
  };
}

/** A successful citywide download can still lack predictions for this particular stop. */
export function transitousFallbackOffered(board: StopBoard | null, arrivalsError: string, now?: number): boolean {
  if (!board) return !!arrivalsError;
  if (board.realtime.state === 'ok' && now !== undefined) {
    return !visibleRows(board.rows, now).some(row => {
      const { gtt, realtimeState } = agedRow(row, now);
      return gtt.realtime === 'fresh' || gtt.realtime === 'stop-live' || realtimeState === 'cancelled';
    });
  }
  return board.realtime.state === 'unavailable' || board.realtime.state === 'unmatched' || (!!arrivalsError && board.realtime.state !== 'ok');
}
