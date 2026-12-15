/**
 * Reproducible 1 Hz GNSS traces along a public route fixture, with an urban error model:
 * a slow random-walk bias (5–15 m), white noise (3–8 m RMS), occasional 30–60 m multipath jumps,
 * accuracy that tracks the modelled error (and underestimates multipath, as receivers do), speed and
 * course noise, short dropouts and one tunnel-like 10 s gap followed by a coarse reacquisition.
 * Kinematics follow the route with per-mode cruise speeds, slowing for turns and stopping at lights
 * or crossings. Every fix keeps its ground truth, so replays can measure error against the road.
 *
 * Synthetic data for emulator and host replays only: it is not a recording of a real journey.
 */
import { angleDelta, bearingDegrees, distanceMeters, measureRoute, pointAt, type RouteMeasure } from '../../../src/features/navigation/route-measure';
import type { Coordinate } from '../../../src/domain/types';

export type TraceMode = 'car' | 'bicycle' | 'walk';

/** The subset of an OSRM route response kept in `routes/<mode>.json`. */
export interface RouteFixture {
  mode: TraceMode;
  request: { origin: [number, number]; destination: [number, number] };
  waypoints: { location: [number, number] }[];
  routes: {
    distance: number; duration: number; geometry: { coordinates: [number, number][] };
    legs: { steps: { maneuver: { type: string; modifier?: string; location: [number, number]; bearing_before?: number; bearing_after?: number }; name: string; distance: number }[] }[];
  }[];
}

export type FixTag = 'multipath' | 'reacquire' | 'canyon';
export interface TraceFix {
  /** Seconds since the start of movement. */
  t: number;
  latitude: number;
  longitude: number;
  /** Reported 68% horizontal accuracy (m). */
  accuracy: number;
  speed: number;
  course: number;
  truth: { latitude: number; longitude: number; along: number; speed: number; course: number };
  tags?: FixTag[];
}
export interface Trace {
  version: 1;
  mode: TraceMode;
  seed: number;
  origin: Coordinate;
  destination: Coordinate;
  routeLength: number;
  /** Stationary, low-noise fixes at the origin while the app plans and starts guidance. */
  hold: { latitude: number; longitude: number; accuracy: number };
  fixes: TraceFix[];
  gaps: { from: number; to: number; kind: 'dropout' | 'tunnel' }[];
}

interface ModeModel {
  cruise: [number, number];
  accel: number;
  decel: number;
  /** Minimum creeping speed used to integrate through a profile that reaches zero. */
  creep: number;
  turnSpeed: (turnDegrees: number) => number | null;
  stops: [number, number];
  stopSeconds: [number, number];
  biasTauSeconds: number;
  multipathEverySeconds: number;
  courseNoise: number;
}

const MODELS: Record<TraceMode, ModeModel> = {
  car: {
    cruise: [30 / 3.6, 50 / 3.6], accel: 1.8, decel: 2.6, creep: 0.6,
    turnSpeed: turn => turn < 30 ? null : 3 + 6 * (1 - Math.min(turn, 180) / 180),
    stops: [3, 4], stopSeconds: [8, 25], biasTauSeconds: 40, multipathEverySeconds: 55, courseNoise: 12,
  },
  bicycle: {
    cruise: [15 / 3.6, 22 / 3.6], accel: 1, decel: 1.6, creep: 0.4,
    turnSpeed: turn => turn < 30 ? null : 2.5 + 2 * (1 - Math.min(turn, 180) / 180),
    stops: [1, 2], stopSeconds: [4, 10], biasTauSeconds: 50, multipathEverySeconds: 80, courseNoise: 10,
  },
  walk: {
    cruise: [1.25, 1.5], accel: 0.6, decel: 1, creep: 0.25,
    turnSpeed: () => null,
    stops: [1, 2], stopSeconds: [5, 12], biasTauSeconds: 60, multipathEverySeconds: 110, courseNoise: 8,
  },
};

