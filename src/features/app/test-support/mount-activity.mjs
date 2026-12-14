/** Actual React effects with a controlled AppState and no network or native bindings. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement, useRef } from 'react';
import { prepareIndex } from '../../../services/place-index';
import { searchPreferences } from '../../../services/search-preferences';
import { useTaskModel } from '../useTaskModel';
import { createEmptyRoot } from './empty-root.mjs';

const listeners = new Set();
const noOp = () => {};
const app = {
  currentState: 'active',
  addEventListener(_, listener) {
    listeners.add(listener);
    return { remove() { listeners.delete(listener); } };
  },
  emit(next) {
    app.currentState = next;
    for (const listener of listeners) listener(next);
  },
};
mock.module('react-native', () => ({ AppState: app, Keyboard: { dismiss: noOp } }));
const status = { meta: {}, refresh: {} };
mock.module('../../../transit-data/runtime', () => ({
  timetableService: { status: () => status, subscribe: () => noOp, check: noOp },
}));
const arrivals = [], stations = [], searches = [];
const request = (calls, signal) => new Promise(resolve => calls.push({ signal, resolve }));
mock.module('../../../services/transit', () => ({
  ARRIVALS_REFRESH_MS: 60_000,
  getScheduledBoard: async () => ({ rows: ['schedule'] }),
  getStopBoard: (_, options) => request(arrivals, options.signal),
  getTransitAlerts: noOp, updateSchedulesNow: noOp, RealtimeUnavailableError: class extends Error {},
}));
// Provider spacing uses monotonic time. Advance it explicitly without waiting on timers.
let now = 0;
Object.defineProperty(performance, 'now', { value: () => now });
globalThis.fetch = (_, options) => request(searches, options.signal);
const { useAppActive } = await import('../useAppActive');
const { useSearch } = await import('../../search/useSearch');
const { useStopBoard } = await import('../../transit/useStopBoard');
const { useProviderBoard } = await import('../../transit/useProviderBoard');
await Promise.all([prepareIndex(), searchPreferences.initialize({ getItem: async () => null })]);
const root = createEmptyRoot();
const camera = { searchCenter: { latitude: 45.07, longitude: 7.68 }, searchHere: noOp, touch: noOp };
const stop = { id: 'stop', code: '101', coordinate: camera.searchCenter };
let search, board, station;
function Harness() {
  const suspend = useRef(noOp);
  const active = useAppActive(visible => { if (!visible) suspend.current(); });
  const tasks = useTaskModel();
  search = useSearch({ tasks, camera, saved: [], location: { cancel: noOp }, sheet: { collapse: noOp },
    appActive: active, navigationVisible: false });
  board = useStopBoard({ stop, active, alerts: false });
  station = useProviderBoard({ identity: 'station', active, enabled: true, load: signal => request(stations, signal) });
  suspend.current = () => { search.suspend(); board.suspend(); station.suspend(); };
  return null;
}

await act(async () => root.render(createElement(Harness)));
await act(async () => { search.focus(); });
await act(async () => { search.changeQuery('Biblioteca di prova'); search.submit(); });
assert.deepEqual([searches.length, arrivals.length, stations.length], [1, 1, 1]);
await act(async () => {
  app.emit('background');
  assert.ok(searches[0].signal.aborted && arrivals[0].signal.aborted && stations[0].signal.aborted, 'suspend synchronously');
  app.emit('active');
  app.emit('active');
  now += 2_000;
  searches[0].resolve(Response.json({ features: [] }));
  arrivals[0].resolve({ rows: ['obsolete'], realtime: {} });
  stations[0].resolve({ rows: ['obsolete'] });
});
assert.equal(searches.length, 2, 'resume a submitted search without typing again');
assert.equal(stations.length, 2, 'an unfinished station request is retried once');
assert.deepEqual(board.board.rows, ['schedule'], 'the local schedule survives interruption');
await act(async () => { board.refreshArrivals(); });
assert.equal(arrivals.length, 2, 'the visible board accepts refresh again');
await act(async () => {
  searches[1].resolve(Response.json({ features: [] }));
  arrivals[1].resolve({ rows: ['current'], realtime: {}, generatedAt: Date.now() });
  stations[1].resolve({ rows: ['current'], retrievedAt: Date.now() });
});
assert.equal(search.searching, false);
assert.equal(search.frame.settled, true);
assert.deepEqual(board.board.rows, ['current']);
assert.deepEqual(station.board.rows, ['current']);
await act(async () => { app.emit('background'); app.emit('active'); app.emit('background'); });
assert.equal(search.searching, false);
await act(async () => { app.emit('active'); });
assert.deepEqual([searches.length, arrivals.length, stations.length], [2, 2, 2], 'settled rows do not refetch');
await act(async () => root.unmount());
assert.equal(listeners.size, 0);
