import type { Coordinate, Place, SearchResult } from '../../domain/types';
import { disputedPin, sameReviewedBranch } from '../../services/branch-review';
import { distanceMeters, normalize } from '../../services/geo';
import { asksForCivic, couldBeShortAddress, matchesCivic } from '../../services/place-index';
import { isCivic, normalizeAddress, type QueryPlan } from '../../services/search-language';

function matchesField(field: string | null | undefined, tokens: string[]) {
  if (!field || typeof field !== 'string') return false;
  const words = normalizeAddress(field).split(' ');
  return words.some((_, start) => tokens.every((token, offset) => {
    const word = words[start + offset];
    return offset < tokens.length - 1 || isCivic(token) ? word === token : word?.startsWith(token);
  }));
}

/**
 * Add only explicit, matching saves to the results shown on this device. This runs downstream
 * of the provider request, so no saved label, address or coordinate can become a request input.
 */
export function includeSavedPlaces(
  result: SearchResult, saved: readonly Place[], plan: QueryPlan, center: Coordinate,
): SearchResult {
  const { tokens, normalized } = plan;
  if (!saved.length || normalized.length < 2 || plan.onlyTransit || plan.onlyRail || plan.categoryTerms.length) return result;
  // Proximity has priority over the order in which the user saved branches.
  if (plan.nearbyName !== undefined && result.places.length) return result;
  const matches: Place[] = [];
  const civic = asksForCivic(plan);
  const short = couldBeShortAddress(plan);
  const first = result.places[0];
  const atAddress = (place: Place) => civic ? matchesCivic(place, plan) :
    matchesField(place.kind === 'address' ? place.name : place.address, tokens);
  // “Roma 20” may be a name, but a saved brand must not displace literal street matches.
  const shortWithAddress = short && !!first && atAddress(first);
  for (const place of saved) {
    // The current catalogue wins over an older snapshot of the same record.
    const current = result.places.find(item => item.id === place.id || sameReviewedBranch(item, place));
    if (!current && disputedPin(place)) continue;
    const candidate = current ?? place;
    if (result.coverage.radiusMeters !== null && distanceMeters(center, candidate.coordinate) > result.coverage.radiusMeters) continue;
    if (civic || shortWithAddress) {
      if (!atAddress(candidate)) continue;
    } else if (!matchesField(candidate.name, tokens) && !((short || plan.street === 0) && atAddress(candidate))) continue;
    matches.push(current ?? { ...place, distanceMeters: distanceMeters(center, place.coordinate) });
    if (matches.length === 3) break;
  }
  if (!matches.length) return result;
  // A saved business on Via Po should not push the requested civic address down.
  const keepFirst = first && (civic ? first.kind === 'address' && atAddress(first) :
    shortWithAddress ||
    (plan.street === 0 && (first.kind === 'address' || first.kind === 'street')) ||
    (first.kind === 'area' && plan.locality) ||
    first.id.startsWith('rail:') || normalize(first.name) === normalized);
  const candidates = keepFirst ? [first, ...matches, ...result.places.slice(1)] : [...matches, ...result.places];
  const unique = new Map<string, Place>();
  for (const place of candidates) if (!unique.has(place.id)) unique.set(place.id, place);
  return {
    ...result,
    places: [...unique.values()].slice(0, result.resultLimit),
    truncated: result.truncated || unique.size > result.resultLimit,
  };
}
