import test from 'node:test';
import assert from 'node:assert/strict';
import type { Place, Stop } from '../../domain/types';
import { parseRoadRoute } from '../../services/routing';
import { placeCatalog } from '../../services/place-catalog';
import { createScrollRestore } from '../../ui/sheet-position';
import { createRouteSessions, planningQuery } from '../planner/route-sessions';
import { routeQueryKey, selectedRoute } from '../planner/route-state';
import { createTaskHistory } from './task-history';
import { detailKey, initialTaskState, plannerTask, taskReducer, topTask, type TaskAction, type TaskState } from './task-model';
import { encodeTask, resumeTask, type TaskSnapshot } from './task-resume';
import { createTaskStore } from './task-store';

const now = Date.parse('2026-11-15T12:30:00Z');
const start = { latitude: 45.069, longitude: 7.688 };
const center = { latitude: 45.07047, longitude: 7.68568 };
const view = { center, searchCenter: start, zoom: 17, areaChanged: true };
const square: Place = { id: 'square', name: 'Piazza Castello', coordinate: center, source: 'Test', attributions: ['Test'] };
const stop: Stop = { id: 'gtt:471', code: '471', name: 'Castello', lines: ['13'], coordinate: center };
const open: TaskAction[] = [{ type: 'focusSearch' }, { type: 'openPlace', place: square }];
const route: TaskAction[] = [...open, { type: 'beginRoute', viewport: center, locating: false }, { type: 'setOrigin', coordinate: start }];
const plan = parseRoadRoute({ code: 'Ok', routes: [{
  duration: 100, distance: 125, geometry: { coordinates: [[start.longitude, start.latitude], [center.longitude, center.latitude]] },
  legs: [{ steps: [{ name: 'Via Roma', distance: 125, maneuver: { type: 'turn', modifier: 'right', location: [start.longitude, start.latitude] } }] }],
}] }, 'walk', now);
function make(actions: TaskAction[]): TaskSnapshot {
  const history = createTaskHistory(initialTaskState);
  const state = actions.reduce<TaskState>((current, action) => {
    const next = taskReducer(current, action);
    history.move(next, view);
    if (action.type === 'focusSearch') {
      history.current().snap = 'full';
      history.current().scroll = { key: 'rows', current: 487, move: () => { throw new Error('never serialize'); } };
    }
    return next;
  }, initialTaskState);
  return { state, pages: history.pages(), query: 'Castello', editor: 'Via Nizza', filters: [{ stop, line: '13' }], view, preview: () => ({ plan, savedSourceKey: null }) };
}
const roundTrip = (input: TaskSnapshot) => resumeTask(encodeTask(input, now), now + 30_000)!;

test('a saved point with a disputed position can be inspected but cannot reopen a route to that pin', () => {
  const place = placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33')!;
  const saved: TaskAction[] = [{ type: 'openTab', tab: 'saved' }, { type: 'openPlace', place }];
  const detail = topTask(roundTrip(make(saved)).state);
  assert.ok(detail.kind === 'place' && detail.place.id === place.id);
  const destination = make([...saved, { type: 'beginRoute', viewport: start, locating: false }]);
  const recovered = roundTrip(destination);
  assert.equal(topTask(recovered.state).kind, 'place');
  assert.deepEqual(recovered.routes, []);
  const origin = make([...open, { type: 'beginRoute', viewport: start, locating: false }, { type: 'setOriginPlace', place }]);
  assert.equal(plannerTask(roundTrip(origin).state)?.origin.ready, false);
});

test('a saved trip created before an address correction returns to Viaggi, including if the origin was disputed', () => {
  const place = placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33')!;
  for (const [from, to] of [[place, square], [square, place]] as const) {
    const input = make([{ type: 'restoreJourney', destination: { ...square, id: 'saved-journey-destination', name: to.name, coordinate: to.coordinate },
      origin: { coordinate: from.coordinate, label: from.name }, travel: { mode: 'walk', transitTime: { kind: 'now' } } }]);
    const recovered = roundTrip(input);
    assert.deepEqual(topTask(recovered.state), { kind: 'saved', section: 'journey' });
    assert.deepEqual(recovered.routes, []);
  }
});

test('a same-task relaunch restores a selected place, Back stack, scroll and rounded search area', () => {
  const restored = roundTrip(make(open));
  assert.equal(restored.query, 'Castello');
  assert.equal(restored.editor, '');
  assert.deepEqual(restored.view, { ...view, center: { latitude: 45.07, longitude: 7.686 }, zoom: 16 });
  const state = restored.state;
  const store = createTaskStore(() => {}, state);
  const history = createTaskHistory(state, restored.pages);
  assert.deepEqual(topTask(state), { kind: 'place', place: square });
  store.dispatch({ type: 'back' });
  assert.deepEqual(history.move(store.getState(), restored.view), restored.view);
  assert.equal(topTask(store.getState()).kind, 'search');
  assert.equal(history.current().scroll.current, 487);
  assert.equal(history.current().snap, 'full');
  store.dispatch({ type: 'back' });
  assert.equal(encodeTask({ ...make(open), state: store.getState() }), null, 'closing drops the staged query');
});

