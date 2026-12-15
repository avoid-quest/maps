/** React hook integration on the installed client renderer. No visual or native behavior is inferred. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement, useEffect } from 'react';
import area from '../../../../tests/fixtures/mato/area-castello.json';
import board472 from '../../../../tests/fixtures/mato/board-472.json';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { savedTravel, STOPS_STORAGE_KEY } from '../../../services/saved-travel';
import { useTaskModel } from '../../app/useTaskModel';
import { installMato, settle } from './mato-fake.mjs';

const noOp = () => {};
const root = createEmptyRoot();
mock.module('react-native', () => ({ Keyboard: { dismiss: noOp } }));
mock.module('expo-constants', () => ({ default: { expoConfig: { version: '0.0.0' } } }));
const { useTransit } = await import('../useTransit');
const { lookupDelays } = await import('../useAreaStops');
lookupDelays.settleMs = 60;
Date.now = () => Date.parse('2026-12-15T03:30:00Z');
let answer = name => name === 'Area' ? area : name === 'Board' ? board472 : undefined;
const requests = installMato((name, variables) => answer(name, variables));

// A stop saved with the bundled timetable (GTT stop_id 3019 is public stop 472).
const legacy = { id: '3019', code: '472', name: 'Fermata 472 - CASTELLO', coordinate: { latitude: 45.07063, longitude: 7.68494 }, datasetVersion: '20261212', line: '15' };
const storage = { getItem: async key => key === STOPS_STORAGE_KEY ? JSON.stringify({ version: 1, stops: [legacy] }) : null };
let tasks, transit;
let active = true;
let navigation = { visible: false, snapshot: { status: 'idle' }, transitPlan: null };
const camera = { viewCenter: { latitude: 45.0709, longitude: 7.6858 }, focus: noOp };
function Harness() {
  tasks = useTaskModel();
  transit = useTransit({ tasks, camera, location: { cancel: noOp }, appActive: active, navigation });
  useEffect(() => { void savedTravel.initialize(storage); }, []);
  return null;
}
const render = async (nextActive = active) => {
  active = nextActive;
  await act(async () => { root.render(createElement(Harness)); });
};
const wait = ms => act(async () => { await settle(ms); });

await render(true);
assert.deepEqual(transit.savedTravel.stops.map(item => [item.saved.id, item.line]), [['gtt:472', '15']], 'a legacy save is a MATO stop');
assert.deepEqual(transit.nearbyStops, []);
for (let i = 0; i < 2; i++) { await render(false); await render(true); }
assert.equal(requests.length, 0, 'nothing is requested outside Trasporti');

await act(async () => { tasks.dispatch({ type: 'openTab', tab: 'transit' }); });
assert.equal(transit.nearby.loading, true, 'waiting for the map to settle already counts as loading');
assert.equal(requests.length, 0, 'the request waits for the map to settle');
await wait(120);
assert.equal(requests.length, 1);
assert.equal(requests[0].name, 'Area');
assert.deepEqual(requests[0].variables, { lat: 45.071, lon: 7.686 }, 'MATO receives only the rounded centre');
assert.equal(transit.nearbyStops.length, 15);
assert.deepEqual(transit.nearbyStops.slice(0, 2).map(stop => stop.id), ['gtt:471', 'gtt:472']);
assert.equal(transit.nearby.loading, false);

// Small pans reuse the answer; a new area waits for the map to settle again.
camera.viewCenter = { latitude: 45.0718, longitude: 7.6868 };
await render(); await wait(120);
assert.equal(requests.length, 1, 'a 120 m pan keeps the same stops');
answer = name => name === 'Area' ? new TypeError('Network request failed') : name === 'Board' ? board472 : undefined;
camera.viewCenter = { latitude: 45.0809, longitude: 7.6858 };
await render(); await wait(550);
assert.equal(requests.length, 2);
assert.equal(transit.nearby.error, 'offline');
assert.deepEqual(transit.nearbyStops, [], 'a kilometre away the earlier stops are not offered');
camera.viewCenter = { latitude: 45.0709, longitude: 7.6858 };
await render(); await wait(50);
assert.equal(transit.nearbyStops.length, 15, 'back in the answered area, its stops return without a request');
assert.equal(requests.length, 2);

// A board opens on a line, asks MATO for that stop once, and filters on the device.
const stop = transit.nearbyStops.find(item => item.code === '472');
await act(async () => { transit.openStop(stop, '15'); });
assert.equal(transit.boardLine, '15', 'the requested line stays selected while the board loads');
await wait(450);
assert.equal(requests.at(-1).name, 'Board');
assert.equal(requests.at(-1).variables.id, 'gtt:472');
assert.equal(transit.board.board?.departures.length, 27);
assert.ok(transit.stopLines.includes('15') && transit.stopLines.includes('13'));
const boards = requests.length;
await act(async () => { transit.selectBoardLine('13'); });
assert.equal(transit.boardLine, '13');
await act(async () => { transit.selectBoardLine('99'); });
assert.equal(transit.boardLine, undefined, 'a line the stop does not list is not applied');
assert.equal(requests.length, boards, 'a line filter is applied on the device');

// A failed refresh keeps the last board, says why, and never invents rows.
answer = () => new TypeError('Network request failed');
await act(async () => { transit.board.refresh(); });
await wait(450);
assert.equal(transit.board.offline, true);
assert.equal(transit.board.error, 'Partenze non disponibili senza connessione.');
assert.equal(transit.board.board?.departures.length, 27);

// Leaving the foreground withdraws a pending request.
answer = () => undefined;
await act(async () => { transit.board.refresh(); });
await wait(450);
const pending = requests.at(-1);
await render(false);
assert.equal(pending.signal.aborted, true, 'the background never keeps a board request');
await render(true);
await act(async () => { tasks.dispatch({ type: 'openTab', tab: 'browse' }); });
assert.equal(transit.stop, null);
assert.ok(requests.every(request => request.signal.aborted || request.name !== 'Board' || request !== pending));

// Following a journey checks the boarding stop's own MATO board.
answer = name => name === 'Board' ? board472 : undefined;
const leg = { transitLeg: true, line: '15', fromStop: { id: 'mato:gtt:472', code: '472', name: 'CASTELLO', coordinate: stop.coordinate } };
navigation = {
  visible: true,
  snapshot: { mode: 'transit', status: 'navigating', transit: { phase: 'walk', legIndex: 0, legCount: 2, fetchedAt: Date.now() } },
  transitPlan: { fetchedAt: Date.now(), legs: [{ transitLeg: false }, leg] },
};
await render(true); await wait(450);
assert.equal(transit.follow.stop?.id, 'gtt:472');
assert.equal(transit.follow.board.board?.stop.id, 'gtt:472');
await act(async () => root.unmount());
