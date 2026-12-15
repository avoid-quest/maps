import type { Coordinate } from '../../domain/types';
import type { FollowingManeuver, GuidanceManeuver, NavigationFix, RouteProgress } from '../../domain/navigation';
import { inside, paddingForAnchor, project, type CameraPose, type Padding, type ScreenPoint, type VisibleRect } from './map-projection';
import { MotionEstimator } from './motion-estimator';
import { angleDelta, distanceMeters, normalizeBearing, offsetCoordinate, offsetOfIndex, pointAt, routeBearingAt, sliceRoute, type RouteMeasure } from './route-measure';

export type CameraMode = 'walk' | 'bicycle' | 'car';

/**
 * Per-mode first-person camera. Values are starting points tuned by replay; see
 * docs/development/navigation.md. Zoom is MapLibre zoom (512 px tiles), pitch in degrees, anchor
 * is the puck's position as a fraction of the unobscured map height (between banner and strip).
 */
export interface CameraProfile {
  pitch: number;
  /** Cruise zoom for a smoothed speed (m/s). */
  cruiseZoom: (speed: number) => number;
  /** Lowest zoom turn framing may reach. */
  minZoom: number;
  anchor: number;
  /** Turn framing starts this many seconds before the maneuver. */
  anticipationSeconds: number;
  /** Outgoing path framed after the junction (metres). */
  outgoingMeters: number;
  /** Below this speed a GPS course is not trusted (m/s). */
  courseSpeed: number;
  /** Below this speed the camera holds its bearing (stopped at lights, waiting to cross). */
  holdSpeed: number;
  /** Speed used to judge "within N seconds" when the fix reports none. */
  typicalSpeed: number;
  /** Presentation-only lead along the route, bounded to one fix interval. */
  extrapolate: boolean;
  /** Aim at Ferrostar's snapped position while alignment is credible. */
  snapToRoute: boolean;
  routeLookAhead: number;
  /** Bearing smoothing per fix (0..1), dead band and largest rotation per fix (degrees). */
  bearingGain: number;
  bearingDeadBand: number;
  maxRotation: number;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * Math.min(1, Math.max(0, t));
export const CAMERA_PROFILES: Record<CameraMode, CameraProfile> = {
  walk: {
    pitch: 34, cruiseZoom: () => 18.3, minZoom: 16.9, anchor: 0.67, anticipationSeconds: 8, outgoingMeters: 30,
    courseSpeed: 0.8, holdSpeed: 0.35, typicalSpeed: 1.3, extrapolate: false, snapToRoute: false, routeLookAhead: 20,
    bearingGain: 0.5, bearingDeadBand: 4, maxRotation: 45,
  },
  bicycle: {
    pitch: 42, cruiseZoom: speed => lerp(18, 17.1, (speed - 3) / 5), minZoom: 16.6, anchor: 0.715, anticipationSeconds: 10,
    outgoingMeters: 45, courseSpeed: 1.6, holdSpeed: 0.8, typicalSpeed: 4.5, extrapolate: true, snapToRoute: true,
    routeLookAhead: 25, bearingGain: 0.62, bearingDeadBand: 3, maxRotation: 40,
  },
  car: {
    pitch: 48, cruiseZoom: speed => lerp(17.7, 15.7, (speed - 6) / 19), minZoom: 15.4, anchor: 0.735, anticipationSeconds: 12,
    outgoingMeters: 70, courseSpeed: 2.5, holdSpeed: 1.2, typicalSpeed: 9, extrapolate: true, snapToRoute: true,
    routeLookAhead: 35, bearingGain: 0.7, bearingDeadBand: 2.5, maxRotation: 30,
  },
};

/**
 * The unobscured map inside the map view (screen points): below the maneuver banner, above the
 * bottom strip and, in landscape, left of the side panel (`right` < `width`).
 */
export interface GuidanceViewport { width: number; height: number; top: number; bottom: number; left: number; right: number }

export interface CameraInput {
  mode: CameraMode;
  fix?: NavigationFix;
  /** A current accepted fix (not degraded, stale or paused). */
  usable: boolean;
  route: RouteMeasure | null;
  routeRevision?: number;
  /** The selected point can be offset from the end of the road. */
  destination?: Coordinate;
  progress?: RouteProgress;
  alignment?: 'aligned' | 'deviating' | 'unknown';
  snapped?: Coordinate;
  upcoming?: GuidanceManeuver;
  following?: FollowingManeuver;
  distanceToManeuverMeters?: number;
  viewport: GuidanceViewport;
  /** Transit walks: walking camera on the supplied trace, never turn framing. */
  traceOnly?: boolean;
  /** Keep the start of a walking route visible while the user moves away from it. */
  walkingAway?: boolean;
  /** North-up: the map keeps north at the top, flat, with the puck nearer the centre; the puck shows the course. */
  northUp?: boolean;
}

export type PuckKind = 'wedge' | 'dot' | 'retained';
export interface CameraFrame {
  /** Identity of the fix this frame answers; equal keys mean "no new move". */
  key: string;
  center: Coordinate;
  bearing: number;
  pitch: number;
  zoom: number;
  padding: Padding;
  durationMs: number;
  easing: 'linear' | 'ease';
  /** Screen point where the camera centre (and the follow puck) is drawn. */
  anchor: ScreenPoint;
  puck: { coordinate: Coordinate; heading: number | null; kind: PuckKind };
  /** Junction + outgoing points the frame must show, for screen assertions. */
  framing: { maneuverId: string; points: Coordinate[] } | null;
  /** Lead added ahead of the accepted fix (presentation only, metres). */
  leadMeters: number;
  /** A retained position can move the camera only on an explicit recenter request. */
  recenterRetained?: boolean;
}

/** Fixes in a row whose course contradicts the route before the camera follows the course instead. */
const CONTRADICTIONS_BEFORE_COURSE = 3;
/** Native judges the corridor; this only guards against a snap from an unrelated stretch. */
const SNAP_SANITY_METERS = 60;
const NORTH_UP = { pitch: 0, anchor: 0.58 } as const;
const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)] ?? 1000; };
const DEPARTURE_VIEW_METERS = 90;
const TURN_FREE_TYPES = new Set(['arrive', 'depart']);
const STRAIGHT_TYPES = new Set(['continue', 'new name', 'notification', 'use lane']);
/** Whether a maneuver changes direction enough to deserve framing. */
export function framesManeuver(maneuver: GuidanceManeuver | undefined): boolean {
  if (!maneuver || TURN_FREE_TYPES.has(maneuver.type)) return false;
  return !(STRAIGHT_TYPES.has(maneuver.type) && (maneuver.modifier === undefined || maneuver.modifier === 'straight'));
}

