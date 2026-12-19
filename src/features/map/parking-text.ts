import { PARKING_STALE_MS, type ParkingData } from '../../services/parking';
import { journeyDate, journeyTime } from '../planner/journey-presentation';

/** When a count stops being read as current: the source measures every five minutes. */
export const parkingStale = (data: Pick<ParkingData, 'measuredAt' | 'retrievedAt'>, now: number) => now - (data.measuredAt ?? data.retrievedAt) > PARKING_STALE_MS;

/** "misurati alle 17:20"; with the day once the numbers are old, so yesterday's count never reads as today's. */
export function parkingWhen(data: Pick<ParkingData, 'measuredAt' | 'retrievedAt'>, now: number): string {
  const at = data.measuredAt ?? data.retrievedAt;
  return `${data.measuredAt === null ? 'ricevuti' : 'misurati'} ${parkingStale(data, now) ? `il ${journeyDate(at)} ` : ''}alle ${journeyTime(at)}`;
}
