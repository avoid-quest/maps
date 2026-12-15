import test from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA_PROFILES, followsClosely, framesManeuver, GuidanceCamera, nextIntent, overviewBounds, type CameraFrame, type CameraInput } from './guidance-camera';
import { LANDSCAPE, maneuverPoint, PHONE, routeFixture, trajectory, TURIN } from './guidance-fixtures';
import { inside, paddingForAnchor, principalPoint, project } from './map-projection';
import { angleDelta, distanceMeters, offsetCoordinate, offsetOfIndex } from './route-measure';

const run = (inputs: CameraInput[]) => { const camera = new GuidanceCamera(); return inputs.map(input => camera.update(input)!); };
const rect = { left: 16, right: PHONE.width - 16, top: PHONE.top + 12, bottom: PHONE.bottom - 12 };
const size = { width: PHONE.width, height: PHONE.height };
const anchorOf = (frame: CameraFrame) => project(frame, size, frame.center)!;

test('a stationary start shows the route ahead around the compass, without claiming a device heading', () => {
  const views = [PHONE, LANDSCAPE, { width: 320, height: 545, top: 150, bottom: 390, left: 0, right: 320 },
    { width: 320, height: 490, top: 180, bottom: 300, left: 0, right: 320 }];
  for (const viewport of views) for (let bearing = 0; bearing < 360; bearing += 15) {
    const fixture = routeFixture([{ bearing, meters: 80 }]);
    const inputs = trajectory(fixture, { mode: 'walk', speed: 0, seconds: 3, course: () => 0, lateralMeters: 3, viewport });
    const camera = new GuidanceCamera();
    const waiting = camera.update({ ...inputs[0]!, route: null, progress: undefined, upcoming: undefined });
    assert.equal(waiting?.bearing, 0);
    const frame = camera.update(inputs[1]!)!;
    const area = { left: viewport.left + 16, right: viewport.right - 16, top: viewport.top + 20, bottom: viewport.bottom - 20 };
    const end = project(frame, viewport, fixture.route.points.at(-1)!)!;
    assert.ok(inside(end, area) && end.y < frame.anchor.y, `route at ${bearing}° fits ahead on ${viewport.width}×${viewport.height}`);
    assert.ok(Math.abs(angleDelta(frame.bearing, bearing)) < 0.1);
    assert.equal(frame.puck.kind, 'dot');
    assert.equal(frame.puck.heading, null);
    assert.equal(frame.framing, null);
    assert.equal(frame.leadMeters, 0);
    assert.ok(distanceMeters(frame.center, inputs[1]!.fix!) < 0.1, 'keep the actual walking offset');
    const still = camera.update(inputs[2]!)!;
    assert.equal(frame.bearing, still.bearing);
    assert.equal(frame.zoom, still.zoom);
  }
});

test('initial route orientation waits for a credible road match and yields to observed motion', () => {
  const fixture = routeFixture([{ bearing: 195, meters: 600 }]);
  for (const mode of ['walk', 'bicycle', 'car'] as const) {
    const inputs = trajectory(fixture, { mode, speed: 0, seconds: 5, course: t => t * 70 });
    const first = inputs[0]!;
    for (const blocked of [{ usable: false }, { traceOnly: true }, { alignment: 'unknown' as const },
      { alignment: 'deviating' as const }, { progress: undefined }, { route: null }]) {
      const current = new GuidanceCamera().update({ ...first, ...blocked })!;
      assert.equal(current.bearing, 0);
      assert.equal(current.puck.heading, null);
    }
    const camera = new GuidanceCamera();
    const initial = camera.update(first)!;
    assert.ok(Math.abs(angleDelta(initial.bearing, 195)) < 0.1);
    const stationary = camera.update({ ...inputs[1]!, fix: { ...inputs[1]!.fix!, speedMps: 0.5 } })!;
    assert.equal(stationary.bearing, initial.bearing, 'ignore stationary GPS courses');
    assert.equal(stationary.puck.kind, 'dot');
    assert.equal(camera.update({ ...inputs[2]!, usable: false })!.key, stationary.key);
    const recovery = camera.update(inputs[2]!)!;
    assert.equal(recovery.bearing, initial.bearing);
    const measured = camera.update({ ...inputs[3]!, fix: { ...inputs[3]!.fix!, speedMps: 4, course: 15 } })!;
    assert.equal(measured.puck.kind, 'wedge');
    assert.ok(Math.abs(angleDelta(measured.bearing, 15)) < 0.1, 'first reliable opposite course wins');
    assert.equal(camera.update(inputs[4]!)!.bearing, measured.bearing, 'a stop does not reset to the route');
  }
});

