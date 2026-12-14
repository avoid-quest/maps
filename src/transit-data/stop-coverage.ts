import type { BoardNotice } from './board-model';
import { addDays, romeDate, serviceTime, weekday, type ServiceDate } from './calendar';
import type { TimetableReader } from './reader';
import { formatDate } from './refresh-policy';

// Each immutable reader owns its dates. Share one lookup across scheduled and
// live refreshes without retaining a history of stops or crossing a package switch.
const recent = new WeakMap<TimetableReader, { id: string; dates: Promise<ReadonlyMap<string, ServiceDate>> }>();
interface StopCoverageWarning { coverage: 'partial' | 'unknown'; notice: BoardNotice }

/**
 * GTT's valid_to may describe a few lines long after the rest run out.
 * Judge only completed Monday–Sunday weeks, after the longest overnight trip.
 * A quiet Sunday, holiday or an empty departures window is never evidence.
 */
export async function stopCoverageNotice(reader: TimetableReader, stopId: string, line: string | undefined, now: number): Promise<StopCoverageWarning | undefined> {
  const today = romeDate(now);
  let through = addDays(today, -weekday(today) - 1);
  if (now <= serviceTime(through, reader.meta.maxEventSeconds)) through = addDays(through, -7);
  if (through < reader.meta.validFrom) return;

  let lookup = recent.get(reader);
  if (lookup?.id !== stopId) {
    lookup = { id: stopId, dates: reader.boardingCalendarEnds(stopId) };
    recent.set(reader, lookup);
  }
  const dates = await lookup.dates.catch(() => {
    // A failed supplementary lookup must not discard the actual departures.
    if (recent.get(reader) === lookup) recent.delete(reader);
    return undefined;
  });
  if (!dates) return {
    coverage: 'unknown',
    notice: { code: 'schedule-unknown', action: 'update-schedules', text: 'Impossibile verificare se gli orari GTT di questa fermata sono completi.' },
  };

  // An ended seasonal line alone should not alarm riders using another
  // service. Check the selected line, or a strict majority of all lines.
  let total = 0, ended = 0, last = '';
  for (const [name, end] of dates) {
    if (line && name !== line) continue;
    total++;
    if (end > through) continue;
    ended++;
    if (last < end) last = end;
  }
  if (ended * 2 <= total) return;
  const target = line ? `la linea ${line} a questa fermata`
    : ended === total ? 'questa fermata' : `${ended} linee su ${total} a questa fermata`;
  return {
    coverage: 'partial',
    notice: {
      code: 'schedule-partial', action: 'update-schedules',
      text: `Dopo il ${formatDate(last)} gli orari GTT in app non coprono ${target}.`,
    },
  };
}