test('step inspection and endpoint drafts resume without overwriting saves or replaying a route request', () => {
  for (const extra of [[{ type: 'openSteps' }, { type: 'showStep', index: 0 }], [{ type: 'editEndpoint', endpoint: 'destination' }]] as TaskAction[][]) {
    const restored = roundTrip(make([...route, ...extra]));
    const planner = plannerTask(restored.state)!;
    if (planner.editing) assert.equal(restored.editor, 'Via Nizza');
    else assert.deepEqual(topTask(restored.state), { kind: 'roadSteps', index: 0 });
    const query = planningQuery(restored.state)!;
    let requests = 0;
    const sessions = createRouteSessions(async () => { requests++; return [plan]; });
    for (const item of restored.routes) sessions.resume(item.id, item.query, item);
    sessions.show(planner.session, query, false);
    sessions.show(planner.session, query, true);
    const state = sessions.read(planner.session, routeQueryKey(query));
    assert.equal(requests, 0);
    assert.equal(state.saved, false);
    assert.equal(state.savedSourceKey, null);
    assert.equal(state.resumed, true);
    assert.equal(selectedRoute(state)?.id, plan.id);
    assert.equal(selectedRoute(state)?.fetchedAt, now);
    sessions.refresh();
    assert.equal(requests, 1, 'a deliberate recalculation still works');
    sessions.dispose();
  }
});

test('oversized and mismatched geometry restores only the manual endpoints with an explicit recalculation', () => {
  const input = make([...route, { type: 'openSteps' }]);
  const large = { ...plan, warnings: ['è'.repeat(70_000)] };
  const skinny = roundTrip({ ...input, preview: () => ({ plan: large, savedSourceKey: null }) });
  assert.equal(topTask(skinny.state).kind, 'planner');
  assert.equal(skinny.routes[0]?.plan, null);
  const envelope = JSON.parse(encodeTask(input, now)!);
  envelope.details[1].destination.coordinate.longitude = 7.55;
  const changed = resumeTask(JSON.stringify(envelope), now)!;
  assert.equal(changed.routes[0]?.plan, null);
  assert.equal(changed.routes[0]?.query.to.longitude, 7.55);
  const query = changed.routes[0]!.query;
  let requests = 0;
  const sessions = createRouteSessions(async () => { requests++; return [plan]; });
  sessions.resume(1, query, { plan: null, savedSourceKey: null });
  sessions.show(1, query, true);
  assert.equal(requests, 0);
  assert.equal(sessions.read(1, routeQueryKey(query)).loading, false);
  sessions.dispose();
});

test('never archive a sensor origin, its geometry or a swapped device point as a manual destination', () => {
  const fix = { latitude: 45.065432, longitude: 7.624675 };
  const actions: TaskAction[] = [...open, { type: 'beginRoute', viewport: center, locating: true }, { type: 'originLocated', coordinate: fix }];
  for (const extra of [[], [{ type: 'guidanceStarted', session: 1 }], [{ type: 'swapEndpoints' }]] as TaskAction[][]) {
    const raw = encodeTask({ ...make([...actions, ...extra]), view: { ...view, center: fix, searchCenter: fix } }, now)!;
    assert.doesNotMatch(raw, /45\.065432|7\.624675|Via Roma/);
    const restored = resumeTask(raw, now)!;
    assert.ok(!plannerTask(restored.state)?.origin.ready);
    assert.deepEqual(restored.routes, []);
  }
  // The planner asks for a fresh fix again; only an unknown origin waits for a map tap.
  const raw = encodeTask({ ...make(actions), view: { ...view, center: fix, searchCenter: fix } }, now)!;
  assert.equal(plannerTask(resumeTask(raw, now)!.state)?.originStep, 'locating');
  // A historical start ("Posizione iniziale" after guidance) is not re-located or re-planned.
  const started = encodeTask({ ...make([...actions, { type: 'guidanceStarted', session: 1 }]), view: { ...view, center: fix, searchCenter: fix } }, now)!;
  assert.equal(plannerTask(resumeTask(started, now)!.state)?.originStep, 'picking');
  assert.equal(plannerTask(roundTrip(make([...open, { type: 'beginRoute', viewport: center, locating: false }])).state)?.originStep, 'picking');
});