test('stationary rerouting can frame a replacement on the same fix, without spinning on later fixes', () => {
  const before = routeFixture([{ bearing: 0, meters: 80 }]);
  const after = routeFixture([{ bearing: 190, meters: 80 }], 2);
  const camera = new GuidanceCamera();
  const options = { mode: 'walk' as const, speed: 0, seconds: 1 };
  const initial = camera.update(trajectory(before, options)[0]!)!;
  const rerouted = camera.update({ ...trajectory(after, options)[0]!, routeRevision: 2 })!;
  assert.notEqual(initial.key, rerouted.key);
  assert.ok(Math.abs(angleDelta(rerouted.bearing, 190)) < 0.1);
  assert.ok(inside(project(rerouted, size, after.route.points.at(-1)!), rect));
  assert.equal(camera.recenter()!.bearing, rerouted.bearing);
  const later = trajectory(after, { ...options, speed: 1.4, seconds: 10 });
  for (const input of later.slice(1)) {
    const moving = camera.update({ ...input, routeRevision: 2 })!;
    assert.ok(Math.abs(angleDelta(rerouted.bearing, moving.bearing)) < 0.1);
    assert.ok(inside(project(moving, size, after.route.points.at(-1)!), rect));
  }
});

test('the selected point can be beside the route end, while a distant entrance belongs in overview', () => {
  const fixture = routeFixture([{ bearing: 196, meters: 80 }]);
  const end = fixture.route.points.at(-1)!;
  const nearby = offsetCoordinate(end, 196, 27);
  const distant = offsetCoordinate(end, 196, 400);
  const input = trajectory(fixture, { mode: 'walk', speed: 0, seconds: 1 })[0]!;
  const near = new GuidanceCamera().update({ ...input, destination: nearby })!;
  assert.ok(inside(project(near, size, nearby), rect));
  assert.ok(inside(project(near, size, end), rect));
  const far = new GuidanceCamera().update({ ...input, destination: distant })!;
  assert.ok(far.zoom > near.zoom, 'a distant entrance must not zoom a short walk out of view');
  const [west, south, east, north] = overviewBounds(fixture.route, 0, input.fix, distant)!;
  for (const point of [distant, input.fix!, end]) assert.ok(point.latitude > south && point.latitude < north && point.longitude > west && point.longitude < east);
});

test('a walking departure alert frames the gap to the route without snapping to its start or implying a turn', () => {
  const fixture = routeFixture([{ bearing: 180, meters: 80 }]);
  const inputs = trajectory(fixture, { mode: 'walk', speed: 1.4, seconds: 36, course: () => 0 });
  const frames = run(inputs.map((input, i) => ({
    ...input, walkingAway: i >= 14, progress: inputs[0]!.progress,
    fix: { ...input.fix!, ...offsetCoordinate(TURIN, 0, i * 1.4) },
  })));
  for (const [i, frame] of frames.entries()) {
    if (i < 16) continue;
    assert.equal(frame.framing, null);
    assert.equal(frame.leadMeters, 0);
    assert.ok(distanceMeters(TURIN, frame.center) > 20);
    assert.ok(inside(project(frame, size, TURIN), rect), 'the route start stays on screen behind the moving walker');
  }
});

test('padding draws the camera centre at a low anchor under pitch; bottom padding alone would move it up', () => {
  for (const pitch of [0, 30, 48]) {
    const padding = paddingForAnchor(size, 0.72 * PHONE.height);
    const point = project({ center: TURIN, zoom: 17, bearing: 33, pitch, padding }, size, TURIN)!;
    assert.ok(Math.abs(point.y - 0.72 * PHONE.height) < 0.01 && Math.abs(point.x - PHONE.width / 2) < 0.01);
    const ahead = project({ center: TURIN, zoom: 17, bearing: 0, pitch, padding }, size, offsetCoordinate(TURIN, 0, 50))!;
    assert.ok(ahead.y < point.y, 'a point ahead is drawn above the puck');
  }
  assert.ok(principalPoint(size, { top: 0, right: 0, bottom: 200, left: 0 }).y < PHONE.height / 2, 'bottom padding raises the centre');
});

