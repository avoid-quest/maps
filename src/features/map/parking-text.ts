import { PARKING_STALE_MS, type ParkingData } from '../../services/parking';
import { journeyDate, journeyTime } from '../planner/journey-presentation';

/** When a count stops being read as current: the source measures every five minutes. */
export const parkingStale = (data: Pick<ParkingData, 'measuredAt' | 'retrievedAt'>, now: number) => now - (data.measuredAt ?? data.retrievedAt) > PARKING_STALE_MS;

/** "misurati alle 17:20"; with the day once the numbers are old, so yesterday's count never reads as today's. */
export function parkingWhen(data: Pick<ParkingData, 'measuredAt' | 'retrievedAt'>, now: number): string {
  const at = data.measuredAt ?? data.retrievedAt;
  return `${data.measuredAt === null ? 'ricevuti' : 'misurati'} ${parkingStale(data, now) ? `il ${journeyDate(at)} ` : ''}alle ${journeyTime(at)}`;
}

/** Freshness note beneath a car park's free spaces; marks counts past PARKING_STALE_MS as old in words. */
export function parkingNote(data: Pick<ParkingData, 'measuredAt' | 'retrievedAt'>, now: number): { text: string; caution: boolean } {
  const when = parkingWhen(data, now);
  const started = `${when.charAt(0).toUpperCase()}${when.slice(1)}`;
  if (parkingStale(data, now)) {
    return { text: `${started} · dato non aggiornato · aggiorna per controllare i posti liberi.`, caution: true };
  }
  return { text: `${started} · il numero cambia in fretta e può non valere al tuo arrivo.`, caution: false };
}
