import type { CalendarException, CalendarRow, ServiceDate } from './calendar';
import { decodeVector, type PackageManifest, type TimetablePackage } from './package-format';

export interface DatasetMeta {
  packageHash: string;
  feedVersion: string;
  validFrom: ServiceDate;
  validTo: ServiceDate;
  /** Longest trip duration in seconds; bounds the start-time window of a query. */
  maxTripSeconds: number;
  /** Latest event of any trip, in seconds after a service day's origin (above 86,400 for overnight service). */
  maxEventSeconds: number;
  source: 'bundled' | 'downloaded';
  manifest: PackageManifest;
}
export interface RouteInfo { routeId: string; agencyId: string; routeType: number; shortName: string; longName: string }
export interface StopInfo { stopId: string; code: string; name: string; lat: number; lon: number; parentStation: string; locationType: number }
/** One visit of a stop pattern to a stop; repeated visits keep separate positions. */
export interface StopVisit { patternId: number; position: number; stopSequence: number }
export interface PatternInfo { patternId: number; stopIds: string[]; sequences: number[]; codes: number[] | null }
/** Trips sharing one pattern and destination, in first-trip ID order for deterministic tie breaks. */
export interface BoardingPattern { routeId: string; direction: number; headsign: string; trips: number; stopIds: string[] }
export interface TripInfo {
  tripId: string; routeId: string; serviceId: string; patternId: number; vectorId: number;
  start: number; headsign: string; direction: number; shapeId: string;
  /** First-stop departure (GTFS seconds); differs from `start` (first arrival) when the first stop has a dwell. */
  firstDeparture: number;
  frequency?: { start: number; end: number; headway: number; exactTimes: boolean }[];
}
export interface TimingVector { arrivals: number[]; departures: number[] }
/**
 * Schedule identity of a trip, stable when GTT re-issues trip IDs for unchanged trips:
 * route, direction, shape and first-departure time (GTFS seconds).
 */
export interface TripIdentity { routeId: string; direction: number; shapeId: string; start: number }
export const identityKey = (identity: TripIdentity) => `${identity.routeId}\u0000${identity.direction}\u0000${identity.shapeId}\u0000${identity.start}`;

/** Narrow indexed queries shared by the SQLite store and the in-memory (web/oracle) reader. */
export interface TimetableReader {
  readonly meta: DatasetMeta;
  routes(): Promise<Map<string, RouteInfo>>;
  agencies(): Promise<Map<string, string>>;
  stop(stopId: string): Promise<StopInfo | undefined>;
  stops(): Promise<StopInfo[]>;
  /** All served stops, including alighting-only visits, for disruption matching. */
  stopRoutes(): Promise<Map<string, string[]>>;
  /** Boardable visits only, for the stop and direction search index. */
  boardingPatterns(): Promise<BoardingPattern[]>;
  /** Latest possible service date per public line, counting only boardable visits. */
  boardingCalendarEnds(stopId: string): Promise<ReadonlyMap<string, ServiceDate>>;
  stopVisits(stopId: string): Promise<StopVisit[]>;
  patterns(ids: readonly number[]): Promise<Map<number, PatternInfo>>;
  /** Trips on the patterns/services whose start is within [minStart, maxStart], plus every frequency-based trip on them. */
  tripsForPatterns(patternIds: readonly number[], serviceIds: readonly string[], minStart: number, maxStart: number): Promise<TripInfo[]>;
  trips(tripIds: readonly string[]): Promise<Map<string, TripInfo>>;
  /** Local trips with any of these identities (several per identity when services differ). */
  tripsByIdentity(identities: readonly TripIdentity[]): Promise<TripInfo[]>;
  vectors(ids: readonly number[]): Promise<Map<number, TimingVector>>;
  calendar(dates: readonly ServiceDate[]): Promise<{ rows: CalendarRow[]; exceptions: CalendarException[] }>;
}

// The final departure is the sum of all arrival increments plus only the final dwell.
const durations = (pkg: TimetablePackage) => pkg.vectors.map(([steps, dwell]) =>
  steps.reduce((total, step) => total + step, 0) + (dwell?.at(-1) ?? 0));
export function maxTripSeconds(pkg: TimetablePackage, spans = durations(pkg)): number {
  return spans.reduce((max, span) => Math.max(max, span), 0);
}

export function maxEventSeconds(pkg: TimetablePackage, spans = durations(pkg)): number {
  let max = 0;
  pkg.trips.start.forEach((start, index) => { max = Math.max(max, start + spans[pkg.trips.vector[index]!]!); });
  for (const [trip, , end] of pkg.frequencies) max = Math.max(max, end + spans[pkg.trips.vector[trip]!]!);
  return max;
}

