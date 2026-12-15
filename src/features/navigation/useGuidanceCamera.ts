import { useMemo, useRef } from 'react';
import { liveNavigationPosition, type NavigationSnapshot } from '../../domain/navigation';
import type { Coordinate, RoutePlan } from '../../domain/types';
import type { MapCamera } from '../map/useMapCamera';
import { GuidanceCamera, overviewBounds, type CameraFrame, type CameraIntent, type CameraMode, type GuidanceViewport, type PuckKind } from './guidance-camera';
import { maneuverArrow, traveledFraction, type ManeuverArrow } from './guidance-route';
import { measureRoute, type RouteMeasure } from './route-measure';
import { sessionPlan } from './transit-follow';
import { transitLegBounds } from './transit-map';
import { legFitKey, type GuidanceFit } from './guidance-commands';
import { arrivalMap, roadEndpoints } from './arrival-map';
export type { GuidanceFit } from './guidance-commands';

/** What the map needs during guidance: camera intent and frames, the puck and the route styling. */
export interface GuidanceMapState {
  intent: CameraIntent;
  /** Road and transit walking modes; null while the camera only frames (transit without a fix). */
  mode: CameraMode | null;
  frame: CameraFrame | null;
  /** Overview of the remaining route, framed once per explicit request. */
  overview: GuidanceFit | null;
  /** One fit per confirmed transit leg, initial road calculation or arrival. */
  fit: GuidanceFit | null;
  endpoints?: ReturnType<typeof arrivalMap>;
  puck: { coordinate: Coordinate; heading: number | null; kind: PuckKind } | null;
  /** Muted fraction of the road line, and the arrow through the next junction. */
  route: { fraction: number; arrow: ManeuverArrow | null } | null;
  /** Called at gesture start: enters free immediately, before the region settles. */
  onUserGesture(): void;
}

const ROAD_MODES = new Set<string>(['walk', 'bicycle', 'car']);

/**
 * First-person guidance camera, driven only by accepted native navigation state (no second
 * location stream, no MapLibre auto-tracking). One planner per session; one frame per distinct fix.
 * Transit access, transfer and final walks use the walking camera on the supplied trace when a
 * usable fix exists (still without turn instructions); otherwise the current leg and stop are framed.
 */