test('straight cruise: course-up, steady zoom and the puck on its mode anchor', () => {
  const fixture = routeFixture([{ bearing: 20, meters: 900 }]);
  for (const [mode, speed] of [['walk', 1.4], ['bicycle', 5], ['car', 12]] as const) {
    const frames = run(trajectory(fixture, { mode, speed, seconds: 25 }));
    const steady = frames.slice(5);
    const profile = CAMERA_PROFILES[mode];
    const target = PHONE.top + profile.anchor * (PHONE.bottom - PHONE.top);
    for (const frame of steady) {
      assert.ok(Math.abs(angleDelta(frame.bearing, 20)) < 1, `${mode} bearing ${frame.bearing}`);
      assert.equal(frame.pitch, profile.pitch);
      // ±3% of the unobscured height: here exact, the camera centre is the puck.
      assert.ok(Math.abs(anchorOf(frame).y - target) / (PHONE.bottom - PHONE.top) < 0.03);
      assert.equal(frame.puck.kind, 'wedge');
      assert.equal(frame.easing, 'linear');
    }
    assert.ok(Math.max(...steady.map(f => f.zoom)) - Math.min(...steady.map(f => f.zoom)) < 0.01, `${mode} zoom steady`);
    // Lead: none walking; at most one interval (speed × 1 s) for bicycle/car.
    for (const frame of steady) assert.ok(frame.leadMeters <= (mode === 'walk' ? 0 : speed + 0.01));
  }
});

test('bearing across 359°→1° takes the short way and never orbits', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 600 }]);
  const courses = [350, 353, 356, 359, 1, 3, 6, 2, 358, 355];
  const frames = run(trajectory(fixture, { mode: 'car', speed: 10, seconds: courses.length, alignment: 'deviating', course: t => courses[t] }));
  for (let i = 1; i < frames.length; i += 1) assert.ok(Math.abs(angleDelta(frames[i - 1]!.bearing, frames[i]!.bearing)) < 8);
  for (const frame of frames) assert.ok(Math.abs(angleDelta(frame.bearing, 0)) <= 12, `bearing ${frame.bearing}`);
});

test('30 s stationary with noisy courses: no orbiting and no zoom pumping', () => {
  const fixture = routeFixture([{ bearing: 75, meters: 400 }]);
  let seed = 7;
  const noise = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31; };
  const inputs = trajectory(fixture, { mode: 'car', speed: 10, seconds: 36, speedAt: t => t < 6 ? 10 : 0.2 * noise(), course: (_, route) => _ < 6 ? route : noise() * 360 });
  // Stopped fixes jitter around one point.
  for (const input of inputs.slice(6)) Object.assign(input.fix!, offsetCoordinate(inputs[6]!.fix!, noise() * 360, noise() * 4));
  const frames = run(inputs).slice(7);
  assert.ok(frames.every(frame => Math.abs(angleDelta(frames[0]!.bearing, frame.bearing)) < 0.01), 'bearing held');
  assert.ok(Math.max(...frames.map(f => f.zoom)) - Math.min(...frames.map(f => f.zoom)) < 0.06, 'zoom held');
  assert.ok(frames.every(frame => frame.leadMeters === 0), 'no extrapolation while stopped');
});

