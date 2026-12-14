import type { Place } from '../../domain/types';
import type { DistanceReference } from '../map/distance-reference';
import { bearingDegrees } from '../navigation/route-measure';

const sectors = ['Nord', 'Nord-est', 'Est', 'Sud-est', 'Sud', 'Sud-ovest', 'Ovest', 'Nord-ovest'];

/** Unnamed public facilities often have only a municipality in the address.
 * Distinguish their directions from the same reference as their distances.
 * A fix whose error circle includes the target gives no reliable bearing. */
export function facilityDirection(place: Place, reference: DistanceReference, meters: number) {
  if (!place.amenity?.unnamed || meters < 10 || meters > 10_000 ||
      (reference.kind === 'device' && meters <= reference.accuracy * 2)) return;
  return sectors[Math.round(bearingDegrees(reference.coordinate, place.coordinate) / 45) % 8];
}

export function facilityFee(place: Place) {
  const fee = place.amenity?.fee;
  if (fee === 'yes') return 'A pagamento';
  if (fee === 'no') return 'Gratis';
}

export function facilityNote(place: Place) {
  switch (place.category) {
    case 'drinking_water': return 'Indicata come potabile su OpenStreetMap. Controlla gli avvisi sul posto.';
    case 'charging_station': return 'Verifica il tipo di presa e la disponibilità prima di partire.';
    case 'fuel': return 'Verifica i carburanti disponibili prima di partire.';
    case 'taxi': return 'Posteggio taxi. Disponibilità in tempo reale non indicata.';
  }
}

export function facilityAccess(place: Place) {
  switch (place.amenity?.access) {
    case 'yes': return 'Accesso pubblico indicato su OpenStreetMap.';
    case 'permissive': return 'Accesso consentito a discrezione del gestore.';
    case 'designated': return 'Accesso riservato agli utenti del servizio.';
  }
}
