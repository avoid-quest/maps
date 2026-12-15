import car from './routes/car.json';
import bicycle from './routes/bicycle.json';
import walk from './routes/walk.json';
import { distanceMeters, encodePolyline, type Coordinate } from '../mock/time';

/**
 * The public FOSSGIS answers recorded for the GPS traces, served by the QA mock when a request
 * starts and ends at a trace's endpoints, so emulator replays follow the same road as the trace
 * without contacting the public router. Other requests (a reroute from elsewhere) get the mock's
 * synthetic route.
 */
const RECORDED = { 'routed-car': car, 'routed-bike': bicycle, 'routed-foot': walk } as const;
const MATCH_METERS = 40;

type Geometry = 'geojson' | 'polyline' | 'polyline6';
const point = ([longitude, latitude]: readonly number[]): Coordinate => ({ latitude: latitude!, longitude: longitude! });

export function recordedRoute(profile: string, from: Coordinate, to: Coordinate, geometry: Geometry) {
  const fixture = RECORDED[profile as keyof typeof RECORDED];
  if (!fixture) return undefined;
  const origin = point(fixture.waypoints[0]!.location);
  const destination = point(fixture.request.destination);
  const end = point(fixture.waypoints.at(-1)!.location);
  if (distanceMeters(from, origin) > MATCH_METERS || Math.min(distanceMeters(to, destination), distanceMeters(to, end)) > MATCH_METERS) return undefined;
  const encode = (coordinates: readonly (readonly number[])[]) => geometry === 'geojson'
    ? { type: 'LineString', coordinates }
    : encodePolyline(coordinates.map(point), geometry === 'polyline6' ? 6 : 5);
  const route = fixture.routes[0]!;
  return {
    code: 'Ok',
    routes: [{
      ...route, geometry: encode(route.geometry.coordinates),
      legs: route.legs.map(leg => ({
        ...leg,
        steps: leg.steps.map(step => {
          const after = 'bearing_after' in step.maneuver ? step.maneuver.bearing_after : 0;
          return {
            ...step, geometry: encode(step.geometry.coordinates), weight: step.duration,
            // The fixtures keep only what guidance reads; the parser also expects one intersection.
            intersections: [{ location: step.maneuver.location, bearings: [after], entry: [true], out: 0 }],
          };
        }),
      })),
    }],
    waypoints: fixture.waypoints.map(waypoint => ({ hint: '', distance: 0, name: waypoint.name, location: waypoint.location })),
  };
}