for (const [mode, speed, window] of [['walk', 1.4, 8], ['bicycle', 5, 10], ['car', 10, 12]] as const) {
  test(`${mode}: turn framing starts ${window} s before the turn and shows the junction and outgoing path`, () => {
    const fixture = routeFixture([{ bearing: 0, meters: 400 }, { bearing: 90, meters: 300, modifier: 'right' }]);
    const inputs = trajectory(fixture, { mode, speed, seconds: Math.ceil(520 / speed) });
    const frames = run(inputs);
    const turn = offsetOfIndex(fixture.route, fixture.maneuvers[1]!.geometryIndex);
    const first = frames.findIndex(frame => frame.framing?.maneuverId === '1:1');
    assert.ok(first > 0);
    const secondsBefore = (turn - inputs[first]!.progress!.traveledMeters) / speed;
    assert.ok(secondsBefore <= window + 0.01 && secondsBefore > window - 1 - 0.01, `${mode} framing began ${secondsBefore.toFixed(1)} s before`);
    // Once the zoom has settled, the junction and outgoing path are inside the unobscured map.
    const framed = frames.slice(first + 2).filter(frame => frame.framing?.maneuverId === '1:1');
    assert.ok(framed.length > 0);
    for (const frame of framed) for (const point of frame.framing!.points) assert.ok(inside(project(frame, size, point), rect), `${mode} framed point outside`);
    // After the turn: the zoom returns to cruise over 2–3 s, not in one jump.
    const after = frames.findIndex((frame, i) => i > first && frame.framing === null);
    const cruise = frames[first - 1]!.zoom;
    const back = frames.findIndex((frame, i) => i >= after && Math.abs(frame.zoom - cruise) < 0.05);
    if (frames[after]!.zoom < cruise - 0.3) assert.ok(back - after >= 2 && back - after <= 4, `${mode} release ${back - after} s`);
  });
}

test('close turns: both junctions are framed', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 300 }, { bearing: 90, meters: 25, modifier: 'right' }, { bearing: 0, meters: 200, modifier: 'left' }]);
  const frames = run(trajectory(fixture, { mode: 'car', speed: 9, seconds: 32 }));
  const framed = frames.filter(frame => frame.framing?.maneuverId === '1:1');
  assert.ok(framed.length > 0);
  const second = maneuverPoint(fixture.maneuvers[2]!);
  for (const frame of framed.slice(2)) {
    assert.ok(frame.framing!.points.some(point => distanceMeters(point, second) < 1), 'second junction included');
    for (const point of frame.framing!.points) assert.ok(inside(project(frame, size, point), rect));
  }
});

test('roundabouts and U-turns are framed; arrival and straight continuations are not', () => {
  assert.ok(framesManeuver({ id: 'a', stepIndex: 1, geometryIndex: 1, type: 'roundabout', exit: 2, modifier: 'right', instruction: '' }));
  assert.ok(framesManeuver({ id: 'a', stepIndex: 1, geometryIndex: 1, type: 'continue', modifier: 'uturn', instruction: '' }));
  assert.ok(!framesManeuver({ id: 'a', stepIndex: 1, geometryIndex: 1, type: 'arrive', instruction: '' }));
  assert.ok(!framesManeuver({ id: 'a', stepIndex: 1, geometryIndex: 1, type: 'new name', modifier: 'straight', instruction: '' }));
});

test('U-turn: the presentation lead never passes the unconfirmed maneuver', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 200 }, { bearing: 180, meters: 200, type: 'continue', modifier: 'uturn' }]);
  const inputs = trajectory(fixture, { mode: 'car', speed: 12, seconds: 18 });
  const frames = run(inputs);
  const turn = offsetOfIndex(fixture.route, fixture.maneuvers[1]!.geometryIndex);
  frames.forEach((frame, i) => {
    const traveled = inputs[i]!.progress!.traveledMeters;
    if (traveled < turn) assert.ok(traveled + frame.leadMeters <= turn - 3 + 0.01 || frame.leadMeters === 0);
  });
});

test('deviation: cycling/driving leave the snapped line; walking always keeps its real offset', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 500 }]);
  const offRoute = run(trajectory(fixture, { mode: 'car', speed: 10, seconds: 4, lateralMeters: 12, alignment: 'deviating' }));
  const aligned = run(trajectory(fixture, { mode: 'car', speed: 10, seconds: 4, lateralMeters: 12 }));
  const walking = run(trajectory(fixture, { mode: 'walk', speed: 1.4, seconds: 4, lateralMeters: 6 }));
  const inputs = trajectory(fixture, { mode: 'car', speed: 10, seconds: 4, lateralMeters: 12 });
  assert.ok(distanceMeters(offRoute[3]!.puck.coordinate, inputs[3]!.fix!) < 0.01);
  assert.ok(distanceMeters(aligned[3]!.puck.coordinate, inputs[3]!.snapped!) < 0.01);
  const walkInputs = trajectory(fixture, { mode: 'walk', speed: 1.4, seconds: 4, lateralMeters: 6 });
  assert.ok(distanceMeters(walking[3]!.puck.coordinate, walkInputs[3]!.fix!) < 0.01);
});

