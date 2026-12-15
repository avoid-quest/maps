/** React hook integration on the installed client renderer. No visual or native behavior is inferred. */
import assert from 'node:assert/strict';
import { mock, spyOn } from 'bun:test';
import { Root } from 'protobufjs/light';
import schema from '../../../data/gtfs-realtime-schema.json';
import { act, createElement, useEffect } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { bundledManifest } from '../../../transit-data/bundled';
import { serviceTime } from '../../../transit-data/calendar';
import { timetableService } from '../../../transit-data/runtime';
import { savedTravel, STOPS_STORAGE_KEY } from '../../../services/saved-travel';
import { useTaskModel } from '../../app/useTaskModel';

const noOp = () => {};
const root = createEmptyRoot();

let dismissed = 0;
mock.module('react-native', () => ({ Keyboard: { dismiss() { dismissed++; } } }));
mock.module('expo-constants', () => ({ default: { expoConfig: { version: '0.0.0' } } }));
const { useTransit } = await import('../useTransit');
const open = spyOn(timetableService, 'current');
const check = spyOn(timetableService, 'check');
const requests = [];
globalThis.fetch = (url, options) => new Promise(resolve => {
  requests.push({ url: String(url), signal: options.signal, resolve });
});
const monotonic = performance.now.bind(performance);
let offset = 0;
Object.defineProperty(performance, 'now', { value: () => monotonic() + offset });
Date.now = () => serviceTime(bundledManifest.valid_from, 8 * 3600);

const saved = { id: '3019', code: '472', name: 'Fermata 472 - CASTELLO', coordinate: { latitude: 45.07063, longitude: 7.68494 }, datasetVersion: '20261212' };
const storage = { getItem: async key => key === STOPS_STORAGE_KEY ? JSON.stringify({ version: 1, stops: [saved] }) : null };
const focused = [];
let tasks;
let transit;
let active = true;
let navigation = { visible: false, snapshot: { status: 'idle' }, transitPlan: null };
const camera = {
  searchCenter: { latitude: 45.0709, longitude: 7.6858 },
  focus() { focused.push(tasks.getState().details.at(-1)?.kind); },
};
function TransitHarness() {
  tasks = useTaskModel();
  transit = useTransit({ tasks, camera, location: { cancel: noOp }, appActive: active, navigation });
  useEffect(() => { void savedTravel.initialize(storage); }, []);
  return null;
}
async function render(nextActive) {
  active = nextActive;
  await act(async () => { root.render(createElement(TransitHarness)); });
}
function assertNoBoardWork() {
  assert.equal(open.mock.calls.length, 0);
  assert.equal(check.mock.calls.length, 0);
  assert.equal(requests.length, 0);
}
await render(true);
assert.equal(transit.savedTravel.stops.length, 1);
assert.deepEqual(transit.nearbyStops, []);
assertNoBoardWork();
for (let i = 0; i < 3; i++) {
  await render(false);
  await render(true);
  assertNoBoardWork();
}
await act(async () => { tasks.dispatch({ type: 'openTab', tab: 'transit' }); });
const stop = transit.nearbyStops.find(item => item.code === '472');
assert.ok(stop);
assert.ok(transit.savedStop(stop.id));
assertNoBoardWork();
await act(async () => { transit.openStation(transit.nearbyStations[0]); });
assertNoBoardWork(); // The first station visit requires explicit Transitous consent.
await act(async () => { transit.openStop(stop, '15'); });
assert.deepEqual(focused, ['station', 'stop'], 'the task transition precedes camera focus');
assert.equal(dismissed, 2);
assert.equal(transit.boardLine, '15');
assert.ok(transit.board.board?.rows.length, 'the local schedule is available before the network');
assert.ok(transit.board.board.rows.every(row => row.line === '15' && row.realtimeState === 'scheduled'));
assert.ok(requests.length > 0);
const firstRequest = requests[0];
assert.match(firstRequest.url, /trip_update/);
await act(async () => { transit.selectBoardLine('13'); });
assert.ok(transit.board.board?.rows.length);
assert.ok(transit.board.board.rows.every(row => row.line === '13'));
assert.equal(firstRequest.signal.aborted, false, 'a local filter keeps the shared GTT request running');
assert.equal(transit.board.arrivalsLoading, true);
// The provider queue spaces requests by 1.5 s. Let the independent alerts request start.
offset += 2_000;
const feed = Root.fromJSON(schema).lookupType('transit_realtime.FeedMessage');
const bytes = feed.encode(feed.fromObject({ header: { gtfsRealtimeVersion: '2.0', timestamp: Date.now() / 1000 } })).finish();
await act(async () => { firstRequest.resolve(new Response(bytes)); });
assert.equal(transit.board.board.realtime.state, 'ok');
assert.ok(transit.board.board.rows.every(row => row.line === '13'), 'a late feed response honors the current filter');
assert.equal(transit.board.arrivalsLoading, false);
await act(async () => { transit.selectBoardLine(); });
assert.ok(transit.board.board.rows.some(row => row.line !== '13'));
assert.equal(transit.board.board.realtime.state, 'ok');
assert.equal(requests.length, 2, 'one citywide feed and one alerts request across all filter changes');
assert.match(requests[1].url, /alerts/);
assert.equal(firstRequest.signal.aborted, false);
await act(async () => { transit.board.setStopLive(true); });
assert.equal(requests.length, 3);
assert.match(requests[2].url, /palina=472&/);
await act(async () => { transit.board.setStopLive(false); });
assert.ok(requests[2].signal.aborted, 'opting out withdraws only the stop-specific request');
assert.equal(requests[1].signal.aborted, false);
assert.equal(transit.board.board.realtime.state, 'ok');
assert.ok(transit.board.board.rows.every(row => row.gtt.source !== 'stop'));
await act(async () => { tasks.dispatch({ type: 'openTab', tab: 'browse' }); });
assert.equal(requests[1].signal.aborted, true, 'closing cancels the pending alert request');
await act(async () => { for (const request of requests) request.resolve(new Response('', { status: 503 })); });
assert.equal(transit.board.board, null);
assert.equal(transit.board.arrivalsError, '');
assert.equal(transit.board.alerts, null);

// A busy interchange can exhaust its 40-row budget before the planned connection. The follow
// board must reserve that budget for the selected line, including during an access walk.
const leg = {
  transitLeg: true, line: '15',
  fromStop: { id: 'mato:gtt:472', code: '472', coordinate: stop.coordinate },
};
navigation = {
  visible: true,
  snapshot: { mode: 'transit', status: 'navigating', transit: { phase: 'walk', legIndex: 0, legCount: 2, fetchedAt: Date.now() } },
  transitPlan: { fetchedAt: Date.now(), legs: [{ transitLeg: false }, leg] },
};
await render(true);
assert.equal(transit.follow.stop?.id, stop.id);
assert.ok(transit.follow.board.board?.rows.length);
assert.ok(transit.follow.board.board.rows.every(row => row.line === '15'), 'only the connection line competes for the follow board');
await act(async () => { root.unmount(); });
