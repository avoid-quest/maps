import type { RouteStop, Stop } from '../domain/types';
import { catalogStops, subscribeCatalog } from '../transit-data/stop-catalog';
import { distanceMeters, validCoordinate } from './geo';

type Platform = Pick<Stop, 'id' | 'code' | 'coordinate'>;

/** Match the exact boarding point across timetable versions, including any reused IDs. */
export function samePlatform(a: Platform, b: Platform) {
  return a.id === b.id && a.code === b.code &&
    a.coordinate.latitude === b.coordinate.latitude && a.coordinate.longitude === b.coordinate.longitude;
}

/** Only narrow a GTT board to a unique published line. Suffixes like 13+ and 58/ matter. */
export function matchJourneyLine(stop: Stop, line?: string): string | undefined {
  const key = line?.trim().toUpperCase();
  if (!key) return undefined;
  const matching = stop.lines.filter(name => name.toUpperCase() === key);
  return matching.length === 1 ? matching[0] : undefined;
}

/** Match provider identity first; proximity only verifies that identity. */
export function createJourneyStopMatcher(stops: readonly Stop[]) {
  const byCode = new Map<string, Stop | null>();
  for (const stop of stops) byCode.set(stop.code, byCode.has(stop.code) ? null : stop);
  return (routeStop: RouteStop | undefined): Stop | null => {
    if (!routeStop) return null;
    const identity = /^mato:gtt:([0-9]+)$/.exec(routeStop.id);
    const code = identity?.[1];
    // JavaScript's $ also matches before a final newline; require the whole supplied ID.
    if (identity?.[0] !== routeStop.id || code === undefined || code !== routeStop.code) return null;
    const stop = byCode.get(code);
    if (!stop?.coordinate || !routeStop.coordinate || !validCoordinate(stop.coordinate) || !validCoordinate(routeStop.coordinate)) return null;
    return distanceMeters(stop.coordinate, routeStop.coordinate) <= 10 ? stop : null;
  };
}

let matcher: ReturnType<typeof createJourneyStopMatcher> | undefined;
subscribeCatalog(() => { matcher = undefined; });
export function matchJourneyStop(routeStop: RouteStop | undefined): Stop | null {
  if (!routeStop) return null;
  matcher ??= createJourneyStopMatcher(catalogStops());
  return matcher(routeStop);
}
