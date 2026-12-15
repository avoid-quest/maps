/** Actual React hook and command decisions, with synthetic native snapshots. No map or Android UI. */
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { idleNavigation } from '../../../domain/navigation';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { useGuidanceCamera } from '../useGuidanceCamera';
import { pendingGuidanceCommand } from '../guidance-commands';
import { routeFixture, trajectory, PHONE } from '../guidance-fixtures';

const root = createEmptyRoot();
const camera = {
  guidanceIntent: 'follow', guidanceOverview: 0, guidanceRecenter: 0,
  stopFollowing() { camera.guidanceIntent = 'free'; },
  recenter() { camera.guidanceIntent = 'follow'; camera.guidanceRecenter++; },
};
const issued = { frame: null, overview: null, fit: null };
const viewport = { ...PHONE, width: 320, right: 320, top: 124, bottom: 304, height: 500 };
let state;
function Harness({ snapshot, transitPlan }) {
  state = useGuidanceCamera({ snapshot, camera, viewport, transitPlan, active: snapshot.status !== 'stopped' });
  return null;
}
async function render(snapshot, transitPlan = null) {
  await act(async () => root.render(createElement(Harness, { snapshot, transitPlan })));
  const command = state && pendingGuidanceCommand({ ...state, gesture: false }, issued);
  if (command) issued[command.kind] = command.key;
  return command;
}

const point = (latitude, longitude) => ({ latitude, longitude });
const a = point(45.073, 7.678), b = point(45.052, 7.665), c = point(45.05, 7.662), d = point(45.03, 7.63);
const leg = (from, to, transitLeg) => ({
  transitLeg, fromStop: { coordinate: from }, toStop: { coordinate: to }, geometry: transitLeg ? [from, to] : [],
});
const journey = { fetchedAt: 100, legs: [leg(a, b, true), leg(b, c, false), leg(c, d, true)], geometry: [a, b, c, d] };
function trip(phase, legIndex) {
  return render({
    ...idleNavigation, status: 'navigating', mode: 'transit', sessionId: 'trip', manualTransit: true,
    transit: { phase, legIndex, legCount: 3, fetchedAt: 100, sourceLegIndices: [legIndex] },
  }, journey);
}

const first = await trip('board', 0);
assert.equal(first.kind, 'fit');
assert.ok(first.fit.bounds[0] > b.longitude, 'show the boarding stop, not the whole line');
assert.equal(await trip('board', 0), null, 'a repeated snapshot cannot refit');
const ride = await trip('ride', 0);
assert.ok(ride.fit.bounds[0] < b.longitude, 'after confirmation show the ride through its exit');
assert.equal(await trip('alight', 0), null, 'no camera move from an advisory GPS cue');
const transfer = await trip('transfer', 1);
assert.ok(transfer.fit.bounds[0] < c.longitude && transfer.fit.bounds[2] > b.longitude, 'frame untraced transfer stops');
state.onUserGesture();
assert.equal(await trip('board', 2), null);
camera.recenter();
const next = await trip('board', 2);
assert.ok(next.fit.bounds[0] > d.longitude);
assert.equal((await trip('ride', 2)).kind, 'fit');
assert.equal((await trip('board', 2)).kind, 'fit', 'undo returns to the boarding stop');

const arrival = { ...idleNavigation, status: 'arrived', mode: 'transit', sessionId: 'trip', destination: d };
const framed = await render(arrival);
assert.equal(framed.kind, 'fit', 'an arrival has its own frame even after native clears the itinerary');
assert.ok(framed.fit.bounds[0] < d.longitude && framed.fit.bounds[2] > d.longitude);
assert.equal(state.puck, null, 'the destination pin is not a GPS fix');
assert.equal(await render(arrival), null, 'a repeated snapshot cannot refit');
state.onUserGesture();
assert.equal(await render(arrival), null);
camera.recenter();
assert.equal((await render(arrival)).kind, 'fit');