/** mulberry32: small, seedable and identical on every platform. */
export function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare: number | null = null;
  const normal = () => {
    if (spare !== null) { const value = spare; spare = null; return value; }
    let u = 0; let v = 0;
    while (u === 0) u = next();
    v = next();
    const r = Math.sqrt(-2 * Math.log(u));
    spare = r * Math.sin(2 * Math.PI * v);
    return r * Math.cos(2 * Math.PI * v);
  };
  const uniform = (low: number, high: number) => low + (high - low) * next();
  return { next, normal, uniform };
}

const M_PER_DEG = 6_371_000 * Math.PI / 180;
/** Offsets a coordinate by local east/north metres. */
export function shift(point: Coordinate, east: number, north: number): Coordinate {
  return {
    latitude: point.latitude + north / M_PER_DEG,
    longitude: point.longitude + east / (M_PER_DEG * Math.cos(point.latitude * Math.PI / 180)),
  };
}

export function routeOf(fixture: RouteFixture): { measure: RouteMeasure; maneuvers: { along: number; turn: number; type: string }[] } {
  const route = fixture.routes[0]!;
  const measure = measureRoute(route.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude })));
  const steps = route.legs.flatMap(leg => leg.steps);
  let along = 0;
  const maneuvers = steps.map(step => {
    const before = step.maneuver.bearing_before ?? 0; const after = step.maneuver.bearing_after ?? before;
    const result = { along, turn: Math.abs(angleDelta(before, after)), type: step.maneuver.type };
    along += step.distance;
    return result;
  });
  return { measure, maneuvers };
}

function routeCourse(measure: RouteMeasure, along: number): number {
  const a = pointAt(measure, Math.max(0, along - 4));
  const b = pointAt(measure, Math.min(measure.length, along + 4));
  return distanceMeters(a, b) < 0.5 ? 0 : bearingDegrees(a, b);
}

export interface TraceOptions {
  /** Disable error sources for controlled checks; all default to true. */
  bias?: boolean; noise?: boolean; multipath?: boolean; dropouts?: boolean; tunnel?: boolean;
}

