import type { NavigationSnapshot } from '../../domain/navigation';
import type { Coordinate, RouteLeg, RoutePlan, RouteStop, Stop } from '../../domain/types';
import { distanceMeters, validCoordinate } from '../../services/geo';
import { matchJourneyLine } from '../../services/transit-stop-matching';
import { toCoordinate, toMapCoordinate } from '../map/coordinates';
import type { MapMarker, TransitMapGeometry } from '../map/MapCanvas.types';
import { sessionPlan } from './transit-follow';

/** No line between the end of one leg and the start of the next. A missing transfer stays a gap. */
export function transitMapGeometry(legs: readonly RouteLeg[]): TransitMapGeometry | null {
  const traces = legs.filter(leg => leg.geometry.length >= 2 && leg.geometry.every(validCoordinate));
  if (!traces.length) return null;
  return {
    type: 'MultiLineString',
    coordinates: traces.map(leg => leg.geometry.map(toMapCoordinate)),
    walking: traces.map(leg => !leg.transitLeg && leg.mode === 'walk'),
  };
}

interface BoardingMarker extends MapMarker {
  kind: 'boarding';
  /** Null means the tap can only reveal this leg of the selected itinerary. */
  stop: Stop | null;
  legIndex: number;
  line?: string;
  label: string;
}

function matoFeed(id?: string) {
  return id && /^mato:([\w.-]+):[\w.-]+$/.exec(id)?.[1];
}

/** An SFM boarding can be part of a MATO plan without any GTT identity.
 * Require a consistent feed and trace before putting it on the map. This
 * never joins the station to a board by name or by proximity. */
function itineraryMarker(leg: RouteLeg, legIndex: number): BoardingMarker | null {
  const { fromStop, tripId, line } = leg;
  const feed = matoFeed(fromStop?.id);
  if (!feed || /^(gtt|unmatched)$/i.test(feed) || matoFeed(tripId) !== feed) return null;
  const coordinate = fromStop?.coordinate;
  const start = leg.geometry[0];
  if (!coordinate || !validCoordinate(coordinate) || !start || !validCoordinate(start) || distanceMeters(start, coordinate) > 100) return null;
  if (!line || !/^[A-Za-z0-9][A-Za-z0-9/+.~-]{0,5}$/.test(line)) return null;
  return {
    id: `boarding:${tripId}:${fromStop.id}:${legIndex}:${line}`, kind: 'boarding',
    coordinate: toMapCoordinate(coordinate), label: line, legIndex, stop: null,
  };
}

/** Only actual boardings open departure boards. A change of line on the same vehicle is not one. */
export function boardingMarkers(plan: RoutePlan, match: (stop: RouteStop | undefined) => Stop | null): BoardingMarker[] {
  const pins: BoardingMarker[] = [];
  for (const [legIndex, leg] of plan.legs.entries()) {
    if (!leg.transitLeg || leg.interlineWithPreviousLeg || leg.timingStatus === 'cancelled') continue;
    const stop = match(leg.fromStop);
    if (!stop) {
      const marker = itineraryMarker(leg, legIndex);
      if (marker && !pins.some(pin => plan.legs[pin.legIndex]?.fromStop?.id === leg.fromStop?.id)) pins.push(marker);
      continue;
    }
    if (pins.some(pin => pin.stop?.id === stop.id)) continue;
    // Keep an entire short public line number on the pin. Never truncate a long name into a different line.
    const line = matchJourneyLine(stop, leg.line);
    const label = line && line.length <= 6 ? line : 'GTT';
    pins.push({ id: `boarding:${stop.id}:${line ?? ''}`, kind: 'boarding', label, coordinate: toMapCoordinate(stop.coordinate), stop, line, legIndex });
  }
  return pins;
}

function segment(snapshot: NavigationSnapshot, startedPlan: RoutePlan | null) {
  const transit = snapshot.transit;
  const plan = sessionPlan(snapshot, startedPlan);
  if (!transit || !plan || transit.phase === 'complete' || !['navigating', 'location-degraded'].includes(snapshot.status)) return null;
  const indices = transit.sourceLegIndices?.length ? transit.sourceLegIndices : [transit.legIndex];
  const first = plan.legs[indices[0]!];
  const last = plan.legs[indices.at(-1)!];
  if (!first || !last) return null;
  return { plan, indices, first, last, phase: transit.phase };
}

/** The next physical target. A same-vehicle continuation uses the last alighting stop. */
export function transitTarget(snapshot: NavigationSnapshot, startedPlan: RoutePlan | null): MapMarker | null {
  const current = segment(snapshot, startedPlan);
  if (!current) return null;
  const { plan, indices, first, last, phase } = current;
  const boarding = phase === 'board';
  const riding = phase === 'ride' || phase === 'alight';
  const finalWalk = phase === 'walk' && last === plan.legs.at(-1);
  const stop = boarding ? first.fromStop : last.toStop;
  const endpoint = boarding ? first.geometry[0] : last.geometry.at(-1);
  const coordinate = stop?.coordinate ?? (finalWalk ? snapshot.destination : undefined) ?? endpoint;
  if (!coordinate || !validCoordinate(coordinate)) return null;
  const name = stop?.name ?? (boarding ? first.from : last.to);
  const label = boarding ? `Sali a ${name}` : riding ? `Discesa · ${name}` : name;
  return {
    id: `journey:${indices[0]}:${boarding ? 'board' : 'end'}`,
    coordinate: toMapCoordinate(coordinate), kind: finalWalk ? 'place' : 'stop', label,
  };
}

/** While waiting, show the boarding stop at street scale. Aboard, show the ride to the exit.
 * Endpoints can frame a transfer even when MATO supplies no walking trace.
 */
export function transitLegBounds(snapshot: NavigationSnapshot, startedPlan: RoutePlan | null): [number, number, number, number] | null {
  const current = segment(snapshot, startedPlan);
  if (!current) return null;
  const target = transitTarget(snapshot, current.plan);
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  function include(point?: Coordinate) {
    if (!point || !validCoordinate(point)) return;
    west = Math.min(west, point.longitude); east = Math.max(east, point.longitude);
    south = Math.min(south, point.latitude); north = Math.max(north, point.latitude);
  }
  if (target) include(toCoordinate(target.coordinate));
  if (current.phase !== 'board') {
    for (const index of current.indices) {
      const leg = current.plan.legs[index];
      if (!leg) continue;
      include(leg.fromStop?.coordinate); include(leg.toStop?.coordinate);
      for (const point of leg.geometry) include(point);
    }
  }
  const pad = 0.0004;
  return Number.isFinite(west) ? [west - pad, south - pad, east + pad, north + pad] : null;
}