/** Dataset metadata derived from a validated package and its manifest. */
export function datasetMeta(pkg: TimetablePackage, manifest: PackageManifest, source: DatasetMeta['source']): DatasetMeta {
  return { packageHash: manifest.package_hash, feedVersion: pkg.feed.feed_version, validFrom: pkg.feed.valid_from, validTo: pkg.feed.valid_to,
    ...((spans) => ({ maxTripSeconds: maxTripSeconds(pkg, spans), maxEventSeconds: maxEventSeconds(pkg, spans) }))(durations(pkg)), source, manifest };
}

/** Package-backed reader: used on web, in tests, and as the oracle for candidate-database validation. */
export function createMemoryReader(pkg: TimetablePackage, meta: DatasetMeta): TimetableReader {
  const routes = new Map(pkg.routes.map(([routeId, agencyId, routeType, shortName, longName]) => [routeId, { routeId, agencyId, routeType, shortName, longName }]));
  const stops = pkg.stops.map(([stopId, code, name, lat, lon, parentStation, locationType]): StopInfo => ({ stopId, code, name, lat, lon, parentStation, locationType }));
  const stopIndex = new Map(stops.map(stop => [stop.stopId, stop]));
  const visits = new Map<string, StopVisit[]>();
  pkg.patterns.forEach(([refs, sequences], patternId) => refs.forEach((ref, position) => {
    const stopId = pkg.stops[ref]![0];
    const list = visits.get(stopId) ?? []; list.push({ patternId, position, stopSequence: sequences[position]! }); visits.set(stopId, list);
  }));
  const frequencies = new Map<number, NonNullable<TripInfo['frequency']>>();
  for (const [trip, start, end, headway, exact] of pkg.frequencies) {
    const list = frequencies.get(trip) ?? []; list.push({ start, end, headway, exactTimes: exact === 1 }); frequencies.set(trip, list);
  }
  const t = pkg.trips;
  const trip = (index: number): TripInfo => ({
    tripId: t.trip_id[index]!, routeId: pkg.routes[t.route[index]!]![0], serviceId: pkg.services[t.service[index]!]![0],
    patternId: t.pattern[index]!, vectorId: t.vector[index]!, start: t.start[index]!, headsign: pkg.headsigns[t.headsign[index]!]!,
    direction: t.direction[index]!, shapeId: pkg.shapes[t.shape[index]!]!, firstDeparture: t.start[index]! + (pkg.vectors[t.vector[index]!]![1]?.[0] ?? 0), ...(frequencies.has(index) ? { frequency: frequencies.get(index)! } : {}),
  });
  const byPattern = new Map<number, number[]>();
  t.pattern.forEach((pattern, index) => { const list = byPattern.get(pattern) ?? []; list.push(index); byPattern.set(pattern, list); });
  const tripIndex = new Map(t.trip_id.map((id, index) => [id, index]));
  // The native import oracle never requests live identities or a citywide list of lines.
  // Build these indexes only for readers that actually use them.
  let byIdentity: Map<string, number[]> | undefined;
  let calendarEnds: ServiceDate[] | undefined;
  function indexIdentities() {
    const result = new Map<string, number[]>();
    t.start.forEach((start, index) => {
      const base = { routeId: pkg.routes[t.route[index]!]![0], direction: t.direction[index]!, shapeId: pkg.shapes[t.shape[index]!]! };
      const dwell = pkg.vectors[t.vector[index]!]![1]?.[0] ?? 0;
      for (const time of dwell ? [start, start + dwell] : [start]) {
        const key = identityKey({ ...base, start: time });
        const list = result.get(key) ?? []; list.push(index); result.set(key, list);
      }
    });
    return result;
  }
  let stopRoutes: Map<string, Set<string>> | undefined;
  function indexStopRoutes() {
    const result = new Map<string, Set<string>>();
    for (const [pattern, indexes] of byPattern) {
      // Multiple lines can share a pattern. Walk the stops once for all of its trips.
      const lines = new Set(indexes.map(index => pkg.routes[t.route[index]!]![0]));
      for (const ref of pkg.patterns[pattern]![0]) {
        const stopId = pkg.stops[ref]![0];
        const set = result.get(stopId) ?? new Set<string>();
        for (const routeId of lines) set.add(routeId);
        result.set(stopId, set);
      }
    }
    return result;
  }
  return {
    meta,
    async routes() { return routes; },
    async agencies() { return new Map(pkg.agencies); },
    async stop(stopId) { return stopIndex.get(stopId); },
    async stops() { return stops; },
    async stopRoutes() {
      stopRoutes ??= indexStopRoutes();
      return new Map([...stopRoutes].map(([stop, set]) => [stop, [...set].sort()]));
    },
    async boardingPatterns() {
      const groups: { first: string; pattern: BoardingPattern }[] = [];
      for (const [patternId, indexes] of byPattern) {
        const [refs, , codes] = pkg.patterns[patternId]!;
        const stopIds = refs.slice(0, -1).filter((_, position) => Math.floor((codes?.[position] ?? 0) / 4) !== 1)
          .map(ref => pkg.stops[ref]![0]);
        const counts = new Map<string, typeof groups[number]>();
        for (const index of indexes) {
          const direction = t.direction[index]!;
          const key = `${t.route[index]}:${direction}:${t.headsign[index]}`;
          const first = t.trip_id[index]!;
          const group = counts.get(key);
          if (group) {
            group.pattern.trips++;
            if (first < group.first) group.first = first;
          } else {
            const routeId = pkg.routes[t.route[index]!]![0];
            const headsign = pkg.headsigns[t.headsign[index]!]!;
            counts.set(key, { first, pattern: { routeId, direction, headsign, trips: 1, stopIds } });
          }
        }
        for (const group of counts.values()) groups.push(group);
      }
      return groups.sort((a, b) => a.first < b.first ? -1 : a.first > b.first ? 1 : 0).map(group => group.pattern);
    },
    async boardingCalendarEnds(stopId) {
      // An added date can extend a regular service or be its entire calendar.
      // Removals can only make the last actual trip earlier than this upper bound.
      calendarEnds ??= pkg.services.map(([, mask, , end, added]) =>
        added.reduce((last, date) => date > last ? date : last, mask ? end : ''));
      const ends = new Map<string, ServiceDate>();
      for (const { patternId, position } of visits.get(stopId) ?? []) {
        const [refs, , codes] = pkg.patterns[patternId]!;
        if (position === refs.length - 1 || Math.floor((codes?.[position] ?? 0) / 4) === 1) continue;
        for (const index of byPattern.get(patternId) ?? []) {
          const [routeId, , , name] = pkg.routes[t.route[index]!]!;
          const last = calendarEnds[t.service[index]!]!;
          const line = name || routeId;
          if (last > (ends.get(line) ?? '')) ends.set(line, last);
        }
      }
      return ends;
    },
    async stopVisits(stopId) { return visits.get(stopId) ?? []; },
    async patterns(ids) {
      return new Map(ids.filter(id => pkg.patterns[id]).map(id => {
        const [refs, sequences, codes] = pkg.patterns[id]!;
        return [id, { patternId: id, stopIds: refs.map(ref => pkg.stops[ref]![0]), sequences, codes }];
      }));
    },
    async tripsForPatterns(patternIds, serviceIds, minStart, maxStart) {
      const services = new Set(serviceIds); const result: TripInfo[] = [];
      for (const pattern of patternIds) for (const index of byPattern.get(pattern) ?? []) {
        if (!services.has(pkg.services[t.service[index]!]![0])) continue;
        if (frequencies.has(index) || (t.start[index]! >= minStart && t.start[index]! <= maxStart)) result.push(trip(index));
      }
      return result;
    },
    async trips(ids) {
      return new Map(ids.flatMap(id => { const index = tripIndex.get(id); return index === undefined ? [] : [[id, trip(index)] as const]; }));
    },
    async tripsByIdentity(identities) {
      if (!identities.length) return [];
      const lookup = byIdentity ??= indexIdentities();
      return [...new Set(identities.flatMap(identity => lookup.get(identityKey(identity)) ?? []))].map(trip);
    },
    async vectors(ids) {
      return new Map(ids.filter(id => pkg.vectors[id]).map(id => [id, decodeVector(pkg.vectors[id]!)]));
    },
    async calendar(dates) {
      const wanted = new Set(dates);
      return {
        rows: pkg.services.map(([serviceId, mask, start, end]) => ({ serviceId, mask, start, end })),
        exceptions: pkg.services.flatMap(([serviceId, , , , added, removed]) => [
          ...added.filter(date => wanted.has(date)).map(date => ({ serviceId, date, added: true })),
          ...removed.filter(date => wanted.has(date)).map(date => ({ serviceId, date, added: false })),
        ]),
      };
    },
  };
}
