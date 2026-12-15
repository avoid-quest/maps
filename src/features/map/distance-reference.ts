import type { Coordinate } from '../../domain/types';
import { distanceMeters } from '../../services/geo';
import { formatDistance } from '../../ui/format';
import { usableForDistances } from './browsing-fix';
export { DISTANCE_FIX_MAX_AGE_MS } from './browsing-fix';

/**
 * Where a listed distance is measured from. A fresh device fix is the natural reference; otherwise the
 * reference is the explicit search centre for results or the visible map for other lists.
 * A programmatic camera fit must not change distances in the list it just framed.
 */
export type DistanceReference = { kind: 'device'; coordinate: Coordinate; accuracy: number } | { kind: 'map' | 'search'; coordinate: Coordinate };

export function distanceReference({ device, accuracy, fixedAt, now, mapCenter, searchCenter }: {
  device: Coordinate | null; accuracy: number | null; fixedAt: number | null; now: number; mapCenter: Coordinate; searchCenter?: Coordinate;
}): DistanceReference {
  if (device && accuracy !== null && fixedAt !== null && usableForDistances({ coordinate: device, accuracy, fixedAt }, now)) {
    return { kind: 'device', coordinate: device, accuracy };
  }
  return searchCenter ? { kind: 'search', coordinate: searchCenter } : { kind: 'map', coordinate: mapCenter };
}

/** `value` is the bare distance for a numeric column; `note` qualifies it when not measured from the device. */
export function distanceFrom(reference: DistanceReference, target: Coordinate): { meters: number; value: string; note: string | null; label: string; spoken: string } {
  const meters = distanceMeters(reference.coordinate, target);
  if (reference.kind === 'device' && meters < reference.accuracy) {
    return { meters, value: 'Qui vicino', label: 'Qui vicino', note: null, spoken: 'vicino alla posizione stimata' };
  }
  const value = formatDistance(meters);
  if (reference.kind === 'device') return { meters, value, note: null, label: value, spoken: `a ${value} da te` };
  const search = reference.kind === 'search';
  const note = search ? 'dal centro ricerca' : 'dal centro mappa';
  return { meters, value, note, label: `${value} ${note}`, spoken: `${value} dal centro della ${search ? 'ricerca' : 'mappa'}` };
}

/** A detail view (one stop or place, usually centred on the map) shows a distance only from the device. */
export function detailDistance(reference: DistanceReference, target: Coordinate) {
  return reference.kind === 'device' ? distanceFrom(reference, target) : null;
}