export function useGuidanceCamera({ snapshot, camera, viewport, active, transitPlan }: {
  snapshot: NavigationSnapshot; camera: MapCamera; viewport: GuidanceViewport; active: boolean; transitPlan?: RoutePlan | null;
}): GuidanceMapState | null {
  const planner = useRef<{ session: string | null; camera: GuidanceCamera; recenter: number } | null>(null);
  if (!planner.current || planner.current.session !== snapshot.sessionId) {
    planner.current = { session: snapshot.sessionId, camera: new GuidanceCamera(), recenter: camera.guidanceRecenter };
  }
  const transit = snapshot.mode === 'transit' ? snapshot.transit : undefined;
  const plan = transit ? sessionPlan(snapshot, transitPlan ?? null) : null;
  const legIndices = transit ? (transit.sourceLegIndices?.length ? transit.sourceLegIndices : [transit.legIndex]) : null;
  const legKey = legIndices?.join(',') ?? '';
  const legGeometry = useMemo(() => plan && legIndices ? legIndices.flatMap(index => plan.legs[index]?.geometry ?? []) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the leg indices
    [plan, legKey]);
  const walkingLeg = transit && (transit.phase === 'walk' || transit.phase === 'transfer');
  const geometry = transit ? (walkingLeg ? legGeometry : null) : snapshot.route?.geometry;
  const route = useMemo<RouteMeasure | null>(() => geometry && geometry.length > 1 ? measureRoute(geometry) : null, [geometry]);
  const location = snapshot.location;
  const unroutedPosition = geometry?.length ? null : location;
  const endpoints = useMemo(() => arrivalMap(snapshot) ?? roadEndpoints(snapshot),
    // Keep the native marker source stable as positions change on an installed road route.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snapshot.sessionId, snapshot.mode, snapshot.status, snapshot.destination?.latitude, snapshot.destination?.longitude,
      snapshot.routeEnd, snapshot.destinationDistanceMeters, geometry, unroutedPosition]);
  const usable = liveNavigationPosition(snapshot, Date.now());
  const walkingAway = usable && snapshot.status === 'navigating' && snapshot.mode === 'walk' && snapshot.walkingAway;
  const liveRoad = usable && !transit && snapshot.status === 'navigating' && !walkingAway && !snapshot.projectionUncertain;
  const upcoming = liveRoad ? snapshot.upcomingManeuver : undefined;
  const mode: CameraMode | null = snapshot.mode && ROAD_MODES.has(snapshot.mode) ? snapshot.mode as CameraMode
    : walkingLeg && usable ? 'walk' : null;
  const state = planner.current;
  let frame: CameraFrame | null = null;
  if (active && mode && location) {
    frame = state.camera.update(transit ? { mode, fix: location, usable, route, viewport, traceOnly: true } : {
      mode, fix: location, usable, route, routeRevision: snapshot.routeRevision, walkingAway, destination: endpoints?.destination,
      progress: liveRoad ? snapshot.routeProgress : undefined, alignment: liveRoad ? snapshot.alignment : undefined,
      snapped: liveRoad ? snapshot.snappedLocation : undefined, upcoming,
      following: liveRoad ? snapshot.followingManeuver : undefined,
      distanceToManeuverMeters: liveRoad ? snapshot.distanceToManeuverMeters : undefined, viewport, northUp: camera.guidanceNorthUp,
    });
    if (camera.guidanceRecenter !== state.recenter) { state.recenter = camera.guidanceRecenter; frame = state.camera.recenter() ?? frame; }
  }
  // Fits keep clear of every side: the banner, the strip and, in landscape, the side panel.
  const padding = useMemo(() => ({ top: viewport.top + 24, right: viewport.width - viewport.right + 32, bottom: viewport.height - viewport.bottom + 24, left: viewport.left + 32 }), [viewport]);
  const overviewKey = camera.guidanceOverview;
  const traveled = snapshot.routeProgress?.traveledMeters ?? 0;
  // Framed once per explicit request: later progress or a reroute never refits it.
  const planRoute = useMemo(() => plan?.geometry.length ? measureRoute(plan.geometry) : null, [plan]);
  const overviewRoute = transit ? planRoute : route;
  const overview = useMemo<GuidanceFit | null>(() => {
    if (!overviewRoute || overviewKey === 0) return null;
    const bounds = overviewBounds(overviewRoute, transit ? 0 : traveled, location, endpoints?.destination);
    return bounds ? { key: `overview:${overviewKey}`, bounds, padding } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberately frozen until the next request
  }, [overviewKey, overviewRoute !== null]);
  const boarding = transit?.phase === 'board';
  const fit = useMemo<GuidanceFit | null>(() => {
    if (!transit || mode || !plan) return null;
    const bounds = transitLegBounds(snapshot, plan);
    const step = boarding ? `${legKey}:board` : legKey;
    // The user's boarding changes the frame, while a GPS-only alighting hint never does.
    const key = `${legFitKey(snapshot.sessionId, step, camera.guidanceRecenter)}:${viewport.width}x${viewport.height}:${viewport.right}:${viewport.bottom}:${viewport.top}`;
    return bounds ? { key, bounds, padding } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one fit per confirmed leg, recenter or measured viewport
  }, [snapshot.sessionId, transit !== undefined, mode, legKey, boarding, plan, camera.guidanceRecenter, viewport, padding]);
  // Only an installed route for this session can be retained. While waiting for
  // its replacement leave the thin muted trace available for inspection.
  const fraction = snapshot.status === 'navigating' || (snapshot.status === 'location-degraded' && snapshot.routeProgress)
    ? traveledFraction(route, snapshot.routeProgress) : 1;
  const arrow = useMemo(() => !transit && mode ? maneuverArrow(route, upcoming, mode, traveled) : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the arrow follows the maneuver id and coarse progress
    [route, upcoming?.id, mode, transit !== undefined, Math.round(traveled / 2)]);
  const { stopFollowing } = camera;
  const arrival = snapshot.status === 'arrived';
  const puck = frame?.puck ?? (location ? { coordinate: { latitude: location.latitude, longitude: location.longitude }, heading: null, kind: (usable ? 'dot' : 'retained') as PuckKind } : null);
  // Before the first route, show the selected destination and accepted position
  // together. A failure keeps this same fit, and a pan still owns the camera.
  if (active && endpoints && (arrival || (!route && (location || snapshot.status === 'error')))) {
    const key = `${arrival ? 'arrival' : 'start'}:${snapshot.sessionId}:${camera.guidanceRecenter}:${viewport.width}x${viewport.height}:${viewport.top}:${viewport.bottom}:${viewport.right}`;
    return {
      intent: camera.guidanceIntent, mode: null, frame: null, overview: null, puck: arrival ? null : puck, route: null,
      endpoints, fit: { key, bounds: endpoints.bounds, padding }, onUserGesture: stopFollowing,
    };
  }
  if (!active || (!mode && !transit)) return null;
  return {
    intent: camera.guidanceIntent, mode, frame, overview, fit, puck, endpoints,
    route: !transit && route ? { fraction, arrow } : null, onUserGesture: stopFollowing,
  };
}
