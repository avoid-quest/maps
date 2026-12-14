import type { Place } from '../domain/types';
import { civicConflict } from './civic-conflict';
import { normalizeAddress, streetAddress } from './street-index-language';
import { townConflict } from './town-conflict';

type ContactRecord = Pick<Place, 'id' | 'name' | 'address' | 'website' | 'openingHours' | 'dataUpdatedAt' | 'conflictingContacts'>
  & { readonly attributions: readonly string[] };
type Pin = Partial<Pick<Place, 'id' | 'name' | 'address' | 'website' | 'coordinate'>>;

interface Review {
  name: string;
  address: string;
  edited: string;
  website: string;
  hours?: string;
  explanation: string;
  /** Only a separately corroborated listing can bridge two different street spellings. */
  counterpart?: { id: string; address: string; website: string; phone: string };
}

// Field-level review of public branch pages, 2026-12-14. Keep source records,
// edits and credits intact. Never infer identity or opening hours from a URL.
const bertola = 'https://www.carrefour.it/punti-vendita/carrefour-express-torino-via-bertola-15b-3994.html';
const reviews = new Map<string, Review>([
  ['osm:N:10794920701', {
    name: 'Carrefour Express', address: 'Via Antonio Giuseppe Bertola 15b, 10121 Torino', edited: '2026-08-18T17:25:26Z',
    website: 'https://www.carrefour.it/punti-vendita/carrefour-express-torino-via-monte-di-pieta-n24-1564.html',
    hours: 'Mo-Sa 08:00-21:00; Su 10:00-20:00',
    explanation: 'Il collegamento e gli orari di OpenStreetMap si riferiscono a via Monte di Pietà 24.',
    counterpart: {
      id: 'overture:0b49a4a4-af6f-41a8-af33-92f1a40d5c90', address: 'Via Bertola, 15 /B, Torino',
      website: bertola, phone: '0115613203',
    },
  }],
  ['osm:N:10682653682', {
    name: 'Carrefour Express', address: 'Via Breglio 65, 10147 Torino', edited: '2026-08-18T17:24:29Z',
    website: 'https://www.carrefour.it/punti-vendita/carrefour-express-torino-via-michele-antonio-vibo-n-42-2764.html',
    hours: 'Mo-Sa 08:00-20:00; Su 09:00-13:00',
    explanation: 'Il collegamento porta a via Vibò 42. Gli orari coincidono con quelli di quel negozio e non sono confermati qui.',
  }],
  ['osm:N:8298411056', {
    name: 'Pam', address: 'Via Venti Settembre 64, Torino', edited: '2026-09-03T18:01:37Z',
    website: 'https://www.pampanorama.it/punti-vendita/pam-torino-bogino',
    // OSM node 5113659502 and the Overture Via Bogino 15 listing share this
    // link. The operator serves a generic shell, so no replacement is verified.
    explanation: 'Lo stesso collegamento è indicato per il negozio di via Bogino. La sede non è confermata.',
  }],
]);

/** Apply the same review to current OSM entries and snapshots from older builds.
 * The expected source edit and field values protect any newly corrected records. */
export function branchContacts<T extends ContactRecord>(place: T, editedSeconds?: number): T {
  const review = reviews.get(place.id);
  if (!review || place.name !== review.name || place.address !== review.address || place.website !== review.website) return place;
  const edited = editedSeconds === undefined ? Date.parse(place.dataUpdatedAt ?? '') : editedSeconds * 1000;
  if (Number.isFinite(edited) && edited !== Date.parse(review.edited)) return place;
  const safe = {
    ...place, website: null, conflictingContacts: true,
    attributions: [...place.attributions, `Controllo del 14/12/2026 · ${review.explanation}`],
  };
  if (review.hours && place.openingHours === review.hours) delete safe.openingHours;
  return safe;
}

/** Abbreviated address independently confirmed by the operator's street and
 * phone, and by the mapped civic. The normal distance and ambiguity guards apply. */
export function sameReviewedBranch(business: ContactRecord & Pick<Place, 'phone'>, mapped: ContactRecord) {
  if (!mapped.conflictingContacts || mapped.website !== null) return false;
  const review = reviews.get(mapped.id);
  const match = review?.counterpart;
  return !!match && mapped.name === review.name && mapped.address === review.address &&
    business.id === match.id && business.name === mapped.name && business.address === match.address &&
    business.website === match.website && business.phone === match.phone;
}

/** Exclude conflicting pins from discovery without relocating saves. */
export function disputedPin(place: Pin, release = '2026-09-23.1', normalizedAddress?: string) {
  if (!place.id?.startsWith('overture:') || !place.address || !place.coordinate) return false;
  // This separately reviewed duplicate reproduces the operator's link
  // 770 m from mapped civic node 4736113780, below the general threshold.
  const reviewed = place.id === 'overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33' && release === '2026-09-23.1' &&
    place.name === 'Carrefour Express Via Bertola 15/B - TORINO (TO)' && place.address === 'Via Bertola 15/B, TORINO' &&
    place.coordinate?.latitude === 45.0732536315918 && place.coordinate.longitude === 7.672067165374756 &&
    place.website === bertola;
  return reviewed || townConflict(place, release) ||
    civicConflict(normalizedAddress ?? normalizeAddress(streetAddress(place.address)), place.coordinate);
}
