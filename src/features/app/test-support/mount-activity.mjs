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
const arrivals = [], stations = [], searches = [], areas = [];
const request = (calls, signal) => new Promise(resolve => calls.push({ signal, resolve }));
const mato = await import('../../../services/mato-transit');
mock.module('../../../services/mato-transit', () => ({
  ...mato, fetchStopBoard: (_, signal) => request(arrivals, signal), fetchAreaStops: (_, signal) => request(areas, signal),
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
const stop = { id: 'gtt:101', code: '101', coordinate: camera.searchCenter, lines: [] };
let search, board, station;
function Harness() {
  const suspend = useRef(noOp);
  const active = useAppActive(visible => { if (!visible) suspend.current(); });
  const tasks = useTaskModel();
  search = useSearch({ tasks, camera, saved: [], location: { cancel: noOp }, sheet: { collapse: noOp },
    appActive: active, navigationVisible: false });
  board = useStopBoard({ stop, active });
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
  arrivals[0].resolve({ departures: ['obsolete'], fetchedAt: Date.now() });
  stations[0].resolve({ rows: ['obsolete'] });
});
assert.equal(searches.length, 2, 'resume a submitted search without typing again');
assert.equal(stations.length, 2, 'an unfinished station request is retried once');
assert.equal(board.board, null, 'an interrupted answer is never shown');
assert.equal(arrivals.length, 2, 'a board interrupted before its first answer asks again on resume');
await act(async () => { board.refresh(); });
assert.equal(arrivals.length, 2, 'a refresh joins the request already running');
await act(async () => {
  searches[1].resolve(Response.json({ features: [] }));
  arrivals[1].resolve({ stop, departures: ['current'], patterns: [], alerts: [], fetchedAt: Date.now() });
  stations[1].resolve({ rows: ['current'], retrievedAt: Date.now() });
});
assert.equal(search.searching, false);
assert.equal(search.frame.settled, true);
assert.deepEqual(board.board.departures, ['current']);
assert.deepEqual(station.board.rows, ['current']);
await act(async () => { app.emit('background'); app.emit('active'); app.emit('background'); });
assert.equal(search.searching, false);
await act(async () => { app.emit('active'); });
assert.deepEqual([searches.length, arrivals.length, stations.length], [2, 2, 2], 'settled rows do not refetch');
await act(async () => root.unmount());
assert.equal(listeners.size, 0);
