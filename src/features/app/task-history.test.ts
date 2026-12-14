import test from 'node:test';
import assert from 'node:assert/strict';
import { createTaskHistory, lockContent, type CameraBookmark } from './task-history';
import { initialTaskState, taskReducer, type TaskAction } from './task-model';

const point = { latitude: 45.071, longitude: 7.686 };
const place = { id: 'm', name: 'Museo', coordinate: point, attributions: [], source: 'Test' };
const view: CameraBookmark = { center: point, searchCenter: point, areaChanged: true, zoom: 14.8 };
const stop = { id: 's', name: 'Castello', code: '472', coordinate: point, lines: ['13'] };

function setup() {
  let state = initialTaskState;
  const history = createTaskHistory(state);
  return {
    dispatch: (action: TaskAction, camera = view) => {
      state = taskReducer(state, action);
      return history.move(state, camera);
    },
    page: history.current,
  };
}

test('return from planning to a deep list restores the snap, exact offset and pre-selection camera', () => {
  const { dispatch, page } = setup();
  dispatch({ type: 'editQuery' });
  page().snap = 'full';
  page().scroll.current = 1136;
  const list = page();
  dispatch({ type: 'openPlace', place });
  assert.equal(page().snap, null);
  const closeUp = { ...view, zoom: 16, areaChanged: false };
  dispatch({ type: 'beginRoute', viewport: point, locating: false }, closeUp);
  dispatch({ type: 'editEndpoint', endpoint: 'origin' });
  assert.equal(dispatch({ type: 'back' }), undefined, 'an editor never commands the camera on cancel');
  assert.deepEqual(dispatch({ type: 'back' }), closeUp);
  assert.deepEqual(dispatch({ type: 'closeTopTask' }), view);
  assert.equal(page(), list);
  assert.equal(page().scroll.current, 1136);
  assert.equal(page().snap, 'full');
  dispatch({ type: 'openTab', tab: 'browse' });
  dispatch({ type: 'focusSearch' });
  assert.notEqual(page(), list);
  assert.equal(page().scroll.current, 0);
});

test('a different selection replaces details without losing the underlying root, and close keeps the map', () => {
  const { dispatch, page } = setup();
  dispatch({ type: 'openTab', tab: 'saved' });
  const list = page();
  dispatch({ type: 'openPlace', place });
  dispatch({ type: 'openPlace', place: { ...place, id: 'p' } }, { ...view, zoom: 17 });
  assert.deepEqual(dispatch({ type: 'back' }), view);
  assert.equal(page(), list);
  dispatch({ type: 'openPlace', place });
  assert.equal(dispatch({ type: 'openTab', tab: 'browse' }), undefined);
  assert.notEqual(page(), list);
});

test('each local lookup has its own pages and retains the most recent four return paths', () => {
  const { dispatch, page } = setup();
  const levels = [];
  dispatch({ type: 'editQuery' });
  for (let depth = 1; depth <= 12; depth++) {
    const list = page();
    assert.equal(list.scroll.current, 0);
    list.scroll.current = depth * 80;
    dispatch({ type: 'openPlace', place: { ...place, kind: 'street' } });
    const detail = page();
    detail.snap = 'full';
    const focused = { ...view, exploration: 1, zoom: depth + 5 };
    levels.push({ list, detail, focused });
    dispatch({ type: 'followUpSearch' }, focused);
  }
  for (const { list, detail, focused } of levels.slice(-4).reverse()) {
    assert.deepEqual(dispatch({ type: 'back' }, { ...view, exploration: 1 }), focused);
    assert.equal(page(), detail);
    assert.equal(page().snap, 'full');
    dispatch({ type: 'closeTopTask' });
    assert.equal(page(), list);
  }
  dispatch({ type: 'back' });
  assert.equal(page().key, 'browse');
});

test('a gesture during a stop lookup wins over the old camera while the old search area returns', () => {
  const { dispatch } = setup();
  dispatch({ type: 'openTab', tab: 'saved' });
  dispatch({ type: 'followUpSearch' }, { ...view, areaChanged: false, exploration: 1 });
  const elsewhere = { latitude: 45.046, longitude: 7.656 };
  const moved = { center: elsewhere, searchCenter: elsewhere, zoom: 16, exploration: 2, areaChanged: false };
  assert.deepEqual(dispatch({ type: 'back' }, moved), { ...moved, searchCenter: point, areaChanged: true });
});

test('lowering boards restores their actions while the list behind them keeps its position', () => {
  for (const root of ['transit', 'saved', 'search'] as const) {
    const { dispatch, page } = setup();
    dispatch(root === 'search' ? { type: 'editQuery' } : { type: 'openTab', tab: root });
    const list = page();
    list.scroll.current = 920;
    lockContent(list);
    dispatch({ type: 'openStop', stop });
    const board = page();
    const moves: number[] = [];
    Object.assign(board.scroll, { current: 1220, reveal: true, move: (y: number) => moves.push(y) });
    lockContent(board);
    assert.deepEqual(moves, [0]);
    assert.equal(board.scroll.current, 0);
    assert.equal(board.scroll.reveal, false);
    dispatch({ type: 'back' });
    assert.equal(page(), list);
    assert.equal(list.scroll.current, 920);
  }
});

test('a board opened from a journey has its own controls and never scrolls the route behind it', () => {
  const { dispatch, page } = setup();
  dispatch({ type: 'beginRoute', viewport: point, destination: place, locating: false });
  const plan = page();
  plan.scroll.current = 501;
  dispatch({ type: 'openJourneyStop', stop });
  assert.notEqual(page(), plan);
  page().scroll.current = 711;
  lockContent(page());
  assert.equal(page().scroll.current, 0);
  dispatch({ type: 'back' });
  assert.equal(page(), plan);
  assert.equal(plan.scroll.current, 501);
  lockContent(plan);
  assert.equal(plan.scroll.current, 0);
});

test('looking at a map label is reversible unless the user moved the map in the meantime', () => {
  const start = { ...view, exploration: 5 };
  const zoomed = { ...start, zoom: 17 };
  const { dispatch } = setup();
  dispatch({ type: 'openPlace', place }, start);
  assert.deepEqual(dispatch({ type: 'back' }, zoomed), start);
  dispatch({ type: 'openPlace', place }, start);
  dispatch({ type: 'openPlace', place: { ...place, id: 'm2' } }, zoomed);
  assert.deepEqual(dispatch({ type: 'openTab', tab: 'browse' }, zoomed), start);
  dispatch({ type: 'openPlace', place }, start);
  assert.equal(dispatch({ type: 'back' }, { ...zoomed, exploration: 6 }), undefined);
  dispatch({ type: 'openPlace', place }, start);
  dispatch({ type: 'beginRoute', viewport: point, locating: false }, zoomed);
  assert.equal(dispatch({ type: 'openTab', tab: 'browse' }, zoomed), undefined, 'closing the planner is a new map choice');
});
