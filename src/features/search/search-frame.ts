import type { Place } from '../../domain/types';
import { italianTown } from '../../services/italian-towns';
import { OSM_SOURCE } from '../../services/osm-source';
import { normalizeAddress } from '../../services/street-index-language';

/** An exact, local civic, named street or town already answers where to look.
 * Leave fuzzy, far-away and ambiguous matches to the combined ranking. */
export function canFrameLocalResult(query: string, place?: Place) {
  if (place?.kind === 'area' && place.id.startsWith('geonames:')) {
    const town = italianTown(normalizeAddress(query));
    return !!town && 'geonames:' + town[3] === place.id;
  }
  return !!place && place.source === OSM_SOURCE &&
    (place.kind === 'address' || place.kind === 'street' || place.kind === 'area') &&
    place.distanceMeters !== undefined && place.distanceMeters <= 15_000 &&
    normalizeAddress(place.name) === normalizeAddress(query);
}

/**
 * Framing intent for search results. Submitting a search or choosing a category requests one frame;
 * editing or clearing the query cancels it; only the search run that started after the request can
 * settle it, so the map never frames results from before the submission. Revisions only grow, so a consumed frame is never replayed.
 */
export interface SearchFrameState { lastRevision: number; pending: { revision: number; settled: boolean } | null }
export type SearchFrameAction = { type: 'request' } | { type: 'showCurrent' } | { type: 'cancel' } | { type: 'settled'; revision: number };

export const initialSearchFrame: SearchFrameState = { lastRevision: 0, pending: null };

export function searchFrameReducer(state: SearchFrameState, action: SearchFrameAction): SearchFrameState {
  switch (action.type) {
    case 'request':
    case 'showCurrent': {
      const revision = state.lastRevision + 1;
      return { lastRevision: revision, pending: { revision, settled: action.type === 'showCurrent' } };
    }
    case 'cancel':
      return state.pending ? { ...state, pending: null } : state;
    case 'settled':
      return state.pending && state.pending.revision === action.revision && !state.pending.settled
        ? { ...state, pending: { ...state.pending, settled: true } } : state;
  }
}
