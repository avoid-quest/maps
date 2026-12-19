import type { Coordinate } from '../domain/types';
import type { EnforcementDevice, Ring, TrafficZone, WatchCamera, WatchData, ZoneGate } from './surveillance';

/** Enforcement devices this close to the line are reported: about a carriageway and its verge. */
export const ENFORCEMENT_REACH_METERS = 25;
/** Cameras this close are counted as nearby: the range inside which an urban camera resolves a face. */
export const CAMERA_REACH_METERS = 30;
/** A camera gate this close to the line is one the route drives through. */
export const GATE_REACH_METERS = 20;
const ZONE_DEPTH_METERS = 25;
/** Route samples are at most this far apart when looking for a zone. */
const SAMPLE_METERS = 10;

export interface ZoneNotice {
  zone: TrafficZone;
  /** The route already begins inside the zone. */
  startsInside: boolean;
  /** The first point of the route well inside the zone, to show on the map. */
  entry: Coordinate;
}
export interface RouteNotices {
  zones: ZoneNotice[];
  /** Published camera gates on the line, in route order: the plainest sign of entering a zone. */
  gates: { gate: ZoneGate; alongMeters: number }[];
  /** In route order. A device can face the opposite carriageway: proximity is all that is known. */
  enforcement: { device: EnforcementDevice; alongMeters: number }[];
  cameras: { camera: WatchCamera; alongMeters: number }[];
}

type Point = [x: number, y: number];
const EARTH_RADIUS = 6_371_000;

/** Metres east and north of `origin`: flat is accurate to centimetres over a city. */
function projector(origin: Coordinate) {
  const scale = Math.PI / 180 * EARTH_RADIUS, cos = Math.cos(origin.latitude * Math.PI / 180);
  return (longitude: number, latitude: number): Point => [(longitude - origin.longitude) * scale * cos, (latitude - origin.latitude) * scale];
}

function inside(point: Point, ring: readonly Point[]) {
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < (xj - xi) * (point[1] - yi) / (yj - yi) + xi) within = !within;
  }
  return within;
}

/** Distance from a point to the nearest edge of any ring. */
function edgeDistance([px, py]: Point, rings: readonly (readonly Point[])[]) {
  let best = Infinity;
  for (const ring of rings) {
    for (let index = 1; index < ring.length; index++) {
      const [ax, ay] = ring[index - 1]!, [bx, by] = ring[index]!;
      const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
      const t = length ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
      best = Math.min(best, Math.hypot(px - (ax + dx * t), py - (ay + dy * t)));
    }
  }
  return best;
}

/**
 * How far inside a zone a route must reach before it counts as entering. A mapped outline usually
 * follows the middle of the boundary streets, which stay open: a route along one of them weaves
 * across the line by centimetres. A narrow zone needs less, about a quarter of its width.
 */
function entryDepth(outer: readonly (readonly Point[])[]) {
  let area = 0, perimeter = 0;
  for (const ring of outer) {
    let twice = 0;
    for (let index = 1; index < ring.length; index++) {
      const [ax, ay] = ring[index - 1]!, [bx, by] = ring[index]!;
      twice += ax * by - bx * ay; perimeter += Math.hypot(bx - ax, by - ay);
    }
    area += Math.abs(twice) / 2;
  }
  return perimeter ? Math.min(ZONE_DEPTH_METERS, area / perimeter / 2) : ZONE_DEPTH_METERS;
}

/**
 * What the bundled OpenStreetMap extract knows along a route, computed on the device. Zones and
 * enforcement matter to a driver; the camera list is for anyone who asks. An empty answer means
 * nothing is mapped near the line, never that nothing is there. Whether a zone asks for a permit
 * depends on the time: callers read it from the zone when they show it.
 */