export function generateTrace(fixture: RouteFixture, seed = 1, options: TraceOptions = {}): Trace {
  const mode = fixture.mode;
  const model = MODELS[mode];
  const rng = random(seed * 7919 + mode.length);
  const { measure, maneuvers } = routeOf(fixture);
  const length = measure.length;
  const cells = Math.ceil(length) + 1;

  // Speed limit along the route at 1 m resolution: cruise blocks, turn slow-downs and roundabouts.
  const limit = new Float64Array(cells);
  let block = 0; let cruise = rng.uniform(...model.cruise);
  for (let i = 0; i < cells; i += 1) {
    if (i >= block) { cruise = rng.uniform(...model.cruise); block = i + Math.round(rng.uniform(150, 300)); }
    limit[i] = cruise;
  }
  for (const maneuver of maneuvers) {
    if (maneuver.type === 'depart' || maneuver.type === 'arrive') continue;
    const roundabout = /roundabout|rotary/.test(maneuver.type);
    const cap = roundabout && mode === 'car' ? 6 : model.turnSpeed(maneuver.turn);
    if (cap === null) continue;
    for (let i = Math.max(0, Math.round(maneuver.along - 6)); i <= Math.min(cells - 1, Math.round(maneuver.along + 6)); i += 1) limit[i] = Math.min(limit[i]!, cap);
  }

  // Stops (lights, crossings) away from both ends, preferring junctions.
  const stopCount = Math.round(rng.uniform(model.stops[0], model.stops[1] + 0.999) - 0.5);
  const candidates = maneuvers.filter(m => m.along > 80 && m.along < length - 80).map(m => Math.max(5, m.along - 8));
  const stops: { along: number; seconds: number }[] = [];
  for (let k = 0; k < stopCount; k += 1) {
    const useJunction = candidates.length > 0 && rng.next() < 0.7;
    const along = useJunction ? candidates.splice(Math.floor(rng.next() * candidates.length), 1)[0]! : rng.uniform(100, Math.max(101, length - 100));
    if (stops.some(stop => Math.abs(stop.along - along) < 60)) continue;
    stops.push({ along, seconds: rng.uniform(...model.stopSeconds) });
  }
  stops.sort((a, b) => a.along - b.along);
  const zeroes = new Set<number>([0, cells - 1, ...stops.map(stop => Math.round(stop.along))]);

  // Feasible profile: forward (acceleration) and backward (braking) passes through every zero.
  const speed = new Float64Array(cells);
  for (let i = 0; i < cells; i += 1) speed[i] = zeroes.has(i) ? 0 : limit[i]!;
  for (let i = 1; i < cells; i += 1) speed[i] = Math.min(speed[i]!, Math.sqrt(speed[i - 1]! ** 2 + 2 * model.accel));
  for (let i = cells - 2; i >= 0; i -= 1) speed[i] = Math.min(speed[i]!, Math.sqrt(speed[i + 1]! ** 2 + 2 * model.decel));

  // Integrate in time; dwell at each stop. Truth is sampled at 1 Hz.
  const truth: TraceFix['truth'][] = [];
  let along = 0; let time = 0; let nextSample = 0; let dwell = 0; let stopIndex = 0; let ended = 0;
  const dt = 0.05;
  while (ended < 5) {
    const index = Math.min(cells - 1, Math.floor(along));
    const v = dwell > 0 || along >= length ? 0 : Math.max(model.creep, speed[index]!);
    if (time >= nextSample - 1e-9) {
      const point = pointAt(measure, along);
      truth.push({ latitude: point.latitude, longitude: point.longitude, along, speed: dwell > 0 || along >= length ? 0 : speed[index]!, course: routeCourse(measure, along) });
      nextSample += 1;
      if (along >= length) ended += 1;
    }
    if (dwell > 0) dwell -= dt;
    else if (along < length) {
      along = Math.min(length, along + v * dt);
      const stop = stops[stopIndex];
      if (stop && along >= stop.along) { along = stop.along; dwell = stop.seconds; stopIndex += 1; }
    }
    time += dt;
  }

  // Gaps: short dropouts and one tunnel-like gap in the middle third of the trip.
  const duration = truth.length;
  const gaps: Trace['gaps'] = [];
  if (options.tunnel !== false) {
    const from = Math.round(rng.uniform(duration * 0.35, duration * 0.6));
    gaps.push({ from, to: from + 10, kind: 'tunnel' });
  }
  if (options.dropouts !== false) {
    for (let k = 0; k < 2; k += 1) {
      const from = Math.round(rng.uniform(15, duration - 20));
      const to = from + Math.round(rng.uniform(2, 4));
      if (gaps.every(gap => to < gap.from - 15 || from > gap.to + 15)) gaps.push({ from, to, kind: 'dropout' });
    }
  }
  gaps.sort((a, b) => a.from - b.from);
  const inGap = (t: number) => gaps.find(gap => t >= gap.from && t < gap.to);

  // Urban canyon windows: larger noise and reported accuracy.
  const canyons: [number, number][] = [];
  for (let k = 0; k < (duration > 240 ? 2 : 1); k += 1) {
    const from = Math.round(rng.uniform(20, Math.max(21, duration - 60)));
    canyons.push([from, from + Math.round(rng.uniform(20, 40))]);
  }

  const fixes: TraceFix[] = [];
  const decay = Math.exp(-1 / model.biasTauSeconds);
  const biasSigma = options.bias === false ? 0 : 7;
  let bias = { east: rng.normal() * biasSigma * 0.6, north: rng.normal() * biasSigma * 0.6 };
  let white = rng.uniform(3, 8); let whiteUntil = 0;
  let multipath: { remaining: number; east: number; north: number; accuracy: number } | null = null;
  let nextMultipath = rng.uniform(20, model.multipathEverySeconds * 1.5);
  let reacquire = 0;
  let course = truth[0]?.course ?? 0;
  for (let t = 0; t < duration; t += 1) {
    const state = truth[t]!;
    // Every random draw happens whether or not the fix is delivered, so options only remove effects.
    const canyon = canyons.some(([from, to]) => t >= from && t < to);
    const factor = canyon ? 1.5 : 1;
    bias = {
      east: bias.east * decay + rng.normal() * biasSigma * factor * Math.sqrt(1 - decay * decay),
      north: bias.north * decay + rng.normal() * biasSigma * factor * Math.sqrt(1 - decay * decay),
    };
    if (t >= whiteUntil) { white = rng.uniform(3, 8); whiteUntil = t + Math.round(rng.uniform(20, 60)); }
    const rms = options.noise === false ? 0 : (canyon ? rng.uniform(8, 12) : white);
    const noise = { east: rng.normal() * rms / Math.SQRT2, north: rng.normal() * rms / Math.SQRT2 };
    const gap = inGap(t);
    if (gap) { if (gap.kind === 'tunnel') reacquire = 3; multipath = null; continue; }
    if (!multipath && options.multipath !== false && t >= nextMultipath && state.speed > 0.2) {
      // Reflections off building fronts push the fix across the street.
      const side = rng.next() < 0.5 ? -90 : 90;
      const direction = (state.course + side + rng.normal() * 25) * Math.PI / 180;
      const magnitude = rng.uniform(30, 60);
      multipath = { remaining: 1 + Math.floor(rng.next() * 3), east: Math.sin(direction) * magnitude, north: Math.cos(direction) * magnitude, accuracy: rng.uniform(12, 30) };
      nextMultipath = t + rng.uniform(model.multipathEverySeconds * 0.5, model.multipathEverySeconds * 1.5);
    }
    const tags: FixTag[] = [];
    let east = bias.east + noise.east; let north = bias.north + noise.north;
    let accuracy = 0.9 * Math.hypot(bias.east, bias.north, rms) * rng.uniform(0.85, 1.2);
    if (canyon) { tags.push('canyon'); accuracy = Math.max(accuracy, rng.uniform(18, 35)); }
    if (reacquire > 0) {
      const extra = [20, 12, 6][3 - reacquire]!;
      const direction = rng.uniform(0, 2 * Math.PI);
      east += Math.sin(direction) * extra; north += Math.cos(direction) * extra;
      accuracy = Math.max(accuracy, [32, 22, 15][3 - reacquire]!);
      tags.push('reacquire');
      reacquire -= 1;
    }
    let speedNoise = rng.normal() * 0.25;
    let courseNoise = rng.normal() * Math.min(45, Math.max(1.5, model.courseNoise / Math.max(state.speed, 0.1)));
    if (multipath) {
      east += multipath.east; north += multipath.north;
      accuracy = Math.max(accuracy, multipath.accuracy);
      speedNoise += rng.normal() * 1.5; courseNoise += rng.normal() * 40;
      tags.push('multipath');
      multipath.remaining -= 1;
      if (multipath.remaining <= 0) multipath = null;
    }
    // A stationary receiver's course wanders; a moving one follows the road with noise.
    course = state.speed >= 0.5 ? state.course + courseNoise : course + rng.normal() * 20;
    const position = shift(state, east, north);
    fixes.push({
      t, latitude: round(position.latitude, 7), longitude: round(position.longitude, 7),
      accuracy: round(Math.min(60, Math.max(3, accuracy)), 1),
      speed: round(Math.max(0, state.speed + (state.speed > 0 ? speedNoise : Math.abs(speedNoise) * 0.3)), 2),
      course: round(((course % 360) + 360) % 360, 1),
      truth: { latitude: round(state.latitude, 7), longitude: round(state.longitude, 7), along: round(state.along, 1), speed: round(state.speed, 2), course: round(state.course, 1) },
      ...(tags.length ? { tags } : {}),
    });
  }
  const [originLon, originLat] = fixture.waypoints[0]!.location;
  const [destinationLon, destinationLat] = fixture.request.destination;
  return {
    version: 1, mode, seed,
    origin: { latitude: originLat, longitude: originLon },
    destination: { latitude: destinationLat, longitude: destinationLon },
    routeLength: round(length, 1),
    hold: { latitude: originLat, longitude: originLon, accuracy: 5 },
    fixes, gaps,
  };
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
