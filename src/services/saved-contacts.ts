import type { Place } from '../domain/types';
import { disputedPin } from './branch-review';
import { distanceMeters, normalize } from './geo';
import { OSM_SOURCE } from './osm-source';
import { osmVenues } from './osm-venues';
import { placeCatalog } from './place-catalog';
import { dialNumber, placePhone, placeWebsite } from './place-contacts';
import { exactNearbyBusinesses } from './place-index';
import { materializeBusiness } from './search';
import { normalizeAddress } from './street-index-language';

type Details = Pick<Place, 'kind' | 'source' | 'attributions' | 'provenance' | 'dataUpdatedAt' |
  'openingHours' | 'phone' | 'website' | 'conflictingContacts'>;
export type ContactReview = { details: Details; unavailable?: true };

function mappedVenues(place: Place) {
  return place.provenance?.filter(source => source.dataset === 'OpenStreetMap' &&
    source.resource !== 'boundary:administrative') ?? [];
}

/** A save may predate a second source. An existing pair, on the other hand,
 * must still refer to the very same OSM object, even if a chain has moved. */
function sameBranch(saved: Place, current: Place) {
  const prior = mappedVenues(saved);
  if (saved.source.includes(OSM_SOURCE) && !prior.length) return false;
  const mapped = mappedVenues(current);
  if (prior.some(row => !row.record_id || !mapped.some(item => item.record_id === row.record_id))) return false;
  if (saved.address && saved.address !== current.address) {
    const address = normalizeAddress(saved.address);
    if (!address || address !== normalizeAddress(current.address ?? '')) return false;
  }
  const distance = distanceMeters(saved.coordinate, current.coordinate);
  const sameName = saved.name === current.name ||
    (!!normalize(saved.name) && normalize(saved.name) === normalize(current.name));
  if (distance < 1 && sameName && (!saved.category || saved.category === current.category)) return true;
  // A map hit keeps its displayed point and may use a published alias.
  // Require additional evidence before tolerating the small offset.
  return saved.source.endsWith(' + OpenFreeMap') && !!saved.address && distance <= 30 &&
    (prior.length > 0 || sameName);
}

/** Read one result only. Never change the stored identity, pin, title or
 * destination, and never replace a saved contact with another number or URL. */
export function reviewSavedContacts(saved: Place, ready: boolean): ContactReview {
  // A legacy itinerary recovers the original catalogue row directly. It
  // may have no snapshot flag, but its branch is still in doubt.
  const disputed = disputedPin(saved);
  if (!saved.savedSnapshot && !disputed) return { details: saved };
  const hidden: ContactReview = {
    details: { ...saved, phone: null, website: null, openingHours: undefined },
    unavailable: true,
  };
  if (disputed || !ready) return hidden;
  const matches = exactNearbyBusinesses(saved.name, saved.coordinate);
  const match = matches.find(item => item.place.id === saved.id || item.catalogIds?.includes(saved.id));
  // An unnamed facility or a title outside the index alphabet has no name
  // posting and cannot be paired. Check the original ID, never its neighbour.
  if (!match && !saved.amenity?.unnamed && normalize(saved.name)) return hidden;
  const current = match ? materializeBusiness(match) : undefined;
  const item = current?.id === saved.id ? current :
    (saved.id.startsWith('osm:') ? osmVenues() : placeCatalog).materialize(saved.id);
  if (!item || !sameBranch(saved, item) || (match && !current)) return hidden;
  if (!match && !item.amenity?.unnamed && normalize(item.name)) return hidden;
  const checked = current ?? item;

  const number = dialNumber(saved.phone)?.replace(/^\+39/, '');
  const phone = saved.phone === placePhone(checked.phone) || (number && number === dialNumber(checked.phone)?.replace(/^\+39/, ''))
    ? saved.phone : null;
  const website = saved.website === placeWebsite(checked.website) ? saved.website : null;
  const conflict = saved.conflictingContacts || checked.conflictingContacts ||
    !!((saved.phone && !phone) || (saved.website && !website));
  const sources = [...new Set([...saved.source.split(' + '), ...checked.source.split(' + ')])];
  const details = {
    ...saved, phone, website, conflictingContacts: conflict, openingHours: checked.openingHours,
    source: sources.join(' + '),
    attributions: [...new Set([...saved.attributions, ...checked.attributions])],
    provenance: [...(saved.provenance ?? []), ...(checked.provenance ?? [])],
    dataUpdatedAt: (saved.dataUpdatedAt ?? '') > (checked.dataUpdatedAt ?? '') ? saved.dataUpdatedAt : checked.dataUpdatedAt,
  };
  return { details };
}
