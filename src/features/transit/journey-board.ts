import type { RoutePlan, Stop } from '../../domain/types';
import { matchJourneyStop, samePlatform } from '../../services/transit-stop-matching';
import { journeyTimeline, type TimingTone } from '../planner/transit-journey';
import { departureDay } from './departure-status';

export interface JourneyBoardEvent {
  title: string;
  direction?: string;
  status: string;
  tone: TimingTone;
}

/** The current trip and the next vehicles at this stop answer different
 * questions. Reuse the planner's validated visits, including through services.
 * A line filter can change while the board is open and cannot identify a visit. */
export function journeyBoardEvent(plan: RoutePlan | null, stop: Stop, now: number, archived = false): JourneyBoardEvent | undefined {
  if (plan?.mode !== 'transit') return;
  const visits = journeyTimeline(plan, { now, stale: archived, match: matchJourneyStop })
    .filter(item => item.kind === 'board' || item.kind === 'alight')
    .filter(item => item.stop.board && samePlatform(item.stop.board, stop));
  // A transfer can board and alight on exactly the same platform. The
  // platform alone doesn't tell us which of those events was tapped.
  if (visits.length !== 1) return;
  const visit = visits[0]!;
  const leg = plan.legs[visit.legIndex]!;
  const at = visit.kind === 'board' ? leg.departureAt : leg.arrivalAt;
  const day = departureDay(at, now);
  const cancelled = visit.at.tone === 'disruption';
  const action = cancelled ? 'Corsa cancellata' : visit.kind === 'board' ? 'Salita' : 'Discesa';
  const time = day ? day + ' ' + visit.at.time : visit.at.time;
  const elapsed = at !== undefined && at < now - 60_000;
  const caution = !cancelled && (elapsed || archived);
  const status = elapsed && !cancelled ? 'Orario già passato' :
    archived && visit.at.tone === 'scheduled' ? 'Orario programmato da aggiornare' : visit.at.provenance;
  return {
    title: ['Viaggio', action + ' ' + time, leg.line && 'Linea ' + leg.line].filter(Boolean).join(' · '),
    direction: leg.headsign ? 'Verso ' + leg.headsign : undefined,
    status,
    tone: caution ? 'caution' : visit.at.tone,
  };
}