/** Whether the following maneuver comes within about ten seconds of travel after the upcoming one. */
export function followsClosely(following: FollowingManeuver | undefined, typicalSpeed: number, seconds = 10): boolean {
  if (!following) return false;
  const byTime = following.afterUpcomingSeconds > 0 ? following.afterUpcomingSeconds : Infinity;
  const byDistance = following.afterUpcomingMeters / Math.max(0.5, typicalSpeed);
  return Math.min(byTime, byDistance) <= seconds;
}

/**
 * Stateful first-person camera planner, fed only by accepted native navigation state. One frame
 * per distinct fix (duplicate timestamps return the previous frame); the map animates linearly
 * to it over one fix interval, so puck and camera share one clock and React renders at 1 Hz.
 */
export class GuidanceCamera {
  private frame: CameraFrame | null = null;
  private lastFixMs: number | null = null;
  private intervals: number[] = [];
  private bearing: number | null = null;
  private bearingTrusted = false;
  private stationaryRevision: number | null = null;
  /** Converging after leaving the dead band; stops once within half a degree (no residual tilt). */
  private rotating = false;
  private zoom: number | null = null;
  private cruise: number | null = null;
  private speed = 0;
  private latchedManeuver: string | null = null;
  private mode: CameraMode | null = null;
  private viewportKey = '';
  private routeKey = '';
  private recenters = 0;
  private motion = new MotionEstimator();
  /** Consecutive fixes whose course contradicts the route; one noisy course must not turn the map. */
  private contradictions = 0;
  /** Lead of the last frame (metres), so it grows back gradually. */
  private lead = 0;