test('degraded fixes stop extrapolation, hold the camera and show a retained puck', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 800 }]);
  const inputs = trajectory(fixture, { mode: 'car', speed: 12, seconds: 8 });
  const camera = new GuidanceCamera();
  const frames = inputs.slice(0, 5).map(input => camera.update(input)!);
  const live = frames[4]!;
  assert.ok(live.leadMeters > 0);
  // The same retained fix, now unusable: no camera move, puck subdued at the accepted position.
  const degraded = camera.update({ ...inputs[4]!, usable: false })!;
  assert.equal(degraded.key, live.key);
  assert.equal(degraded.puck.kind, 'retained');
  assert.ok(distanceMeters(degraded.puck.coordinate, inputs[4]!.fix!) < 0.01);
  // A late fix after the gap eases in without any lead.
  const late = camera.update({ ...inputs[7]!, fix: { ...inputs[7]!.fix!, elapsedMs: inputs[4]!.fix!.elapsedMs! + 9000 } })!;
  assert.equal(late.leadMeters, 0);
  assert.equal(late.easing, 'ease');
});

test('duplicate timestamps return the same frame; arrival is not framed', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 120 }]);
  const inputs = trajectory(fixture, { mode: 'walk', speed: 1.4, seconds: 6, startOffset: 110 });
  const camera = new GuidanceCamera();
  const first = camera.update(inputs[0]!);
  assert.equal(camera.update({ ...inputs[0]!, fix: { ...inputs[0]!.fix!, latitude: inputs[0]!.fix!.latitude + 0.0001 } }), first);
  for (const input of inputs) assert.equal(camera.update(input)!.framing, null);
});

test('intent: a gesture enters free, overview and recenter are explicit; recenter is one ~500 ms move', () => {
  assert.equal(nextIntent('follow', 'gesture'), 'free');
  assert.equal(nextIntent('overview', 'gesture'), 'free');
  assert.equal(nextIntent('free', 'overview'), 'overview');
  assert.equal(nextIntent('free', 'recenter'), 'follow');
  const fixture = routeFixture([{ bearing: 0, meters: 300 }]);
  const camera = new GuidanceCamera();
  const frame = camera.update(trajectory(fixture, { mode: 'walk', speed: 1.4, seconds: 1 })[0]!)!;
  const recenter = camera.recenter()!;
  assert.notEqual(recenter.key, frame.key);
  assert.equal(recenter.durationMs, 500);
  assert.deepEqual([recenter.bearing, recenter.pitch, recenter.zoom], [frame.bearing, frame.pitch, frame.zoom]);
  const bounds = overviewBounds(fixture.route, 100, TURIN)!;
  assert.ok(bounds[0] < bounds[2] && bounds[1] < bounds[3]);
});

test('"Poi" appears only when the following maneuver is within about ten seconds of travel', () => {
  const near = { id: '1:2', stepIndex: 2, geometryIndex: 4, type: 'turn', instruction: '', afterUpcomingMeters: 25, afterUpcomingSeconds: 18 };
  assert.ok(followsClosely(near, 9), 'by distance at driving speed');
  assert.ok(!followsClosely({ ...near, afterUpcomingMeters: 400, afterUpcomingSeconds: 40 }, 9));
  assert.ok(followsClosely({ ...near, afterUpcomingMeters: 400, afterUpcomingSeconds: 8 }, 9), 'by route time');
  assert.ok(!followsClosely(undefined, 9));
});

test('providers without speed or course: kinematics are derived from consecutive fixes for presentation', () => {
  const fixture = routeFixture([{ bearing: 300, meters: 600 }]);
  const inputs = trajectory(fixture, { mode: 'car', speed: 10, seconds: 8, alignment: 'deviating' }).map(input => {
    const { speedMps: _speed, course: _course, courseAccuracyDegrees: _accuracy, ...fix } = input.fix!;
    return { ...input, fix };
  });
  const frames = run(inputs);
  assert.equal(frames[0]!.puck.kind, 'dot', 'no direction before a second fix');
  assert.ok(Math.abs(angleDelta(frames[7]!.bearing, 300)) < 1);
  assert.equal(frames[7]!.leadMeters, 0, 'a deviating course is never extrapolated');
  const aligned = run(inputs.map(input => ({ ...input, alignment: 'aligned' })));
  assert.ok(aligned[7]!.leadMeters > 5, 'derived speed allows the bounded lead on the route');
});

