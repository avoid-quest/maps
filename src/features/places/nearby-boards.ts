import type { Place, Stop } from '../../domain/types';
import { distanceMeters, normalize } from '../../services/geo';
import { nearestRailPilotStations } from '../../services/transitous-stations';
import { boardingLabel } from '../map/map-selection';
import { nearbyStopSubtitle, stopTitle } from '../transit/stop-labels';

const stationName = (name: string) => normalize(name).replace(/^stazione (?:di )?/, '').replace(/^metro /, '').replace(/^torino /, '').replace(/ fs$/, '');

/** Whether a selected place is a transport label worth asking MATO about. */
export const wantsNearbyBoards = (place: Place) => !!boardingLabel(place) && !place.id.startsWith('rail:');

/** A nearby platform is a choice, never an assertion that two providers mean the same stop. */
export function nearbyBoards(place: Place, stops: readonly Stop[]) {
  const { coordinate, category } = place;
  const rail = category === 'station' || category === 'halt';
  const metro = category === 'subway' || category === 'subway_entrance';
  if (!wantsNearbyBoards(place)) return null;
  // The mapped concourse and Transitous point for Porta Susa are about 300 m apart.
  // Only offer a verified station with the same name, and show its own distance.
  const station = rail ? nearestRailPilotStations(coordinate, { radiusMeters: 500 })
    .find(candidate => stationName(candidate.name) === stationName(place.name)) : undefined;
  const near = (meters: number) => stops.filter(stop => distanceMeters(coordinate, stop.coordinate) <= meters);
  const named = rail || metro ? [] : near(100).filter(stop => stationName(stopTitle(stop)) === stationName(place.name));
  // Some entrances are over 250 m from the mapped platform. Rank all plausible platforms before truncating.
  const choices = named.length ? named : near(metro ? 300 : 200);
  const sorted = [...choices].sort((a, b) => {
    const rank = (stop: Stop) => !metro ? 0 : stop.mode !== 'metro' ? 2 : stationName(stopTitle(stop)) === stationName(place.name).replace(/ [a-z]$/, '') ? 0 : 1;
    return rank(a) - rank(b) || distanceMeters(coordinate, a.coordinate) - distanceMeters(coordinate, b.coordinate);
  });
  if (!station && !sorted.length) return null;
  return {
    station,
    stops: sorted.slice(0, station ? 2 : 3).map(stop => ({
      stop, distanceMeters: distanceMeters(coordinate, stop.coordinate),
      title: stop.code ? `${stop.code} · ${stopTitle(stop)}` : stopTitle(stop), subtitle: nearbyStopSubtitle(stop),
    })),
  };
}
