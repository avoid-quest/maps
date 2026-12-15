import test from 'node:test';
import assert from 'node:assert/strict';
import car from '../../../tests/android-qa/gps/routes/car.json';
import bicycle from '../../../tests/android-qa/gps/routes/bicycle.json';
import { generateTrace, type RouteFixture } from '../../../tests/android-qa/gps/trace';
import type { Coordinate } from '../../domain/types';
import type { GuidanceManeuver } from '../../domain/navigation';
import { GuidanceCamera, type CameraInput } from './guidance-camera';
import { PHONE } from './guidance-fixtures';
import { angleDelta, bearingDegrees, distanceMeters, measureRoute, pointAt, type RouteMeasure } from './route-measure';

/**
 * Host replay of the synthetic urban GNSS traces (tests/android-qa/gps) through the camera planner.
 * A minimal stand-in for the native session snaps each noisy fix within the current step and
 * advances steps the way Ferrostar's entry-and-snapped-exit rule does (within 30 m of the step end,
 * then at least 5 m into the next step), and reports the corridor alignment. The noisy course is
 * passed through as an NMEA receiver reports it (30° accuracy). The native position filter is not
 * modelled here (see PositionFilterTest), so this isolates the presentation rules.
 */
function project(route: RouteMeasure, point: Coordinate, from: number, to: number) {
  let best = { offset: Infinity, along: from };
  const k = Math.cos(point.latitude * Math.PI / 180);
  for (let i = 0; i + 1 < route.points.length; i += 1) {
    if (route.cumulative[i + 1]! < from || route.cumulative[i]! > to) continue;
    const a = route.points[i]!; const b = route.points[i + 1]!;
    const bx = (b.longitude - a.longitude) * k; const by = b.latitude - a.latitude;
    const px = (point.longitude - a.longitude) * k; const py = point.latitude - a.latitude;
    const length2 = bx * bx + by * by;
    const t = length2 > 0 ? Math.max(0, Math.min(1, (px * bx + py * by) / length2)) : 0;
    const offset = Math.hypot(px - t * bx, py - t * by) * 111_195;
    const along = Math.min(to, Math.max(from, route.cumulative[i]! + t * (route.cumulative[i + 1]! - route.cumulative[i]!)));
    if (offset < best.offset) best = { offset, along };
  }
  return best;
}

function replay(fixture: RouteFixture, mode: 'car' | 'bicycle') {
  const route = measureRoute(fixture.routes[0]!.geometry.coordinates.map(([longitude, latitude]) => ({ latitude, longitude })));
  const steps = fixture.routes[0]!.legs.flatMap(leg => leg.steps);
  let along = 0;
  const maneuvers: GuidanceManeuver[] = steps.map((step, k) => {
    const at = along; along += step.distance;
    const geometryIndex = route.cumulative.findIndex(value => value >= at - 0.5);
    return { id: `1:${k}`, stepIndex: k, geometryIndex: Math.max(0, geometryIndex), type: step.maneuver.type,
      ...(step.maneuver.modifier ? { modifier: step.maneuver.modifier as GuidanceManeuver['modifier'] } : {}), instruction: `Passo ${k}` };
  });
  const offsets = maneuvers.map(m => route.cumulative[m.geometryIndex]!);
  const end = (k: number) => offsets[k + 1] ?? route.length;
  const trace = generateTrace(fixture, 1);
  const camera = new GuidanceCamera();
  let step = 0;
  let entered = false;
  return trace.fixes.map(fix => {
    let snap = project(route, fix, offsets[step]!, end(step));
    entered ||= distanceMeters(fix, pointAt(route, end(step))) <= 30;
    while (entered && step + 2 < maneuvers.length) {
      const next = project(route, fix, offsets[step + 1]!, end(step + 1));
      if (next.along < offsets[step + 1]! + 5 || next.offset > snap.offset) break;
      step += 1; snap = next;
      entered = distanceMeters(fix, pointAt(route, end(step))) <= 30;
    }
    const snapped = pointAt(route, snap.along);
    const upcoming = maneuvers[step + 1];
    const input: CameraInput = {
      mode, usable: true, route, routeRevision: 1, viewport: PHONE,
      fix: { latitude: fix.latitude, longitude: fix.longitude, accuracyMeters: 5, timestamp: 1_800_000_000_000 + fix.t * 1000,
        elapsedMs: 10_000 + fix.t * 1000, speedMps: fix.speed, ...(fix.speed >= 1 ? { course: fix.course, courseAccuracyDegrees: 30 } : {}) },
      progress: { traveledMeters: snap.along, routeLengthMeters: route.length, segmentIndex: 0, stepIndex: step },
      alignment: snap.offset <= 45 ? 'aligned' : 'unknown', snapped, upcoming,
      distanceToManeuverMeters: upcoming ? Math.max(0, offsets[step + 1]! - snap.along) : undefined,
    };
    const frame = camera.update(input)!;
    // Where the snap itself is wrong (the stand-in missed a step advance), the true course points
    // elsewhere and drawing the fix is right; only a snap that agrees with the true direction counts.
    const roadBearing = bearingDegrees(pointAt(route, Math.max(0, snap.along - 5)), pointAt(route, Math.min(route.length, snap.along + 5)));
    return { fix, frame, snapped, aligned: input.alignment === 'aligned' && Math.abs(angleDelta(roadBearing, fix.truth.course)) < 30 };
  });
}

for (const [name, fixture] of [['car', car], ['bicycle', bicycle]] as const) {
  test(`${name}: a noisy urban trace keeps the puck on the road and the map from swinging`, () => {
    const frames = replay(fixture as unknown as RouteFixture, name);
    let swings = 0; let offRoad = 0;
    for (const [i, { frame, snapped, aligned, fix }] of frames.entries()) {
      if (aligned && distanceMeters(frame.puck.coordinate, snapped) > 0.5) offRoad += 1;
      const previous = frames[i - 1];
      // A swing: the map turns by more than 25° in one fix on a road the traveller follows straight
      // from five seconds before to three seconds after (a turn may be anticipated at a junction).
      const window = frames.slice(Math.max(0, i - 5), i + 4);
      const straight = i >= 5 && window.every(other => other.fix.truth.speed > 0.5 && Math.abs(angleDelta(other.fix.truth.course, fix.truth.course)) < 15);
      if (previous && fix.t - previous.fix.t === 1 && straight && Math.abs(angleDelta(previous.frame.bearing, frame.bearing)) > 25) swings += 1;
    }
    // Multipath courses (±40°) and the reacquisition after the tunnel must not turn the map.
    assert.equal(swings, 0, `${swings} camera swings on a straight road`);
    // At most the one fix where a corrected snap catches up with a course that already took over.
    assert.ok(offRoad <= 1, `${offRoad} aligned frames drew the puck off the road`);
  });
}