test('stationary replay without platform kinematics: no bearing swings, no lead, no fabricated course (bike and car)', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 400 }, { bearing: 90, meters: 200, modifier: 'right' }]);
  for (const mode of ['bicycle', 'car'] as const) {
    const inputs = trajectory(fixture, { mode, speed: 0, seconds: 30, startOffset: 120, alignment: 'deviating' }).map((input, t) => {
      const { speedMps: _speed, course: _course, courseAccuracyDegrees: _accuracy, ...fix } = input.fix!;
      return { ...input, fix: { ...fix, ...offsetCoordinate(input.fix!, t % 2 ? 90 : 270, 2) } };
    });
    const frames = run(inputs);
    assert.ok(frames.every(frame => frame.bearing === frames[0]!.bearing), `${mode} bearing held`);
    assert.ok(frames.every(frame => frame.leadMeters === 0), `${mode} no lead`);
    assert.ok(frames.every(frame => frame.puck.kind === 'dot'), `${mode} direction stays unknown`);
  }
});

test('landscape side panel: the puck is centred in the map left of the panel and turns are framed there', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 400 }, { bearing: 90, meters: 300, modifier: 'right' }]);
  const view = { width: LANDSCAPE.width, height: LANDSCAPE.height };
  const rectangle = { left: LANDSCAPE.left + 16, right: LANDSCAPE.right - 16, top: LANDSCAPE.top + 12, bottom: LANDSCAPE.bottom - 12 };
  const frames = run(trajectory(fixture, { mode: 'car', speed: 10, seconds: 40, viewport: LANDSCAPE }));
  for (const frame of frames.slice(3)) {
    const puck = project(frame, view, frame.center)!;
    assert.ok(Math.abs(puck.x - (LANDSCAPE.left + LANDSCAPE.right) / 2) < 0.01, `x ${puck.x}`);
    assert.ok(puck.x < LANDSCAPE.right, 'never under the side panel');
    assert.equal(frame.anchor.x, (LANDSCAPE.left + LANDSCAPE.right) / 2);
  }
  const framed = frames.filter(frame => frame.framing).slice(2);
  assert.ok(framed.length > 0);
  for (const frame of framed) for (const point of frame.framing!.points) assert.ok(inside(project(frame, view, point), rectangle), 'junction inside the map left of the panel');
});

test('reroute and route loss invalidate old turn framing even on the same fix', () => {
  const previous = routeFixture([{ bearing: 0, meters: 60 }, { bearing: 90, meters: 100, modifier: 'right' }]);
  const replacement = routeFixture([{ bearing: 0, meters: 40 }, { bearing: 270, meters: 100, modifier: 'left' }], 2);
  const input = { mode: 'car' as const, speed: 10, seconds: 1 };
  const camera = new GuidanceCamera();
  const initial = trajectory(previous, input)[0]!;
  assert.equal(camera.update({ ...initial, route: null })!.framing, null);
  const first = camera.update(initial)!;
  assert.equal(first.framing?.maneuverId, '1:1');
  const rerouted = { ...trajectory(replacement, input)[0]!, routeRevision: 2 };
  const next = camera.update(rerouted)!;
  assert.equal(next.framing?.maneuverId, '2:1');
  assert.notEqual(next.key, first.key);
  assert.equal(next.leadMeters, 0);
  assert.equal(camera.update(rerouted), next);
  const offRoute = camera.update({ ...rerouted, alignment: 'deviating' })!;
  assert.equal(offRoute.framing, null);
  assert.equal(offRoute.leadMeters, 0);
});

test('a reliable opposing course stops projection onto the road before the reroute threshold', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 500 }]);
  const samples = trajectory(fixture, { mode: 'car', speed: 12, seconds: 4, lateralMeters: 12, course: () => 180 });
  const frames = run(samples);
  for (const [index, frame] of frames.entries()) {
    assert.equal(frame.leadMeters, 0);
    assert.ok(distanceMeters(frame.puck.coordinate, samples[index]!.fix!) < 0.1);
    assert.ok(Math.abs(angleDelta(frame.bearing, 180)) < 0.1);
  }
});

