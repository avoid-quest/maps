import type { Stop } from '../../domain/types';
import { stopTitle } from '../../services/transit-search';
import type { RailPilotStation } from '../../services/transitous-stations';
import { LABELS, modeForRouteType } from '../../transit-data/board-model';
import { lineDestinations, lineType } from '../../transit-data/stop-catalog';
import { transitModeFromLineName } from '../../ui/transit-line';
import { distanceFrom, type DistanceReference } from '../map/distance-reference';
import { boardModeBadge } from './provider-board';

export { stopTitle };

/** A stop served only by the metro: GTT publishes no metro realtime, so its board is timetable-only. */
export function metroOnlyStop(stop: Pick<Stop, 'lines'>): boolean {
  return stop.lines.length > 0 && stop.lines.every(line => transitModeFromLineName(line) === 'metro');
}

/** Trasporti row subtitle: public code, lines, and the metro's missing realtime in words. */
export function nearbyStopSubtitle(stop: Pick<Stop, 'code' | 'lines'>): string {
  const lines = stop.lines.slice(0, 6).join(', ') || 'GTT';
  const rest = stop.lines.length > 6 ? ` +${stop.lines.length - 6}` : '';
  return `Fermata ${stop.code} · ${lines}${rest}${metroOnlyStop(stop) ? ` · ${LABELS.metroScheduledOnly}` : ''}`;
}

/** Give both sides of a stop a direction clue, without presenting a specific scheduled trip. */
export function stopDescription(stop: Stop, line?: string) {
  const example = line ?? stop.lines[0];
  const destinations = example ? lineDestinations(stop, example) : [];
  const direction = destinations.map(name => name.replace(/^METRO /, '').replace(/,\s*$/, '')).join(' / ');
  const subtitle = line && direction
    ? `Fermata ${stop.code} · verso ${direction}${metroOnlyStop(stop) ? ' · solo orari programmati' : ''}`
    : nearbyStopSubtitle(stop);
  const detail = !line && direction && !metroOnlyStop(stop) ? `${example} → ${direction}` : undefined;
  const mode = example ? boardModeBadge(modeForRouteType(lineType(example))) ?? transitModeFromLineName(example) : undefined;
  return { title: stopTitle(stop), subtitle, detail, mode };
}

/** A station and a GTT stop compete by the same reference that appears beside the row. */
export function nearbyRows(stops: Stop[], stations: RailPilotStation[], reference: DistanceReference) {
  return [
    ...stops.map(stop => ({ key: `stop:${stop.id}`, stop, distance: distanceFrom(reference, stop.coordinate) })),
    ...stations.map(station => ({ key: `rail:${station.key}`, station, distance: distanceFrom(reference, station.coordinate) })),
  ].sort((a, b) => a.distance.meters - b.distance.meters);
}
