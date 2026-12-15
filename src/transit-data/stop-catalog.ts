import type { Stop } from '../domain/types';
import { deferredSearchData, prepareInSlices } from '../services/search-preparation';
import { bundledManifest } from './bundled';
import type { BoardingPattern, RouteInfo, TimetableReader } from './reader';

/**
 * Synchronous stop list for map/search consumers. Starts from the stop index generated with the
 * bundled package and is replaced by the active package's own stops, so stop boards never mix datasets.
 */
interface Catalog {
  packageHash: string;
  feedVersion: string;
  stops: readonly Stop[];
  byId: Map<string, Stop>;
  routes: Map<string, readonly string[]>;
  lineTypes: Record<string, number | undefined>;
  examples: Pick<StopIndexFile, 'directions' | 'destinations'>;
}
interface StopIndexFile {
  package_hash: string;
  feed_version: string;
  stops: Stop[];
  stop_routes: Record<string, string[]>;
  directions: Record<string, number[][]>;
  destinations: Readonly<{ direction: number; headsign: string }>[];
  route_types: Record<string, number>;
}

function freezeStop(stop: Stop): Stop {
  Object.freeze(stop.coordinate);
  Object.freeze(stop.lines);
  return Object.freeze(stop);
}
let current: Catalog | undefined;
const listeners = new Set<() => void>();

// Reading the version or subscribing at launch must not decode 7,000 stops or open SQLite.
const bundled = deferredSearchData<Catalog>(function* () {
  const file: StopIndexFile = require('../data/gtt-stops.json');
  yield;
  const byId = new Map<string, Stop>();
  const routes = new Map<string, readonly string[]>();
  for (const stop of file.stops) {
    byId.set(stop.id, freezeStop(stop));
    const serving = file.stop_routes[stop.id];
    if (serving) routes.set(stop.id, serving);
    if (byId.size % 128 === 0) yield;
  }
  return {
    packageHash: file.package_hash, feedVersion: file.feed_version, stops: Object.freeze(file.stops), byId, routes,
    lineTypes: file.route_types, examples: { directions: file.directions, destinations: file.destinations },
  };
});

function activeCatalog(): Catalog { return current ?? bundled.read(); }

/** Recheck the active package after yielding. A warm-up must never publish an older catalog. */
export function* prepareCatalogStops(): Generator<void, readonly Stop[]> {
  if (!current) yield* bundled.prepare();
  return catalogStops();
}

export function catalogStops(): readonly Stop[] { return activeCatalog().stops; }
export function catalogStop(stopId: string): Stop | undefined { return activeCatalog().byId.get(stopId); }
export function catalogStopRoutes(stopId: string): readonly string[] { return activeCatalog().routes.get(stopId) ?? []; }
export function catalogVersion() {
  return { packageHash: current?.packageHash ?? bundledManifest.package_hash, feedVersion: current?.feedVersion ?? bundledManifest.feed_version };
}
export function subscribeCatalog(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }

/** Only classify a public line name if the active catalog supplies one unambiguous GTFS type. */
export function lineType(line: string): number | undefined {
  const types = activeCatalog().lineTypes;
  return Object.hasOwn(types, line) ? types[line] : undefined;
}

/** Typical published destinations for this stop and line. Never evidence of a current departure. */
export function lineDirections(stop: Stop, line: string): StopIndexFile['destinations'] {
  const { byId, examples } = activeCatalog();
  const entry = byId.get(stop.id);
  if (!entry || entry.code !== stop.code) return [];
  const indices = examples.directions[entry.id]?.[entry.lines.indexOf(line)] ?? [];
  return indices.map(index => examples.destinations[index]!);
}

export function lineDestinations(stop: Stop, line: string): string[] {
  return [...new Set(lineDirections(stop, line).map(item => item.headsign))];
}

function publishCatalog(catalog: Catalog | undefined) {
  current = catalog;
  listeners.forEach(listener => { try { listener(); } catch { /* observers cannot break the catalog */ } });
}