export function routeNotices(geometry: readonly Coordinate[], data: Pick<WatchData, 'cameras' | 'enforcement' | 'zones'>, gates: readonly ZoneGate[] = []): RouteNotices {
  if (geometry.length < 2) return { zones: [], gates: [], enforcement: [], cameras: [] };
  const project = projector(geometry[0]!);
  const line = geometry.map(point => project(point.longitude, point.latitude));
  const along = new Float64Array(line.length);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  line.forEach(([x, y], index) => {
    if (index) along[index] = along[index - 1]! + Math.hypot(x - line[index - 1]![0], y - line[index - 1]![1]);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  });

  /** Distance along the route of the closest approach within `reach`, or null. */
  function near(coordinate: Coordinate, reach: number): number | null {
    const [px, py] = project(coordinate.longitude, coordinate.latitude);
    if (px < minX - reach || px > maxX + reach || py < minY - reach || py > maxY + reach) return null;
    let best = reach, offset: number | null = null;
    for (let index = 1; index < line.length; index++) {
      const [ax, ay] = line[index - 1]!, [bx, by] = line[index]!;
      const dx = bx - ax, dy = by - ay, length = dx * dx + dy * dy;
      const t = length ? Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / length)) : 0;
      const distance = Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
      if (distance <= best) { best = distance; offset = along[index - 1]! + Math.sqrt(length) * t; }
    }
    return offset;
  }
  function nearby<T extends { coordinate: Coordinate }>(items: readonly T[], reach: number) {
    const found: { item: T; alongMeters: number }[] = [];
    for (const item of items) {
      const alongMeters = near(item.coordinate, reach);
      if (alongMeters !== null) found.push({ item, alongMeters });
    }
    return found.sort((a, b) => a.alongMeters - b.alongMeters);
  }

  const zones: (ZoneNotice & { alongMeters: number })[] = [];
  for (const zone of data.zones) {
    const ring = (points: Ring) => points.map(([longitude, latitude]) => project(longitude, latitude));
    const outer = zone.outer.map(ring), inner = zone.inner.map(ring), edges = [...outer, ...inner];
    const xs = outer.flat().map(point => point[0]), ys = outer.flat().map(point => point[1]);
    if (Math.max(...xs) < minX || Math.min(...xs) > maxX || Math.max(...ys) < minY || Math.min(...ys) > maxY) continue;
    const depth = entryDepth(outer);
    const within = (point: Point) => outer.some(item => inside(point, item)) && !inner.some(item => inside(point, item)) && edgeDistance(point, edges) >= depth;
    let found: { alongMeters: number; entry: Coordinate } | null = within(line[0]!) ? { alongMeters: 0, entry: geometry[0]! } : null;
    for (let index = 1; index < line.length && !found; index++) {
      const a = line[index - 1]!, b = line[index]!, length = along[index]! - along[index - 1]!;
      const steps = Math.max(1, Math.ceil(length / SAMPLE_METERS));
      for (let step = 1; step <= steps && !found; step++) {
        const t = step / steps;
        if (!within([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) continue;
        const from = geometry[index - 1]!, to = geometry[index]!;
        found = {
          alongMeters: along[index - 1]! + length * t,
          entry: { latitude: from.latitude + (to.latitude - from.latitude) * t, longitude: from.longitude + (to.longitude - from.longitude) * t },
        };
      }
    }
    if (found) zones.push({ zone, startsInside: found.alongMeters === 0, ...found });
  }
  zones.sort((a, b) => a.alongMeters - b.alongMeters);

  return {
    zones: zones.map(({ alongMeters: _along, ...notice }) => notice),
    gates: nearby(gates, GATE_REACH_METERS).map(({ item, alongMeters }) => ({ gate: item, alongMeters })),
    enforcement: nearby(data.enforcement, ENFORCEMENT_REACH_METERS).map(({ item, alongMeters }) => ({ device: item, alongMeters })),
    cameras: nearby(data.cameras, CAMERA_REACH_METERS).map(({ item, alongMeters }) => ({ camera: item, alongMeters })),
  };
}
