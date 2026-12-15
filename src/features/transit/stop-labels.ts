import type { Stop } from '../../domain/types';
import { stopTitle } from '../../services/transit-search';
import type { RailPilotStation } from '../../services/transitous-stations';
import { distanceFrom, type DistanceReference } from '../map/distance-reference';

export { stopTitle };

/** Trasporti row subtitle: public code and the lines MATO lists for the stop. */
export function nearbyStopSubtitle(stop: Pick<Stop, 'code' | 'lines'>, line?: string): string {
  const lines = line ? `linea ${line}` : stop.lines.slice(0, 6).join(', ');
  const rest = !line && stop.lines.length > 6 ? ` +${stop.lines.length - 6}` : '';
  return [stop.code ? `Fermata ${stop.code}` : 'Fermata', lines + rest].filter(Boolean).join(' · ');
}

export function stopDescription(stop: Stop, line?: string) {
  return { title: stopTitle(stop), subtitle: nearbyStopSubtitle(stop, line), mode: stop.mode };
}

/** A station and a stop compete by the same reference that appears beside the row. */
export function nearbyRows(stops: Stop[], stations: RailPilotStation[], reference: DistanceReference) {
  return [
    ...stops.map(stop => ({ key: `stop:${stop.id}`, stop, distance: distanceFrom(reference, stop.coordinate) })),
    ...stations.map(station => ({ key: `rail:${station.key}`, station, distance: distanceFrom(reference, station.coordinate) })),
  ].sort((a, b) => a.distance.meters - b.distance.meters);
}
