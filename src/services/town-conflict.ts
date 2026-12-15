import type { Place } from '../domain/types';
import { distanceMeters, validCoordinate } from './geo';

type Pin = Partial<Pick<Place, 'id' | 'name' | 'address' | 'website' | 'coordinate'>>;
type Review = [address: string, latitude: number, longitude: number, name?: string, website?: string];
const RELEASE = '2026-09-23.1';
let reviews: Record<string, Review> | undefined;

function readReviews() {
  const data = require('../data/town-conflicts.json');
  if (data.schema !== 1 || data.release !== RELEASE) throw new Error('Dati di controllo dei comuni non compatibili.');
  return { ...data.municipalities, ...data.exceptions } as Record<string, Review>;
}

/** Check only the reviewed version of the original listing. A saved map
 * label can retain the tapped point up to 70 m from its catalogue pin. */
export function townConflict(place: Pin, release = RELEASE): boolean {
  if (release !== RELEASE || !place.id?.startsWith('overture:') || !place.address || !place.coordinate) return false;
  const row = (reviews ??= readReviews())[place.id];
  if (!row || row[0] !== place.address || (row[3] && row[3] !== place.name) ||
      (row[4] && row[4] !== place.website) || !validCoordinate(place.coordinate)) return false;
  return distanceMeters(place.coordinate, { latitude: row[1], longitude: row[2] }) <= 70;
}