// A route may arrive on the same fix after a manual pan. Only an explicit
// recenter may align that route. Starting a new session clears the old course.
const south = routeFixture([{ bearing: 196, meters: 80 }]);
const start = trajectory(south, { mode: 'walk', speed: 0, seconds: 1 })[0];
const waiting = {
  ...idleNavigation, mode: 'walk', sessionId: 'short-walk', status: 'routing',
  location: { ...start.fix, timestamp: Date.now(), receivedAt: Date.now() }, locationUsable: true,
};
const ready = {
  ...waiting, status: 'navigating', routeRevision: 1, route: { geometry: south.route.points, source: 'OSM', fetchedAt: 100 },
  upcomingManeuver: start.upcoming, alignment: 'aligned', routeProgress: start.progress, snappedLocation: start.snapped,
};
const pending = { ...waiting, sessionId: 'offline', destination: south.route.points.at(-1) };
const startFit = await render(pending);
assert.equal(startFit.kind, 'fit', 'frame the first calculation without inventing a route');
assert.equal(state.endpoints.markers.length, 1);
assert.equal(state.route, null);
const failure = { ...pending, status: 'error', problem: 'route-network', canRetry: true, locationUsable: false };
assert.equal(await render(failure), null, 'the error cannot move the map again');
assert.equal(state.puck.kind, 'retained');
assert.deepEqual(state.endpoints.markers[0].coordinate, [pending.destination.longitude, pending.destination.latitude]);
state.onUserGesture();
assert.equal(await render(pending), null, 'a new attempt respects a pan');
assert.equal(await render(failure), null);
camera.recenter();
assert.equal((await render(failure)).kind, 'fit', 'recenter also works without a route');
assert.equal((await render({ ...pending, sessionId: 'replacement', destination: b })).kind, 'fit');
assert.deepEqual(state.endpoints.markers[0].coordinate, [b.longitude, b.latitude], 'the new session owns the marker');
assert.equal((await render(waiting)).frame.bearing, 0);
assert.equal(state.endpoints, null, 'no target survives into a session that supplied none');
state.onUserGesture();
assert.equal(await render(ready), null, 'a late route cannot take back a pan');
assert.equal(state.puck.kind, 'dot');
assert.equal(state.puck.heading, null);
camera.recenter();
assert.ok(Math.abs((await render(ready)).frame.bearing - 196) < 0.1);
camera.guidanceIntent = 'overview';
camera.guidanceOverview++;
assert.equal((await render(ready)).kind, 'overview');
assert.equal(await render({ ...ready, routeRevision: 2 }), null, 'a replacement never refits overview');
camera.recenter();
assert.equal((await render(ready)).frame.puck.kind, 'dot');
assert.equal(await render({ ...ready, status: 'location-degraded' }), null);
assert.equal(state.puck.kind, 'retained');
const restored = await render({ ...ready, sessionId: 'resumed', location: { ...ready.location, elapsedMs: 42_000 } });
assert.ok(Math.abs(restored.frame.bearing - 196) < 0.1, 'a stationary restored session frames the route');
const activeWalk = {
  ...waiting, mode: 'transit', sessionId: 'access-walk', status: 'navigating',
  transit: { phase: 'walk', legIndex: 0, legCount: 1, fetchedAt: 100 },
};
const access = await render(activeWalk, { fetchedAt: 100, geometry: south.route.points, legs: [{ geometry: south.route.points }] });
assert.equal(access.frame.bearing, 0, 'transit traces supply no walking direction');
assert.equal(access.frame.puck.kind, 'dot');
assert.equal(state.endpoints, null);

const road = routeFixture([{ bearing: 0, meters: 90 }, { bearing: 90, meters: 400, modifier: 'right' }]);
const updates = trajectory(road, { mode: 'car', seconds: 10, speed: 9 });
function position(index, status = 'navigating', ageMs = 0, projectionUncertain = false) {
  const move = updates[index];
  return render({
    ...idleNavigation, mode: 'car', sessionId: 'road', status, location: { ...move.fix, receivedAt: Date.now() - ageMs }, locationUsable: true, routeRevision: 1,
    route: { geometry: road.route.points, source: 'OSM', fetchedAt: 100 }, upcomingManeuver: move.upcoming,
    distanceToManeuverMeters: move.distanceToManeuverMeters, alignment: move.alignment, routeProgress: move.progress, snappedLocation: move.snapped, projectionUncertain,
  });
}
assert.equal(await position(0, 'navigating', 45_000), null, 'a stale bridge replay cannot move the map');
assert.equal(state.puck.kind, 'retained');
assert.equal(state.route.arrow, null);
camera.recenter();
assert.equal((await position(0, 'navigating', 45_000)).kind, 'frame', 'explicit recenter may inspect a retained position');
assert.equal((await position(0)).kind, 'frame');
assert.equal((await position(1)).kind, 'frame');
assert.equal(await position(1), null);
assert.equal(await position(2, 'error'), null);
assert.equal(state.puck.kind, 'retained');
assert.equal(state.route.arrow, null);
assert.equal(state.route.fraction, 1, 'a failed replacement keeps only the muted route trace');
camera.guidanceIntent = 'overview';
camera.guidanceOverview++;
assert.equal((await position(3, 'error')).kind, 'overview');
assert.equal(await position(4, 'error'), null);
state.onUserGesture();
assert.equal(await position(5), null, 'online recovery does not undo a pan');
camera.recenter();
const resume = await position(6);
assert.equal(resume.kind, 'frame');
assert.equal(resume.frame.durationMs, 500);
assert.ok(state.route.arrow);
const uncertain = await position(7, 'navigating', 0, true);
assert.equal(uncertain.kind, 'frame', 'the accepted raw position still tracks');
assert.equal(uncertain.frame.leadMeters, 0);
assert.equal(uncertain.frame.framing, null);
assert.equal(state.route.arrow, null);
assert.deepEqual(uncertain.frame.center, point(updates[7].fix.latitude, updates[7].fix.longitude));
state.onUserGesture();
assert.equal(await position(8), null, 'a new confident match does not undo a pan');
assert.ok(state.route.arrow);
const end = { ...idleNavigation, status: 'arrived', sessionId: 'road', destination: b, mode: 'car' };
assert.equal(await render(end), null, 'a pan while travelling still owns the map on arrival');
camera.recenter();
assert.equal((await render(end)).kind, 'fit');
assert.equal(await render({ ...idleNavigation, status: 'stopped' }), null);
await act(async () => root.unmount());