/** Match scripts/gtt_package.py: one representative headsign per direction, weighted by trip count. */
function* boardingIndex(patterns: BoardingPattern[], routes: Map<string, RouteInfo>) {
  const destinations: StopIndexFile['destinations'] = [];
  const destinationIds = new Map<string, number>();
  const votes = new Map<string, Map<string, Map<number, number>>>();
  for (const [index, { routeId, direction, headsign, trips, stopIds }] of patterns.entries()) {
    if (index % 32 === 0) yield;
    const line = routes.get(routeId)?.shortName || routeId;
    const key = `${direction}:${headsign}`;
    let id = destinationIds.get(key);
    if (id === undefined) {
      id = destinations.length;
      destinationIds.set(key, id);
      destinations.push({ direction, headsign });
    }
    for (const stopId of stopIds) {
      let lines = votes.get(stopId);
      if (!lines) votes.set(stopId, lines = new Map());
      let counts = lines.get(line);
      if (!counts) lines.set(line, counts = new Map());
      counts.set(id, (counts.get(id) ?? 0) + trips);
    }
  }
  const lines = new Map<string, string[]>();
  const directions: StopIndexFile['directions'] = Object.create(null);
  for (const [stopId, services] of votes) {
    if (lines.size % 128 === 0) yield;
    const names = [...services.keys()].sort();
    lines.set(stopId, names);
    directions[stopId] = names.map(name => {
      const byDirection = new Map<number, number>();
      // Stable sort preserves the first published trip for equal counts.
      for (const [id] of [...services.get(name)!].sort((a, b) => b[1] - a[1])) {
        const { direction, headsign } = destinations[id]!;
        if (headsign && !byDirection.has(direction)) byDirection.set(direction, id);
      }
      return [...byDirection.values()];
    });
  }
  return { lines, examples: { directions, destinations } };
}

// Scheduled rows, realtime, alerts and the package subscription can request the same
// citywide catalog at once. Share the work, including publication, until it settles.
let adopting: { packageHash: string; done: Promise<void> } | undefined;
export async function adoptCatalog(reader: TimetableReader): Promise<void> {
  const wanted = reader.meta.packageHash;
  if (adopting?.packageHash === wanted) return adopting.done;
  // A rollback must also invalidate any pending read when its target is already visible.
  adopting = undefined;
  if (wanted === catalogVersion().packageHash) return;
  if (wanted === bundledManifest.package_hash) {
    // Rollback restores the matching bundled stop index, including its boarding directions.
    publishCatalog(undefined);
    return;
  }
  const done: Promise<void> = Promise.all([reader.stops(), reader.stopRoutes(), reader.routes(), reader.boardingPatterns()]).then(async ([stops, stopRoutes, routes, patterns]) => {
    if (adopting?.done !== done) return;
    // Keep the map responsive while aggregating the downloaded feed's direction counts.
    const boarding = deferredSearchData(() => boardingIndex(patterns, routes));
    await prepareInSlices(boarding.prepare());
    if (adopting?.done !== done) return;
    const { lines, examples } = boarding.read();
    const next: Stop[] = stops.filter(stop => stop.locationType === 0).map(stop => ({
      id: stop.stopId, code: stop.code, name: stop.name, coordinate: { latitude: stop.lat, longitude: stop.lon },
      lines: lines.get(stop.stopId) ?? [],
    }));
    const lineTypes: Catalog['lineTypes'] = Object.create(null);
    for (const route of routes.values()) {
      const line = route.shortName || route.routeId;
      lineTypes[line] = Object.hasOwn(lineTypes, line) && lineTypes[line] !== route.routeType ? undefined : route.routeType;
    }
    publishCatalog({
      packageHash: reader.meta.packageHash, feedVersion: reader.meta.feedVersion, stops: Object.freeze(next),
      byId: new Map(next.map(stop => [stop.id, freezeStop(stop)])), routes: stopRoutes, lineTypes, examples,
    });
  });
  adopting = { packageHash: wanted, done };
  try { await done; } finally { if (adopting?.done === done) adopting = undefined; }
}
