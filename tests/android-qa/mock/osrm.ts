import { bearing, distanceMeters, encodePolyline, type Coordinate } from './time';

/**
 * An OSRM v5 `route` answer between any two points: an L-shaped path (east–west, then north–south)
 * with depart, turn and arrive maneuvers on fixed test street names. It carries every field that
 * Ferrostar's OSRM parser requires (step geometry, bearings, intersections) as well as the fields
 * the JavaScript preview reads. Geometry follows the request: geojson, polyline (5) or polyline6.
 */
const PROFILES: Record<string, { mode: string; speed: number }> = {
  'routed-foot': { mode: 'walking', speed: 1.25 },
  'routed-bike': { mode: 'cycling', speed: 4.2 },
  'routed-car': { mode: 'driving', speed: 8.3 },
};
export const OSRM_PROFILES = Object.keys(PROFILES);
type Geometry = 'geojson' | 'polyline' | 'polyline6';

function interpolate(a: Coordinate, b: Coordinate, spacing = 40): Coordinate[] {
  const count = Math.min(200, Math.max(1, Math.ceil(distanceMeters(a, b) / spacing)));
  return Array.from({ length: count + 1 }, (_, index) => ({
    latitude: Number((a.latitude + (b.latitude - a.latitude) * index / count).toFixed(6)),
    longitude: Number((a.longitude + (b.longitude - a.longitude) * index / count).toFixed(6)),
  }));
}
function modifier(before: number, after: number): string {
  const turn = (after - before + 360) % 360;
  if (turn < 20 || turn > 340) return 'straight';
  if (turn < 60) return 'slight right';
  if (turn < 140) return 'right';
  if (turn <= 180) return 'sharp right';
  if (turn < 220) return 'sharp left';
  if (turn < 300) return 'left';
  return 'slight left';
}
const lonLat = (point: Coordinate): [number, number] => [point.longitude, point.latitude];
const length = (points: readonly Coordinate[]) => points.slice(1).reduce((sum, point, index) => sum + distanceMeters(points[index]!, point), 0);
const round = (value: number) => Math.round(value * 10) / 10;

export function osrmRoute(profile: string, from: Coordinate, to: Coordinate, geometry: Geometry) {
  const { mode, speed } = PROFILES[profile] ?? PROFILES['routed-foot']!;
  const encode = (points: readonly Coordinate[]) => geometry === 'geojson'
    ? { type: 'LineString', coordinates: points.map(lonLat) }
    : encodePolyline(points, geometry === 'polyline6' ? 6 : 5);
  const corner = { latitude: from.latitude, longitude: to.longitude };
  // Two named segments when the corner is distinct from both ends, otherwise one straight street.
  const legs = distanceMeters(from, corner) > 5 && distanceMeters(corner, to) > 5
    ? [{ name: to.longitude >= from.longitude ? 'Via di prova Est' : 'Via di prova Ovest', points: interpolate(from, corner) },
      { name: to.latitude >= from.latitude ? 'Corso di prova Nord' : 'Corso di prova Sud', points: interpolate(corner, to) }]
    : [{ name: 'Via di prova', points: interpolate(from, to) }];
  let previousBearing = 0;
  const steps: Record<string, unknown>[] = legs.map((segment, index) => {
    const start = segment.points[0]!;
    const after = bearing(start, segment.points[1] ?? start);
    const distance = round(length(segment.points));
    const maneuver = index === 0
      ? { location: lonLat(start), bearing_before: 0, bearing_after: after, type: 'depart' }
      : { location: lonLat(start), bearing_before: previousBearing, bearing_after: after, type: 'turn', modifier: modifier(previousBearing, after) };
    const intersections = [index === 0
      ? { location: lonLat(start), bearings: [after], entry: [true], out: 0 }
      : { location: lonLat(start), bearings: [(previousBearing + 180) % 360, after], entry: [false, true], in: 0, out: 1 }];
    previousBearing = bearing(segment.points.at(-2) ?? start, segment.points.at(-1)!);
    return { geometry: encode(segment.points), maneuver, mode, driving_side: 'right', name: segment.name, intersections,
      weight: round(distance / speed), duration: round(distance / speed), distance };
  });
  steps.push({
    geometry: encode([to, to]), mode, driving_side: 'right', name: legs.at(-1)!.name, weight: 0, duration: 0, distance: 0,
    maneuver: { location: lonLat(to), bearing_before: previousBearing, bearing_after: 0, type: 'arrive' },
    intersections: [{ location: lonLat(to), bearings: [(previousBearing + 180) % 360], entry: [true], in: 0 }],
  });
  const points = legs.flatMap((segment, index) => index ? segment.points.slice(1) : segment.points);
  const distance = round(length(points)); const duration = round(distance / speed);
  return {
    code: 'Ok',
    routes: [{ geometry: encode(points), legs: [{ steps, summary: legs.map(segment => segment.name).join(', '), weight: duration, duration, distance }],
      weight_name: 'routability', weight: duration, duration, distance }],
    waypoints: [{ hint: '', distance: 0, name: legs[0]!.name, location: lonLat(from) }, { hint: '', distance: 0, name: legs.at(-1)!.name, location: lonLat(to) }],
  };
}

/** `/<profile>/route/v1/<osrm profile>/<lon>,<lat>;<lon>,<lat>`; undefined when not a route request. */
export function parseRoutePath(path: string): { profile: string; from: Coordinate; to: Coordinate } | undefined {
  const match = /^\/(routed-(?:foot|bike|car))\/route\/v1\/[a-z]+\/(-?[\d.]+),(-?[\d.]+);(-?[\d.]+),(-?[\d.]+)$/.exec(path);
  if (!match) return undefined;
  const [fromLon, fromLat, toLon, toLat] = match.slice(2).map(Number) as [number, number, number, number];
  if (![fromLon, fromLat, toLon, toLat].every(Number.isFinite) || Math.abs(fromLat) > 90 || Math.abs(toLat) > 90 || Math.abs(fromLon) > 180 || Math.abs(toLon) > 180) return undefined;
  return { profile: match[1]!, from: { latitude: fromLat, longitude: fromLon }, to: { latitude: toLat, longitude: toLon } };
}