  get current() { return this.frame; }
  get expectedIntervalMs() { return this.intervals.length ? Math.min(2000, Math.max(600, median(this.intervals))) : 1000; }

  /** A one-off ~500 ms transition back to the follow pose (Ricentra). */
  recenter(): CameraFrame | null {
    if (!this.frame) return null;
    this.recenters += 1;
    this.frame = { ...this.frame, key: `${this.frame.key}#r${this.recenters}`, durationMs: 500, easing: 'ease',
      ...(this.frame.puck.kind === 'retained' ? { center: this.frame.puck.coordinate, leadMeters: 0, recenterRetained: true } : {}) };
    return this.frame;
  }

  /**
   * Some providers omit speed and course. For presentation only, an accuracy-aware estimator
   * derives them from accepted fixes; stationary jitter yields neither (see MotionEstimator).
   */
  private withKinematics(fix: NavigationFix): NavigationFix {
    if (fix.speedMps !== undefined && fix.course !== undefined) return fix;
    const motion = this.motion.update({ latitude: fix.latitude, longitude: fix.longitude }, fix.elapsedMs ?? fix.timestamp, fix.accuracyMeters);
    return {
      ...fix,
      ...(fix.speedMps === undefined ? { speedMps: motion.speedMps } : {}),
      ...(fix.course === undefined && motion.course !== undefined ? { course: motion.course, courseAccuracyDegrees: motion.courseAccuracyDegrees } : {}),
    };
  }