test('do not serialize live list keys, even for discarded pages or a GPS-biased area', () => {
  const fix = { latitude: 45.065432, longitude: 7.624675 };
  const scenarios: TaskAction[][] = [
    [{ type: 'focusSearch' }], [{ type: 'openTab', tab: 'transit' }],
    [...open, { type: 'beginRoute', viewport: center, locating: true }, { type: 'originLocated', coordinate: fix }, { type: 'swapEndpoints' }],
  ];
  for (const actions of scenarios) {
    const snapshot = make(actions);
    const kind = topTask(snapshot.state).kind;
    const key = kind === 'planner' ? detailKey(snapshot.state) : JSON.stringify([kind, '', fix.latitude, fix.longitude]);
    assert.match(key, /45\.065432/);
    const page = snapshot.pages.at(-1)!;
    const scroller = createScrollRestore(page.scroll, key, () => {}, callback => callback());
    scroller.attach();
    scroller.record(342);
    const raw = encodeTask({ ...snapshot, view: { ...view, center: fix, searchCenter: fix } }, now)!;
    assert.doesNotMatch(raw, /45\.065432|7\.624675/);
    if (kind === 'planner') continue;
    const restored = resumeTask(raw, now)!;
    const next = createTaskHistory(restored.state, restored.pages).current().scroll;
    const moves: number[] = [];
    const rounded = restored.view.searchCenter;
    const nextKey = JSON.stringify([kind, '', rounded.latitude, rounded.longitude]);
    const list = createScrollRestore(next, nextKey, y => moves.push(y), callback => callback());
    list.attach();
    list.layout();
    list.setUnlocked(true);
    assert.deepEqual(moves, [342]);
    createScrollRestore(next, 'another area', () => {}, callback => callback()).attach();
    assert.equal(next.current, 0, 'a later area starts its own list');
  }
});

test('a later planner keeps its expanded sheet after sessions are renumbered', () => {
  const input = make([...route, { type: 'back' }, { type: 'beginRoute', viewport: center, locating: false }, { type: 'setOrigin', coordinate: start }]);
  assert.equal(plannerTask(input.state)?.session, 2);
  const page = input.pages.at(-1)!;
  page.snap = 'full';
  page.scroll.current = 327;
  const restored = roundTrip(input);
  const after = createTaskHistory(restored.state, restored.pages).current();
  assert.equal(after.snap, 'full');
  assert.equal(after.scroll.current, 327);
});

test('a walk nested above a transit plan never replaces the parent arrival time if recovery stops early', () => {
  const when = { kind: 'arrive-by', date: '2026-12-15', time: '19:47' } as const;
  const turn: TaskAction[] = [
    { type: 'setTravelMode', mode: 'transit' }, { type: 'setTransitTime', transitTime: when },
    { type: 'openJourneyStop', stop },
    { type: 'beginRoute', destination: { ...square, id: 'to-stop' }, mode: 'walk', viewport: center, locating: false },
    { type: 'setOrigin', coordinate: start },
  ];
  const gps = make([...open, { type: 'beginRoute', viewport: center, locating: true }, { type: 'originLocated', coordinate: start }, ...turn]);
  const manual = make([...route, ...turn]);
  for (const input of [gps, manual]) {
    assert.equal(input.state.travel.mode, 'walk');
    // A stop that can no longer be read (here, one saved by an earlier version) ends recovery there.
    const restored = resumeTask(encodeTask(input, now)!.replace(`"id":"${stop.id}"`, '"id":"3019"'), now)!;
    assert.deepEqual(restored.state.travel, { mode: 'transit', transitTime: when });
    assert.equal(plannerTask(restored.state)?.destination.id, square.id);
  }
  const full = roundTrip(manual);
  assert.equal(full.state.travel.mode, 'walk');
  assert.deepEqual(taskReducer(full.state, { type: 'back' }).travel, { mode: 'transit', transitTime: when });
});

test('a board reopens the stop as shown and its selected line, never stale departures', () => {
  const input = make([{ type: 'openTab', tab: 'transit' }, { type: 'openStop', stop }]);
  const raw = encodeTask(input, now)!;
  assert.doesNotMatch(raw, /departures|fetchedAt/);
  const restored = roundTrip(input);
  assert.equal(topTask(restored.state).kind, 'stop');
  assert.deepEqual(restored.filters[0]?.stop, stop);
  assert.equal(restored.filters[0]?.line, '13');
  const legacy = raw.replace(`"id":"${stop.id}"`, '"id":"3019"');
  assert.equal(topTask(resumeTask(legacy, now)!.state).kind, 'transit', 'a stop from an earlier version is not guessed');
});

test('expired, corrupt, unsupported or oversized Android state cannot reopen a task', () => {
  const raw = encodeTask(make(open), now)!;
  assert.equal(resumeTask(raw, now - 1), undefined);
  assert.equal(resumeTask(raw, now + 4 * 3_600_000 + 1), undefined);
  for (const bad of [null, '{}', 'x', '🔍'.repeat(40_000), raw.slice(0, -4),
    JSON.stringify({ ...JSON.parse(raw), version: 42 }), JSON.stringify({ ...JSON.parse(raw), details: [{ kind: 'roadSteps' }] })]) {
    assert.equal(resumeTask(bad, now), undefined);
  }
});
