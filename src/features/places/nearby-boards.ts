import type { Place, Stop } from '../../domain/types';
import { distanceMeters, normalize } from '../../services/geo';
import { getNearbyStops } from '../../services/transit';
import { nearbyNamedStops } from '../../services/transit-search';
import { nearestRailPilotStations } from '../../services/transitous-stations';
import { lineType } from '../../transit-data/stop-catalog';
import { boardingLabel } from '../map/map-selection';
import { metroOnlyStop, stopDescription, stopTitle } from '../transit/stop-labels';

const stationName = (name: string) => normalize(name).replace(/^stazione (?:di )?/, '').replace(/^metro /, '').replace(/^torino /, '').replace(/ fs$/, '');

/** A nearby platform is a choice, never an assertion that two providers mean the same stop. */
export function nearbyBoards(place: Place) {
  const { coordinate, category } = place;
  const rail = category === 'station' || category === 'halt';
  const metro = category === 'subway' || category === 'subway_entrance';
  if (!boardingLabel(place) || place.id.startsWith('rail:')) return null;

  // The mapped concourse and Transitous point for Porta Susa are about 300 m apart.
  // Only offer a verified station with the same name, and show its own distance.
  const station = rail ? nearestRailPilotStations(coordinate, { radiusMeters: 500 })
    .find(candidate => stationName(candidate.name) === stationName(place.name)) : undefined;
  const named = rail || metro ? [] : nearbyNamedStops(place.name, coordinate).filter(stop => stop.lines.length);
  // Some entrances are over 250 m from the mapped platform, with more than
  // 18 bus stops in between. Rank all plausible platforms before truncating.
  const choices = named.length ? named : getNearbyStops(coordinate, { radiusMeters: metro ? 300 : 200, limit: metro ? Infinity : 3 });
  if (metro) {
    const entrance = stationName(place.name).replace(/ [a-z]$/, '');
    const rank = (stop: Stop) => !metroOnlyStop(stop) ? 2 : stationName(stopTitle(stop)) === entrance ? 0 : 1;
    choices.sort((a, b) => rank(a) - rank(b));
  }
  if (!station && !choices.length) return null;
  const stops = choices.slice(0, station ? 2 : 3).map(stop => ({
    stop, distanceMeters: distanceMeters(coordinate, stop.coordinate), ...boardingHint(stop, category),
  }));
  return { station, stops };
}

/** Prefer a line of the tapped mode for the direction hint. The board still opens on all lines. */
function boardingHint(stop: Stop, category: Place['category']) {
  const requested = category === 'tram_stop' ? 0 : category === 'bus_stop' ? 3 : undefined;
  const example = requested === undefined ? undefined : stop.lines.find(line => lineType(line) === requested);
  const lines = example ? [example, ...stop.lines.filter(line => line !== example)] : stop.lines;
  const { title, detail } = stopDescription({ ...stop, lines });
  const subtitle = metroOnlyStop(stop) ? `${lines.join(', ')} · Solo orari programmati`
    : detail ? detail + (lines.length > 1 ? ` · +${lines.length - 1} ${lines.length === 2 ? 'linea' : 'linee'}` : '') : lines.join(', ');
  return { title: `${stop.code} · ${title}`, subtitle };
}
