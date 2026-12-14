import type { Coordinate, Place } from '../domain/types';
import { disputedPin } from './branch-review';
import { readBundledPlaces } from './place-catalog';
import { PLACE_BOUNDS } from './place-coverage';
import type { SavedJourney } from './saved-travel';

type Endpoint = { label: string; coordinate: Coordinate };

/**
 * Older itineraries kept just two names and coordinates. Only an exact
 * match can recover the original listing and its civic warning. Never use a
 * nearby venue, a similar name or a replacement coordinate for a saved pin.
 */
function checkEndpoints(endpoints: Endpoint[]) {
  const conflicts = new Map<Endpoint, Place>();
  const byLatitude = new Map<number, Endpoint[]>();
  const [west, south, east, north] = PLACE_BOUNDS;
  for (const endpoint of endpoints) {
    const { latitude, longitude } = endpoint.coordinate;
    // Every pin in this package has float32 precision. Skip unrelated fixes,
    // map taps and address results before loading the business data.
    if (!endpoint.label || latitude < south || latitude > north || longitude < west || longitude > east ||
        Math.fround(latitude) !== latitude || Math.fround(longitude) !== longitude) continue;
    const matches = byLatitude.get(latitude) ?? [];
    matches.push(endpoint);
    byLatitude.set(latitude, matches);
  }
  if (!byLatitude.size) return conflicts;

  // One pass over raw latitudes for the whole list. Decode only records
  // sharing both coordinates, including different shops at the same pin.
  const catalog = readBundledPlaces();
  for (let row = 0; row < catalog.metadata.count; row++) {
    const matches = byLatitude.get(catalog.latitude(row));
    if (!matches) continue;
    for (const endpoint of matches) {
      if (catalog.longitude(row) !== endpoint.coordinate.longitude) continue;
      const place = catalog.at(row);
      if (place.name !== endpoint.label || !disputedPin(place, catalog.metadata.release)) continue;
      const detail = catalog.materialize(place.id);
      if (detail) conflicts.set(endpoint, detail);
    }
  }
  return conflicts;
}

export function disputedEndpoint(label: string, coordinate: Coordinate): Place | undefined {
  const endpoint = { label, coordinate };
  return checkEndpoints([endpoint]).get(endpoint);
}

export function savedJourneyRows(journeys: readonly SavedJourney[]) {
  const rows = journeys.map(journey => ({
    journey,
    origin: { label: journey.originLabel, coordinate: journey.query.from },
    destination: { label: journey.destinationLabel, coordinate: journey.query.to },
  }));
  const conflicts = checkEndpoints(rows.flatMap(row => [row.origin, row.destination]));
  return rows.map(({ journey, origin, destination }) => ({
    journey, origin: conflicts.get(origin), destination: conflicts.get(destination),
  }));
}
