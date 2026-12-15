import { savedEndpointLabel } from '../../domain/route-endpoints';
import type { Place } from '../../domain/types';
import { disputedPin } from '../../services/branch-review';
import { distanceMeters } from '../../services/geo';
import type { SavedStopEntry } from '../../services/saved-travel';
import { stopAsPlace } from '../../services/transit-search';
import type { PlannerTask } from '../app/task-model';

export const SAVED_PAGE = 8;

/** Shortcuts must produce a different, usable route. The viewport in an
 * unset origin is only a placeholder. It must not hide a matching save. */
export function savedEndpoints({ origin, destination }: Pick<PlannerTask, 'origin' | 'destination'>,
  places: readonly Place[], stops: readonly Pick<SavedStopEntry, 'current' | 'line'>[], limit = SAVED_PAGE,
  alreadyShown: readonly Place[] = []): Place[] {
  const choices: Place[] = [];
  function available(place: Place) {
    if (place.id === destination.id || distanceMeters(place.coordinate, destination.coordinate) < 1) return false;
    if (origin.ready && (place.id === origin.place?.id || distanceMeters(place.coordinate, origin.coordinate) < 1)) return false;
    const same = (other: Place) => other.id === place.id || distanceMeters(other.coordinate, place.coordinate) < 1;
    return !alreadyShown.some(same) && !choices.some(same);
  }
  // Keep recent places and stops together on each page. Fetching one
  // extra row can reveal more without changing the order of earlier rows.
  let nextPlace = 0, nextStop = 0;
  while (choices.length < limit && (nextPlace < places.length || nextStop < stops.length)) {
    const end = Math.min(choices.length + SAVED_PAGE, limit);
    const placeEnd = nextStop < stops.length ? Math.min(choices.length + SAVED_PAGE - 2, end) : end;
    while (choices.length < placeEnd && nextPlace < places.length) {
      const place = places[nextPlace++]!;
      // A stop snapshot may be stale. Use only a catalog match below.
      if (place.id.startsWith('stop:') || disputedPin(place) || !available(place)) continue;
      choices.push(place.id.startsWith('point:') ? { ...place, name: savedEndpointLabel(place.name) } : place);
    }
    while (choices.length < end && nextStop < stops.length) {
      const { current, line } = stops[nextStop++]!;
      if (!current) continue;
      const place = stopAsPlace(current, line);
      if (available(place)) choices.push(place);
    }
  }
  return choices;
}