test('suspended guidance holds the camera and explicit recenter uses the accepted point without a lead', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 500 }]);
  const inputs = trajectory(fixture, { mode: 'car', speed: 12, seconds: 6, lateralMeters: 9 });
  const camera = new GuidanceCamera();
  const live = inputs.slice(0, 3).map(input => camera.update(input)!).at(-1)!;
  assert.ok(live.leadMeters > 0);
  camera.update({ ...inputs[2]!, usable: false });
  // An error may still receive accepted positions to support retry. None should move the map.
  const held = camera.update({ ...inputs[3]!, usable: false })!;
  assert.equal(held.key, live.key);
  assert.equal(held.puck.kind, 'retained');
  const recentered = camera.recenter()!;
  assert.equal(recentered.leadMeters, 0);
  assert.ok(distanceMeters(recentered.center, inputs[3]!.fix!) < 0.1);
  assert.equal(camera.update(inputs[4]!)!.leadMeters, 0);
  assert.ok(camera.update(inputs[5]!)!.leadMeters > 0);
});

test('a coarse fix inside the corridor keeps the cycling and driving puck on the road', () => {
  const fixture = routeFixture([{ bearing: 30, meters: 600 }]);
  for (const mode of ['bicycle', 'car'] as const) {
    // Native reports the filtered estimate inside the corridor as aligned, whatever its accuracy.
    const samples = trajectory(fixture, { mode, speed: mode === 'car' ? 11 : 5, seconds: 12, accuracy: 35,
      lateralMeters: 0 }).map((input, t) => ({ ...input, fix: { ...input.fix!, ...offsetCoordinate(input.fix!, 120, t % 2 ? 22 : 4) } }));
    const frames = run(samples);
    for (const [t, frame] of frames.entries()) {
      assert.ok(distanceMeters(frame.puck.coordinate, samples[t]!.snapped!) < 0.1, `${mode} ${t}: on the road, not at the fix`);
    }
  }
});

test('one noisy course across the route cannot turn the map; a persistent one can', () => {
  const fixture = routeFixture([{ bearing: 0, meters: 800 }]);
  const flips = new Set([4, 7, 10]);
  const noisy = trajectory(fixture, { mode: 'car', speed: 10, seconds: 14, course: (t, route) => flips.has(t) ? route + 70 : route });
  const frames = run(noisy);
  for (const frame of frames) assert.ok(Math.abs(angleDelta(frame.bearing, 0)) < 3, `bearing ${frame.bearing}`);
  const sustained = trajectory(fixture, { mode: 'car', speed: 10, seconds: 8, course: (t, route) => t >= 3 ? route + 70 : route });
  const turned = run(sustained);
  assert.ok(Math.abs(angleDelta(turned[4]!.bearing, 0)) < 3, 'two contradicting fixes still follow the road');
  assert.ok(Math.abs(angleDelta(turned[7]!.bearing, 70)) < 10, 'a sustained course takes over');
});

test('north-up keeps north at the top, flat, while the puck shows the direction of travel', () => {
  const fixture = routeFixture([{ bearing: 120, meters: 400 }, { bearing: 30, meters: 200, modifier: 'left' }]);
  const inputs = trajectory(fixture, { mode: 'car', speed: 10, seconds: 30 }).map(input => ({ ...input, northUp: true }));
  const camera = new GuidanceCamera();
  const frames = inputs.map(input => camera.update(input)!);
  for (const frame of frames) {
    assert.equal(frame.bearing, 0);
    assert.equal(frame.pitch, 0);
    if (frame.framing) assert.ok(frame.framing.points.every(point => inside(project(frame, size, point), rect)), 'turn framing still fits');
  }
  assert.ok(Math.abs(angleDelta(frames[5]!.puck.heading!, 120)) < 5);
  // Switching orientation eases to the new pose once instead of gliding.
  const switched = camera.update({ ...inputs[29]!, northUp: false, fix: { ...inputs[29]!.fix!, elapsedMs: inputs[29]!.fix!.elapsedMs! + 1000 } })!;
  assert.equal(switched.easing, 'ease');
  assert.ok(switched.pitch > 40);
});