  update(input: CameraInput): CameraFrame | null {
    const profile = CAMERA_PROFILES[input.mode];
    if (!input.fix) return this.frame;
    const fix = input.usable ? this.withKinematics(input.fix) : input.fix;
    const fixMs = fix.elapsedMs ?? fix.timestamp;
    const { viewport } = input;
    // The orientation is part of the layout: switching it eases to the new pose instead of gliding.
    const viewportKey = `${viewport.width}x${viewport.height}:${viewport.top}:${viewport.bottom}:${viewport.left}:${viewport.right}:${input.northUp ? 'n' : 'c'}`;
    const modeChanged = this.mode !== input.mode;
    const layoutChanged = viewportKey !== this.viewportKey;
    // A reroute can install (or withdraw) a maneuver without a new position.
    const walkingAway = input.walkingAway && input.mode === 'walk' && input.usable;
    const routeKey = `${input.routeRevision ?? 0}:${input.route ? 1 : 0}:${input.upcoming?.id ?? ''}:${input.alignment ?? ''}:${walkingAway ? 1 : 0}`;
    const routeChanged = this.routeKey !== routeKey;
    if (this.frame && !modeChanged && !layoutChanged) {
      // A suspended session can still receive accepted positions for an explicit Retry.
      // Keep that point inspectable, without issuing a new camera move or repeating a lead.
      if (!input.usable) {
        const coordinate = { latitude: fix.latitude, longitude: fix.longitude };
        const last = this.frame.puck;
        if (last.kind !== 'retained' || last.coordinate.latitude !== coordinate.latitude || last.coordinate.longitude !== coordinate.longitude) {
          this.frame = { ...this.frame, framing: null, recenterRetained: false, puck: { coordinate, heading: null, kind: 'retained' } };
        }
        return this.frame;
      }
      if (fixMs === this.lastFixMs && !routeChanged && this.frame.puck.kind !== 'retained') return this.frame;
    }
    if (modeChanged) { this.mode = input.mode; this.cruise = null; this.zoom = null; }
    this.viewportKey = viewportKey;
    if (routeChanged) { this.routeKey = routeKey; this.latchedManeuver = null; }

    let gapMs = 0;
    if (this.lastFixMs !== null && fixMs > this.lastFixMs) {
      gapMs = fixMs - this.lastFixMs;
      if (gapMs <= 3000) { this.intervals.push(gapMs); if (this.intervals.length > 5) this.intervals.shift(); }
    }
    const fresh = this.lastFixMs === null || fixMs !== this.lastFixMs;
    this.lastFixMs = fixMs;
    const interval = this.expectedIntervalMs;
    // A first fix, a fix after a long gap or a layout change eases instead of gliding.
    const recovering = this.frame === null || this.frame.puck.kind === 'retained' || gapMs > 2.5 * interval || layoutChanged || modeChanged || (routeChanged && !fresh);

    if (fresh && fix.speedMps !== undefined) this.speed = this.speed * 0.6 + fix.speedMps * 0.4;
    const speed = fix.speedMps ?? this.speed;
    const route = input.route;
    const traveled = input.progress?.traveledMeters;
    const aligned = !walkingAway && input.alignment === 'aligned' && route !== null && traveled !== undefined;
    const maneuverOffset = route && input.upcoming ? offsetOfIndex(route, input.upcoming.geometryIndex) : undefined;

    // Course-up bearing, circularly filtered; held when slow or untrustworthy.
    const moving = speed >= (this.bearingTrusted ? profile.holdSpeed : profile.courseSpeed);
    if (!moving) this.rotating = false;
    const courseOk = fix.course !== undefined && (fix.speedMps ?? 0) >= profile.courseSpeed
      && (fix.courseAccuracyDegrees === undefined || fix.courseAccuracyDegrees <= 35);
    const routeBearing = aligned && !input.traceOnly
      ? routeBearingAt(route!, traveled!, profile.routeLookAhead, maneuverOffset ?? Infinity) : null;
    // A course across the route needs a few fixes before it turns the map; travelling against the
    // route, or the first course after a stationary start, is never a noise artefact and wins at once.
    // Without a credible route bearing the held map bearing is the reference, with the same patience.
    const reference = routeBearing ?? (this.bearingTrusted && this.bearing !== null ? normalizeBearing(this.bearing) : null);
    const contradiction = reference !== null && courseOk ? Math.abs(angleDelta(reference, fix.course!)) : 0;
    if (fresh) this.contradictions = contradiction > 45 ? this.contradictions + 1 : 0;
    const persistent = !this.bearingTrusted || this.contradictions >= CONTRADICTIONS_BEFORE_COURSE;
    const diverging = routeBearing !== null && contradiction > 45 && (contradiction >= 120 || persistent);
    const courseTarget = courseOk && (contradiction <= 45 || persistent) ? fix.course! : null;
    const target = !input.usable || !moving ? null : diverging ? fix.course! : routeBearing ?? courseTarget;
    // At rest a low, north-up puck hides most southbound departures behind the strip.
    // Orient once per aligned route. This describes the line, so the puck stays a dot
    // and the first observed course is free to contradict it.
    const revision = input.routeRevision ?? 0;
    const firstAlignment = input.usable && !moving && !this.bearingTrusted && routeBearing !== null && this.stationaryRevision !== revision;
    if (firstAlignment) {
      this.stationaryRevision = revision;
      this.bearing = routeBearing;
    } else if (target !== null) {
      if (!this.bearingTrusted || this.bearing === null) this.bearing = target;
      else {
        const delta = angleDelta(normalizeBearing(this.bearing), target);
        if (Math.abs(delta) > profile.bearingDeadBand) this.rotating = true;
        else if (Math.abs(delta) < 0.5) this.rotating = false;
        // A rate limit turns a bend or a junction into a steady rotation instead of a swing.
        const step = recovering ? delta : Math.max(-profile.maxRotation, Math.min(profile.maxRotation, delta * profile.bearingGain));
        if (this.rotating) this.bearing += step;
      }
      this.bearingTrusted = true;
    }
    const bearing = this.bearing ?? 0;

    // Position: route-snapped for cycling/driving while native reports the filtered estimate inside the
    // corridor. A coarse fix keeps the puck on the road instead of alternating between road and fix.
    const useSnapped = input.usable && profile.snapToRoute && aligned && !diverging && input.snapped !== undefined
      && distanceMeters(input.snapped, fix) <= SNAP_SANITY_METERS;
    const base: Coordinate = useSnapped ? input.snapped! : { latitude: fix.latitude, longitude: fix.longitude };

    // Presentation-only lead: bounded to one interval, never through the upcoming maneuver,
    // never on a degraded, recovering or late fix. It never feeds navigation state.
    let center = base;
    let lead = 0;
    if (profile.extrapolate && input.usable && aligned && !diverging && !recovering && !input.traceOnly && speed >= profile.courseSpeed) {
      // The smoothed speed, and at most a third of a full lead more per fix: after a stop or a turn
      // (where the lead shrank to the junction) the lead returns gradually instead of as a leap.
      const full = Math.min(30, this.speed * interval / 1000);
      lead = Math.min(full, this.lead + Math.max(2, full / 3));
      if (useSnapped && route && traveled !== undefined) {
        if (maneuverOffset !== undefined) lead = Math.max(0, Math.min(lead, maneuverOffset - traveled - 3));
        center = pointAt(route, traveled + lead);
      } else if (courseOk) center = offsetCoordinate(base, fix.course!, lead);
      else lead = 0;
    }
    if (fresh || recovering) this.lead = lead;

    // Zoom: speed-aware cruise with hysteresis; turn framing pulls it out, release eases it back.
    const cruiseNow = profile.cruiseZoom(this.speed);
    if (this.cruise === null || Math.abs(cruiseNow - this.cruise) >= 0.3) this.cruise = cruiseNow;
    const northUp = input.northUp === true;
    const pitch = northUp ? NORTH_UP.pitch : profile.pitch;
    const cameraBearing = northUp ? 0 : normalizeBearing(bearing);
    const anchorY = viewport.top + (northUp ? NORTH_UP.anchor : profile.anchor) * Math.max(0, viewport.bottom - viewport.top);
    const anchorX = (viewport.left + viewport.right) / 2;
    const padding = paddingForAnchor(viewport, anchorY, anchorX);
    const size = { width: viewport.width, height: viewport.height };
    const rect: VisibleRect = { left: viewport.left + 16, right: viewport.right - 16, top: viewport.top + 12, bottom: viewport.bottom - 12 };

    let framing: CameraFrame['framing'] = null;
    let targetZoom = this.cruise;
    const upcoming = input.upcoming;
    if (walkingAway && route) {
      // Include a little of the line beyond the pin. This is a framing hint
      // in follow mode only, never a line through an unverified shortcut.
      targetZoom = solveZoom({ center, bearing: cameraBearing, pitch, padding, zoom: this.cruise }, size, rect,
        [pointAt(route, 0), pointAt(route, 15)], 15);
    } else if (upcoming && input.usable && input.alignment !== 'deviating' && !input.traceOnly && route && maneuverOffset !== undefined && traveled !== undefined && framesManeuver(upcoming)) {
      const toManeuver = input.distanceToManeuverMeters ?? Math.max(0, maneuverOffset - traveled);
      const seconds = toManeuver / Math.max(speed, profile.courseSpeed);
      if (this.latchedManeuver !== upcoming.id && seconds <= profile.anticipationSeconds) this.latchedManeuver = upcoming.id;
      if (this.latchedManeuver === upcoming.id) {
        const points = sample(sliceRoute(route, maneuverOffset, maneuverOffset + profile.outgoingMeters), 8);
        const following = input.following;
        if (following && followsClosely(following, profile.typicalSpeed)) {
          const followingOffset = offsetOfIndex(route, following.geometryIndex);
          points.push(...sample(sliceRoute(route, followingOffset, followingOffset + profile.outgoingMeters * 0.6), 6));
        }
        framing = { maneuverId: upcoming.id, points };
        targetZoom = solveZoom({ center, bearing: cameraBearing, pitch, padding, zoom: this.cruise }, size, rect, points, profile.minZoom);
      }
    }
    // On a short screen even a straight start can disappear under the banner. Fit
    // the first stretch and keep a nearby arrival visible as the person sets off.
    // An actual turn always takes priority. Never draw a turn arrow for this fit.
    if (!framing && input.usable && !diverging && routeBearing !== null && route && traveled !== undefined &&
      (!this.bearingTrusted || (upcoming?.type === 'arrive' && route.length - traveled <= DEPARTURE_VIEW_METERS))) {
      const points = sample(sliceRoute(route, traveled, traveled + DEPARTURE_VIEW_METERS), 8);
      if (input.destination && route.length - traveled <= DEPARTURE_VIEW_METERS
        && distanceMeters(input.destination, route.points.at(-1)!) <= 30) points.push(input.destination);
      const departureRect = { ...rect, top: viewport.top + 20, bottom: viewport.bottom - 20 };
      targetZoom = solveZoom({ center, bearing: cameraBearing, pitch, padding, zoom: this.cruise }, size, departureRect, points, 15);
      // Stationary position noise should not alternate between adjacent zoom levels.
      if (!this.bearingTrusted && !firstAlignment && !layoutChanged && this.zoom !== null) targetZoom = Math.min(this.zoom, targetZoom);
    }
    if (this.zoom === null || recovering || firstAlignment) this.zoom = targetZoom;
    else {
      const seconds = Math.max(0.5, Math.min(2, interval / 1000));
      const delta = targetZoom - this.zoom;
      // Zoom out quickly enough to show the junction; ease back in over 2–3 s after the turn.
      const limit = (delta < 0 ? 1.1 : 0.45) * seconds;
      if (Math.abs(delta) >= 0.05) this.zoom += Math.max(-limit, Math.min(limit, delta));
    }

    const kind: PuckKind = !input.usable ? 'retained' : this.bearingTrusted && (!walkingAway || courseOk) ? 'wedge' : 'dot';
    this.frame = {
      key: `${fixMs}:${routeKey}:${input.mode}:${viewportKey}:${input.usable ? 1 : 0}`,
      center, bearing: cameraBearing, pitch, zoom: round(this.zoom, 3), padding,
      durationMs: recovering ? 500 : interval, easing: recovering ? 'ease' : 'linear',
      anchor: { x: anchorX, y: anchorY },
      puck: { coordinate: base, heading: kind === 'wedge' ? normalizeBearing(bearing) : null, kind },
      framing, leadMeters: round(lead, 1),
    };
    return this.frame;
  }
}

const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;
/** At most `count` evenly spread points (always including both ends). */
function sample(points: Coordinate[], count: number): Coordinate[] {
  if (points.length <= count) return [...points];
  return Array.from({ length: count }, (_, i) => points[Math.round(i * (points.length - 1) / (count - 1))]!);
}

/** Largest zoom (≤ pose.zoom, ≥ minZoom) at which every point projects inside `rect`. */
export function solveZoom(pose: CameraPose, size: { width: number; height: number }, rect: VisibleRect, points: Coordinate[], minZoom: number): number {
  for (let zoom = pose.zoom; zoom >= minZoom; zoom -= 0.1) {
    const candidate = { ...pose, zoom };
    if (points.every(point => inside(project(candidate, size, point), rect))) return round(zoom, 2);
  }
  return minZoom;
}

/** Overview: the remaining route, north-up and flat, framed once. */
export function overviewBounds(route: RouteMeasure, traveled: number, position?: Coordinate, destination?: Coordinate): [number, number, number, number] | null {
  const points = sliceRoute(route, traveled, route.length);
  if (position) points.push(position);
  if (destination) points.push(destination);
  if (points.length === 0) return null;
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const point of points) {
    west = Math.min(west, point.longitude); east = Math.max(east, point.longitude);
    south = Math.min(south, point.latitude); north = Math.max(north, point.latitude);
  }
  const pad = 0.0004;
  return [west - pad, south - pad, east + pad, north + pad];
}

/** Follow / free / overview. Gestures enter free at gesture start; fixes and reroutes never leave it. */
export type CameraIntent = 'follow' | 'free' | 'overview';
export type CameraIntentEvent = 'gesture' | 'recenter' | 'overview' | 'reset';
export function nextIntent(current: CameraIntent, event: CameraIntentEvent): CameraIntent {
  switch (event) {
    case 'gesture': return 'free';
    case 'overview': return 'overview';
    case 'recenter': case 'reset': return 'follow';
  }
  return current;
}
