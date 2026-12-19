import test from 'node:test';
import assert from 'node:assert/strict';
import type { Coordinate, Place, Stop } from '../../domain/types';
import { defaultSnap, sheetHeaderNavigation } from './sheet-model';
import { stopAsPlace } from '../../services/transit-search';
import {
  boardInFront, boardStop, detailKey, hasTaskAboveRoot, initialTaskState, isValidTaskState, journeyStop, mapEndpoint, ORIGIN_LABELS,
  plannerInFront, plannerTask, selectedPlace, sheetVisible, taskReducer, topTask, type TaskAction, type TaskState,
} from './task-model';

const viewport: Coordinate = { latitude: 45.07, longitude: 7.68 };
const here: Coordinate = { latitude: 45.06, longitude: 7.66 };
const cafe: Place = { id: 'cafe', name: 'Caffè', coordinate: { latitude: 45.071, longitude: 7.685 }, source: 'Test', attributions: [] };
const museum: Place = { id: 'museum', name: 'Museo', coordinate: { latitude: 45.068, longitude: 7.693 }, source: 'Test', attributions: [] };
const porta: Stop = { id: '470', code: '470', name: 'Porta Nuova', coordinate: { latitude: 45.062, longitude: 7.678 }, lines: ['4'] };
const vinzaglio: Stop = { id: '1', code: '1', name: 'Vinzaglio', coordinate: { latitude: 45.07, longitude: 7.67 }, lines: ['55'] };

function run(...actions: TaskAction[]): TaskState {
  return actions.reduce((state, action) => {
    const next = taskReducer(state, action);
    assert.ok(isValidTaskState(next), `${action.type} produced ${next.details.map(task => task.kind).join(',')}`);
    return next;
  }, initialTaskState);
}
const kinds = (state: TaskState) => [state.root.kind, ...state.details.map(task => task.kind), ...state.settings ? ['settings'] : []];

test('opposite boarding points keep their public codes through editing and swapping', () => {
  const outgoing = stopAsPlace({ ...porta, name: 'Fermata 471 - CASTELLO', code: '471', lines: [] });
  const incoming = stopAsPlace({ ...vinzaglio, name: 'Fermata 472 - CASTELLO', code: '472', lines: [] });
  const state = run(
    { type: 'beginRoute', viewport, locating: false, destination: museum },
    { type: 'setOriginPlace', place: incoming },
    { type: 'editEndpoint', endpoint: 'destination' },
    { type: 'setDestination', place: outgoing },
  );
  const planner = plannerTask(state)!;
  assert.deepEqual([planner.origin.label, planner.destination.name], ['472 · CASTELLO', '471 · CASTELLO']);
  const swapped = plannerTask(taskReducer(state, { type: 'swapEndpoints' }))!;
  assert.deepEqual([swapped.origin.label, swapped.destination.name], ['471 · CASTELLO', '472 · CASTELLO']);
  assert.deepEqual(swapped.destination.coordinate, incoming.coordinate);
});

test('a saved location is a fixed historical origin, even without a current fix', () => {
  const state = run({ type: 'restoreJourney', destination: museum, origin: { coordinate: here, label: ORIGIN_LABELS.device },
    travel: { mode: 'walk', transitTime: { kind: 'now' } } });
  assert.deepEqual(plannerTask(state)?.origin, { coordinate: here, label: ORIGIN_LABELS.savedDevice, ready: true });
});

test('launch is the unselected map without a sheet or task', () => {
  assert.deepEqual(kinds(initialTaskState), ['browse']);
  assert.equal(sheetVisible(initialTaskState), false);
  assert.equal(hasTaskAboveRoot(initialTaskState), false);
  assert.equal(detailKey(initialTaskState), 'list:explore');
  assert.equal(taskReducer(initialTaskState, { type: 'back' }), initialTaskState, 'Back on the idle map is not handled');
});

test('Back unwinds journey stop, planner, place and results in order, preserving return context', () => {
  let state = run(
    { type: 'focusSearch' }, { type: 'chooseCategory', category: 'bar' }, { type: 'openPlace', place: cafe },
    { type: 'beginRoute', viewport, locating: true }, { type: 'originLocated', coordinate: here },
    { type: 'openJourneyStop', stop: porta },
  );
  assert.deepEqual(kinds(state), ['search', 'place', 'planner', 'journeyStop']);
  const session = plannerTask(state)!.session;
  assert.equal(boardStop(state)?.id, porta.id);
  assert.equal(plannerInFront(state), false, 'A journey stop pauses planning requests');

  state = taskReducer(state, { type: 'back' });
  assert.deepEqual(kinds(state), ['search', 'place', 'planner']);
  assert.equal(plannerTask(state)!.session, session, 'Returning keeps the same planning session');
  assert.deepEqual(plannerTask(state)!.origin, { coordinate: here, label: ORIGIN_LABELS.device, ready: true });
  assert.equal(plannerInFront(state), true);

  state = taskReducer(state, { type: 'back' });
  assert.deepEqual(kinds(state), ['search', 'place']);
  assert.equal(selectedPlace(state)?.id, cafe.id);
  state = taskReducer(state, { type: 'back' });
  assert.deepEqual(state.root, { kind: 'search', category: 'bar', inputOpen: false }, 'Results remain for their category');
  state = taskReducer(state, { type: 'back' });
  assert.deepEqual(kinds(state), ['browse']);
  assert.equal(sheetVisible(state), false);
});

test('origin picking is its own Back step only when an origin is already settled', () => {
  const placeOpen = run({ type: 'focusSearch' }, { type: 'openPlace', place: cafe });
  let state = taskReducer(placeOpen, { type: 'beginRoute', viewport, locating: false });
  assert.equal(plannerTask(state)!.originStep, 'picking', 'Without a position the planner asks for a map origin');
  assert.deepEqual(plannerTask(state)!.origin, { coordinate: viewport, label: ORIGIN_LABELS.unset, ready: false });
  assert.deepEqual(kinds(taskReducer(state, { type: 'back' })), ['search', 'place'], 'Cancelling the first origin returns to the destination');
  assert.deepEqual(kinds(taskReducer(state, { type: 'cancelOriginPicking' })), ['search', 'place']);

  state = run({ type: 'focusSearch' }, { type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false },
    { type: 'setOrigin', coordinate: here }, { type: 'pickOrigin' });
  assert.equal(plannerInFront(state), false);
  const back = taskReducer(state, { type: 'back' });
  assert.deepEqual(kinds(back), ['search', 'place', 'planner']);
  assert.equal(plannerTask(back)!.originStep, 'idle');
  assert.equal(plannerTask(back)!.origin.label, ORIGIN_LABELS.map, 'The previous origin survives cancelled picking');
  assert.deepEqual(kinds(taskReducer(state, { type: 'closeTopTask' })), ['search', 'place'], 'The sheet arrow closes the planner');
});

test('device origin requests settle only the step that is waiting for them', () => {
  const planning = run({ type: 'openTab', tab: 'saved' }, { type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true });
  assert.equal(plannerTask(planning)!.originStep, 'locating');
  assert.equal(plannerInFront(planning), false);
  assert.equal(plannerTask(taskReducer(planning, { type: 'originLocateFailed' }))!.originStep, 'picking');
  const suspended = taskReducer(planning, { type: 'locationRequestCancelled' });
  assert.equal(mapEndpoint(suspended), 'origin', 'the map instruction remains actionable after backgrounding');
  assert.equal(plannerTask(suspended)!.origin.ready, false, 'Cancellation never invents an origin');
  assert.deepEqual(plannerTask(taskReducer(suspended, { type: 'setOrigin', coordinate: here }))!.origin.coordinate, here);

  const picked = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false }, { type: 'setOrigin', coordinate: here });
  assert.equal(taskReducer(picked, { type: 'originLocated', coordinate: viewport }), picked, 'A late fix cannot replace a chosen origin');
  assert.equal(taskReducer(picked, { type: 'setOrigin', coordinate: viewport }), picked, 'Map taps set an origin only while picking');
  assert.equal(taskReducer(initialTaskState, { type: 'locationRequestCancelled' }), initialTaskState);
});

test('a failed or cancelled Locate leaves a planned origin, and locating on a journey stop never edits the planner', () => {
  const planned = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false }, { type: 'setOrigin', coordinate: here });
  const state = taskReducer(planned, { type: 'locateOrigin' });
  assert.equal(plannerTask(state)!.originStep, 'locating');
  assert.equal(plannerInFront(state), false, 'Do not fetch a route while changing its origin');
  for (const type of ['originLocateFailed', 'locationRequestCancelled'] as const) {
    assert.deepEqual(taskReducer(state, { type }), planned, 'Cancellation preserves the existing plan');
  }
  const board = taskReducer(planned, { type: 'openJourneyStop', stop: porta });
  assert.equal(taskReducer(board, { type: 'locateOrigin' }), board);
  assert.equal(taskReducer(initialTaskState, { type: 'locateOrigin' }), initialTaskState);
});

test('both endpoints support an explicit map choice. Typing, cancellation and pending requests cannot change a different field', () => {
  const planned = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false }, { type: 'setOrigin', coordinate: here });
  for (const endpoint of ['origin', 'destination'] as const) {
    const editor = taskReducer(planned, { type: 'editEndpoint', endpoint });
    assert.equal(mapEndpoint(editor), null);
    assert.equal(taskReducer(editor, { type: 'setOrigin', coordinate: viewport }), editor);
    const choosing = taskReducer(editor, { type: 'pickEndpoint', endpoint });
    assert.equal(mapEndpoint(choosing), endpoint);
    assert.equal(plannerInFront(choosing), false);
    assert.equal(taskReducer(choosing, { type: 'originLocated', coordinate: viewport }), choosing);
    assert.deepEqual(taskReducer(choosing, { type: 'back' }), planned);
    assert.deepEqual(taskReducer(choosing, { type: 'closeEndpointEditor' }), planned);
    const retry = taskReducer(editor, { type: 'pickEndpoint', endpoint, keepDraft: true });
    assert.equal(mapEndpoint(retry), endpoint);
    for (const type of ['back', 'closeEndpointEditor'] as const) {
      const resumed = taskReducer(retry, { type });
      assert.deepEqual(resumed, editor, 'cancel the map fallback without losing the failed search');
      assert.equal(mapEndpoint(resumed), null);
      assert.deepEqual(taskReducer(resumed, { type: 'back' }), planned);
    }
    const chosen = taskReducer(choosing, endpoint === 'origin' ? { type: 'setOrigin', coordinate: viewport } : { type: 'setDestination', place: museum });
    assert.equal(plannerInFront(chosen), true);
    assert.equal(mapEndpoint(chosen), null);
    assert.equal(selectedPlace(chosen), endpoint === 'origin' ? cafe : museum);
    assert.equal(plannerTask(chosen)!.origin.coordinate, endpoint === 'origin' ? viewport : here);
    assert.deepEqual(taskReducer(retry, endpoint === 'origin' ? { type: 'setOrigin', coordinate: viewport }
      : { type: 'setDestination', place: museum }), chosen);
  }
  const noOrigin = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false });
  const editor = taskReducer(noOrigin, { type: 'editEndpoint', endpoint: 'destination' });
  assert.equal(mapEndpoint(editor), null);
  assert.equal(taskReducer(editor, { type: 'setOrigin', coordinate: here }), editor);
  assert.equal(mapEndpoint(taskReducer(editor, { type: 'back' })), 'origin');
});

test('a tap on the opposite pin keeps either picker open, including a matching search or saved result', () => {
  const first = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false },
    { type: 'setOrigin', coordinate: { ...cafe.coordinate, latitude: cafe.coordinate.latitude + 0.000001 } });
  assert.equal(mapEndpoint(first), 'origin');
  assert.equal(plannerTask(first)!.origin.ready, false);
  assert.match(plannerTask(first)!.endpointWarning!, /partenza/);
  const planned = taskReducer(first, { type: 'setOriginPlace', place: museum });
  assert.equal(plannerTask(planned)!.endpointWarning, undefined);
  for (const endpoint of ['origin', 'destination'] as const) {
    for (const type of ['pickEndpoint', 'editEndpoint'] as const) {
      const choosing = taskReducer(planned, { type, endpoint });
      const invalid = taskReducer(choosing, endpoint === 'origin' ? { type: 'setOriginPlace', place: cafe } : { type: 'setDestination', place: museum });
      assert.equal(plannerInFront(invalid), false);
      assert.equal(plannerTask(invalid)!.origin.place, museum);
      assert.equal(plannerTask(invalid)!.destination, cafe);
      assert.ok(plannerTask(invalid)!.endpointWarning);
      assert.deepEqual(taskReducer(invalid, { type: 'clearEndpointWarning' }), choosing);
      assert.deepEqual(taskReducer(invalid, { type: 'back' }), planned);
    }
  }
});

test('a coincident location asks for a manual origin, and a late fix does not close the destination editor', () => {
  const locating = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true });
  const same = taskReducer(locating, { type: 'originLocated', coordinate: cafe.coordinate });
  assert.equal(mapEndpoint(same), 'origin');
  assert.match(plannerTask(same)!.endpointWarning!, /posizione/);
  const editing = taskReducer(locating, { type: 'editEndpoint', endpoint: 'destination' });
  const fresh = taskReducer(editing, { type: 'originLocated', coordinate: here });
  assert.equal(plannerTask(fresh)!.editing, 'destination');
  assert.deepEqual(plannerTask(fresh)!.origin.coordinate, here);
});

test('Stop returns to the original device point without claiming it is still the current position', () => {
  const planning = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true },
    { type: 'originLocated', coordinate: here });
  const session = plannerTask(planning)!.session;
  assert.equal(taskReducer(planning, { type: 'guidanceStarted', session: session - 1 }), planning);
  const started = taskReducer(planning, { type: 'guidanceStarted', session });
  assert.equal(plannerTask(started)!.origin.label, ORIGIN_LABELS.initial);
  assert.equal(plannerTask(started)!.origin.coordinate, here);
  const refreshed = taskReducer(taskReducer(started, { type: 'locateOrigin' }), { type: 'originLocated', coordinate: viewport });
  assert.equal(plannerTask(refreshed)!.origin.label, ORIGIN_LABELS.device);
});

test('settings overlay the current task and Back closes it before anything beneath', () => {
  let state = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false }, { type: 'toggleSettings' });
  assert.equal(topTask(state).kind, 'settings');
  assert.equal(plannerInFront(state), false);
  assert.equal(detailKey(state), 'settings');
  const page = taskReducer(state, { type: 'openSettingsPage', page: 'sources' });
  assert.deepEqual(topTask(page), { kind: 'settings', page: 'sources' });
  assert.equal(detailKey(page), 'settings:sources');
  assert.deepEqual(sheetHeaderNavigation(page), { back: true, close: true });
  assert.deepEqual(taskReducer(page, { type: 'back' }), state, 'Back from a page returns to the settings list');
  assert.deepEqual(taskReducer(page, { type: 'toggleSettings' }), taskReducer(state, { type: 'toggleSettings' }));
  assert.equal(taskReducer(initialTaskState, { type: 'openSettingsPage', page: 'privacy' }), initialTaskState, 'A page needs open settings');
  state = taskReducer(state, { type: 'back' });
  assert.deepEqual(kinds(state), ['browse', 'place', 'planner'], 'Picking resumes under closed settings');
  assert.equal(plannerTask(state)!.originStep, 'picking');

  state = run({ type: 'openTab', tab: 'transit' }, { type: 'toggleSettings' }, { type: 'openStop', stop: porta });
  assert.deepEqual(kinds(state), ['transit', 'stop', 'settings'], 'Map selections keep settings on top');
  assert.equal(boardStop(state)?.id, porta.id);
  assert.equal(boardInFront(state), false, 'A board under settings keeps its stop but pauses');
  assert.deepEqual(kinds(taskReducer(state, { type: 'closeDetails' })), ['transit', 'settings']);
  assert.deepEqual(kinds(taskReducer(state, { type: 'toggleSettings' })), ['transit', 'stop']);
  assert.deepEqual(kinds(taskReducer(state, { type: 'focusSearch' })), ['search'], 'Search replaces every task');
});

test('the layers button opens its page over any task and Back returns straight to that task', () => {
  const route = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false }, { type: 'setOrigin', coordinate: here });
  const layers = taskReducer(route, { type: 'toggleLayers' });
  assert.deepEqual(topTask(layers), { kind: 'settings', page: 'layers' });
  assert.equal(detailKey(layers), 'settings:layers');
  assert.equal(defaultSnap(layers), 'half', 'switches stay beside the map they change');
  assert.equal(plannerTask(layers)?.session, plannerTask(route)?.session, 'the plan underneath is untouched');
  assert.deepEqual(sheetHeaderNavigation(layers), { back: true, close: true });
  for (const type of ['back', 'closeTopTask', 'toggleLayers'] as const) assert.deepEqual(taskReducer(layers, { type }), route, type);
  // From the bare map there is nothing to go back to: only Close.
  const bare = taskReducer(initialTaskState, { type: 'toggleLayers' });
  assert.deepEqual(sheetHeaderNavigation(bare), { back: false, close: true });
  assert.deepEqual(taskReducer(bare, { type: 'back' }), initialTaskState);

  // Opened from the settings list, the same page returns to the list.
  const list = taskReducer(route, { type: 'toggleSettings' });
  const page = taskReducer(list, { type: 'openSettingsPage', page: 'layers' });
  assert.deepEqual(topTask(page), { kind: 'settings', page: 'layers' });
  assert.deepEqual(taskReducer(page, { type: 'back' }), list);
  // The gear replaces a direct page with the list, and a page chosen from the list forgets the direct entry.
  const fromDirect = taskReducer(taskReducer(layers, { type: 'toggleSettings' }), { type: 'toggleSettings' });
  assert.deepEqual(topTask(fromDirect), { kind: 'settings' });
  const privacy = taskReducer(fromDirect, { type: 'openSettingsPage', page: 'privacy' });
  assert.deepEqual(taskReducer(privacy, { type: 'back' }), fromDirect);
  // A new search closes the page; reopening it later is direct again.
  const searching = taskReducer(layers, { type: 'focusSearch' });
  assert.equal(topTask(searching).kind, 'search');
  assert.deepEqual(topTask(taskReducer(taskReducer(searching, { type: 'toggleLayers' }), { type: 'back' })), topTask(searching));
});

test('stop directions plan on foot and return directly to the board and previous mode', () => {
  const stopPlace: Place = { id: `stop:${porta.id}`, name: `Fermata ${porta.name}`, coordinate: porta.coordinate, source: 'GTT', attributions: [] };
  let state = run({ type: 'openTab', tab: 'transit' }, { type: 'setTravelMode', mode: 'car' }, { type: 'openStop', stop: porta },
    { type: 'beginRoute', destination: stopPlace, mode: 'walk', viewport, locating: true });
  assert.deepEqual(kinds(state), ['transit', 'stop', 'planner']);
  assert.equal(state.travel.mode, 'walk');
  assert.equal(boardStop(state), null);
  state = taskReducer(state, { type: 'back' });
  assert.equal(boardStop(state), porta);
  assert.equal(state.travel.mode, 'car');
  assert.deepEqual(kinds(taskReducer(state, { type: 'back' })), ['transit']);
});

test('the last travel mode carries into the next planner but a previous appointment does not', () => {
  const state = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true },
    { type: 'setTravelMode', mode: 'transit' }, { type: 'setTransitTime', transitTime: { kind: 'depart-at', date: '2026-11-02', time: '08:00' } },
    { type: 'openTab', tab: 'browse' }, { type: 'focusSearch' }, { type: 'openPlace', place: museum }, { type: 'beginRoute', viewport, locating: true });
  assert.equal(state.travel.mode, 'transit');
  assert.deepEqual(state.travel.transitTime, { kind: 'now' });
  assert.equal(plannerTask(state)!.session, 2);
  assert.equal(taskReducer(state, { type: 'setTravelMode', mode: 'transit' }), state);
});

test('Back returns to the saved stops collection, and hidden roots ignore late changes', () => {
  const state = run({ type: 'openTab', tab: 'saved' }, { type: 'savedSection', section: 'stops' }, { type: 'openStop', stop: porta });
  assert.equal(taskReducer(state, { type: 'savedSection', section: 'places' }), state);
  assert.deepEqual(taskReducer(state, { type: 'back' }).root, { kind: 'saved', section: 'stops' });
});

test('a restored journey opens its planner over Salvati and Back returns there', () => {
  const state = run({ type: 'openTab', tab: 'saved' }, { type: 'restoreJourney', destination: museum,
    origin: { coordinate: here, label: 'Casa' }, travel: { mode: 'transit', transitTime: { kind: 'now' } } });
  assert.deepEqual(kinds(state), ['saved', 'planner']);
  assert.deepEqual(plannerTask(state)!.origin, { coordinate: here, label: 'Casa', ready: true });
  assert.equal(plannerInFront(state), true);
  assert.equal(selectedPlace(state)?.id, museum.id);
  assert.deepEqual(kinds(taskReducer(state, { type: 'back' })), ['saved']);
  assert.deepEqual(taskReducer(state, { type: 'back' }).root, { kind: 'saved' });
  assert.deepEqual(kinds(taskReducer(state, { type: 'closeDetails' })), ['saved']);
});

test('opening a trip from an explicit or implicit Viaggi list keeps the list identity through Back', () => {
  for (const explicit of [true, false]) {
    let list = run({ type: 'openTab', tab: 'saved' });
    if (explicit) list = taskReducer(list, { type: 'savedSection', section: 'journey' });
    const planned = taskReducer(list, { type: 'restoreJourney', destination: museum, origin: { coordinate: here, label: 'Stazione' },
      travel: { mode: 'walk', transitTime: { kind: 'now' } } });
    assert.equal(taskReducer(planned, { type: 'back' }).root, list.root);
  }
});

test('transit replanning keeps the current destination and starts a new session', () => {
  const navigating = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true }, { type: 'originLocated', coordinate: here });
  const session = plannerTask(navigating)!.session;
  const sameDestination: Place = { ...cafe, id: 'navigation-destination', name: 'Destinazione del viaggio' };
  let state = taskReducer(navigating, { type: 'replan', destination: sameDestination, from: viewport, viewport });
  assert.deepEqual(kinds(state), ['browse', 'place', 'planner']);
  assert.equal(selectedPlace(state)?.id, cafe.id);
  assert.notEqual(plannerTask(state)!.session, session);
  assert.deepEqual(plannerTask(state)!.origin, { coordinate: viewport, label: ORIGIN_LABELS.replan, ready: true });
  assert.deepEqual(state.travel, { mode: 'transit', transitTime: { kind: 'now' } });

  state = taskReducer(navigating, { type: 'replan', destination: { ...sameDestination, coordinate: museum.coordinate }, viewport });
  assert.deepEqual(kinds(state), ['browse', 'planner']);
  assert.equal(selectedPlace(state)?.name, 'Destinazione del viaggio');
  assert.equal(plannerTask(state)!.originStep, 'picking', 'Without a guidance position the origin is chosen again');
  assert.deepEqual(plannerTask(state)!.origin, { coordinate: here, label: ORIGIN_LABELS.device, ready: false });

  const withoutDestination = run({ type: 'setTravelMode', mode: 'bicycle' }, { type: 'toggleSettings' });
  assert.equal(taskReducer(withoutDestination, { type: 'replan', from: here, viewport }), withoutDestination,
    'Without any destination no planner opens, so the next session keeps its travel choice and settings');

  const resumed = taskReducer(initialTaskState, { type: 'replan', destination: sameDestination, viewport });
  assert.deepEqual(kinds(resumed), ['browse', 'planner']);
  assert.deepEqual(plannerTask(resumed)!.origin, { coordinate: viewport, label: ORIGIN_LABELS.unset, ready: false });
});

test('search transitions keep a category on focus and replace it when typing', () => {
  const category = run({ type: 'focusSearch' }, { type: 'chooseCategory', category: 'bar' });
  assert.deepEqual(category.root, { kind: 'search', category: 'bar', inputOpen: false });
  assert.deepEqual(taskReducer(category, { type: 'focusSearch' }).root, { kind: 'search', category: 'bar', inputOpen: true });
  assert.deepEqual(taskReducer(category, { type: 'editQuery' }).root, { kind: 'search', category: '', inputOpen: true });
  assert.deepEqual(run({ type: 'openTab', tab: 'transit' }, { type: 'focusSearch' }).root, { kind: 'search', category: '', inputOpen: true });
  const opened = taskReducer(taskReducer(category, { type: 'focusSearch' }), { type: 'openPlace', place: cafe });
  assert.deepEqual(opened.root, { kind: 'search', category: 'bar', inputOpen: false }, 'Opening a result closes the input');
  assert.deepEqual(kinds(taskReducer(opened, { type: 'closeTopTask' })), ['search']);
  assert.deepEqual(kinds(taskReducer(taskReducer(opened, { type: 'closeTopTask' }), { type: 'closeTopTask' })), ['browse']);
});

test('only an explicit local follow-up can cover a detail, and Back restores it before its list', () => {
  const street: Place = { ...museum, kind: 'street', name: 'Via Po' };
  const origin = run({ type: 'chooseCategory', category: 'bar' }, { type: 'openPlace', place: street });
  const lookup = taskReducer(origin, { type: 'followUpSearch' });
  assert.deepEqual(kinds(lookup), ['search']);
  assert.equal(hasTaskAboveRoot(lookup), false, 'the field must stay visible');
  assert.equal(selectedPlace(lookup), null);
  const edited = taskReducer(taskReducer(lookup, { type: 'focusSearch' }), { type: 'editQuery' });
  const settings = taskReducer(edited, { type: 'toggleSettings' });
  assert.deepEqual(taskReducer(settings, { type: 'back' }), edited);
  const selected = taskReducer(edited, { type: 'openPlace', place: cafe });
  assert.deepEqual(kinds(taskReducer(selected, { type: 'back' })), ['search']);
  assert.deepEqual(taskReducer(edited, { type: 'closeTopTask' }), origin);
  for (const tab of ['saved', 'browse', 'transit'] as const) {
    const switched = taskReducer(selected, { type: 'openTab', tab });
    assert.equal(switched.searchParents, undefined);
    assert.deepEqual(kinds(taskReducer(switched, { type: 'back' })), ['browse']);
  }
  for (const state of [initialTaskState, settings, lookup, run({ type: 'openTab', tab: 'transit' }),
    run({ type: 'beginRoute', viewport, destination: street, locating: false })]) {
    assert.equal(taskReducer(state, { type: 'followUpSearch' }), state);
  }
  assert.equal(taskReducer(origin, { type: 'editQuery' }).searchParents, undefined);
});

test('a failed guidance stop returns the planner from picking to its settled origin', () => {
  const settled: TaskAction[] = [{ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true }, { type: 'originLocated', coordinate: here }];
  const restored = run(...settled, { type: 'pickOrigin' }, { type: 'cancelOriginPicking' });
  assert.deepEqual(restored, run(...settled), 'Same session, origin and step as before the replan attempt');
});

test('journey stops open only from a planner in front', () => {
  assert.equal(taskReducer(initialTaskState, { type: 'openJourneyStop', stop: porta }), initialTaskState);
  const settings = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false }, { type: 'toggleSettings' });
  assert.equal(taskReducer(settings, { type: 'openJourneyStop', stop: porta }), settings);
  const state = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false },
    { type: 'setOrigin', coordinate: here }, { type: 'openJourneyStop', stop: porta });
  assert.equal(journeyStop(state)?.id, porta.id);
  assert.equal(detailKey(state), `journey-stop:${porta.id}`);
  assert.equal(boardInFront(state), true);
  assert.deepEqual(kinds(taskReducer(state, { type: 'openStop', stop: vinzaglio })), ['browse', 'stop'], 'A saved stop replaces the journey');
});

test('every reachable action sequence keeps a valid task stack', () => {
  let seed = 7;
  const random = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % limit; };
  const actions: TaskAction[] = [
    { type: 'openTab', tab: 'transit' }, { type: 'openTab', tab: 'saved' }, { type: 'openTab', tab: 'browse' },
    { type: 'focusSearch' }, { type: 'editQuery' }, { type: 'followUpSearch' }, { type: 'chooseCategory', category: 'bar' },
    { type: 'openPlace', place: cafe }, { type: 'openStop', stop: porta },
    { type: 'beginRoute', viewport, locating: true }, { type: 'beginRoute', destination: museum, viewport, locating: false },
    { type: 'restoreJourney', destination: museum, origin: { coordinate: here, label: 'Casa' }, travel: { mode: 'walk', transitTime: { kind: 'now' } } },
    { type: 'replan', viewport }, { type: 'replan', destination: museum, from: here, viewport },
    { type: 'locateOrigin' }, { type: 'originLocated', coordinate: here }, { type: 'originLocateFailed' }, { type: 'locationRequestCancelled' },
    { type: 'pickOrigin' }, { type: 'setOrigin', coordinate: viewport }, { type: 'cancelOriginPicking' },
    { type: 'pickEndpoint', endpoint: 'destination' }, { type: 'editEndpoint', endpoint: 'origin' },
    { type: 'openJourneyStop', stop: vinzaglio }, { type: 'toggleSettings' }, { type: 'closeDetails' },
    { type: 'closeTopTask' }, { type: 'back' },
  ];
  let state = initialTaskState;
  for (let step = 0; step < 5000; step++) {
    const action = actions[random(actions.length)]!;
    state = taskReducer(state, action);
    assert.ok(isValidTaskState(state), `step ${step} ${action.type}: ${kinds(state).join(',')}`);
    const planner = plannerTask(state);
    if (planner?.originStep === 'locating') assert.equal(plannerInFront(state), false);
    if (planner?.editing) assert.equal(mapEndpoint(state), null);
  }
  for (let step = 0; step < 6; step++) state = taskReducer(state, { type: 'back' });
  assert.deepEqual(kinds(state), ['browse'], 'Back always reaches the map');
});

test('a rail station board is its own detail task above Trasporti', () => {
  const station = { key: 'torino-porta-susa', name: 'Torino Porta Susa', transitousStopId: 'it-trenitalia_00222', transitousName: 'TORINO PORTA SUSA', coordinate: here, transitousModes: [] };
  const state = run({ type: 'openTab', tab: 'transit' }, { type: 'openStation', station });
  assert.deepEqual(kinds(state), ['transit', 'station']);
  assert.equal(detailKey(state), 'station:torino-porta-susa');
  const fromSearch = run({ type: 'focusSearch' }, { type: 'openPlace', place: { ...cafe, id: 'rail:' + station.key } }, { type: 'openStation', station });
  const fromLabel = run({ type: 'openPlace', place: museum }, { type: 'openStation', station, fromPlace: true }, { type: 'back' });
  assert.equal(selectedPlace(fromLabel), museum);
  assert.deepEqual(kinds(taskReducer(fromSearch, { type: 'back' })), ['search', 'place']);
  assert.equal(boardStop(state), null, 'no GTT board polls for a station');
  assert.deepEqual(kinds(run({ type: 'openTab', tab: 'transit' }, { type: 'openStation', station }, { type: 'back' })), ['transit']);
  assert.deepEqual(kinds(run({ type: 'openTab', tab: 'transit' }, { type: 'openStation', station }, { type: 'openStop', stop: porta })), ['transit', 'stop']);
});

test('planner endpoints: search either field, choose places, swap, and Back closes the editor first', () => {
  let state = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true }, { type: 'originLocated', coordinate: here }, { type: 'editEndpoint', endpoint: 'destination' });
  assert.equal(plannerTask(state)!.editing, 'destination');
  assert.equal(detailKey(state), 'route:cafe:destination', 'The editor is its own sheet content');
  assert.deepEqual(kinds(taskReducer(state, { type: 'back' })), ['browse', 'place', 'planner'], 'Back closes the editor, not the planner');
  assert.equal(plannerTask(taskReducer(state, { type: 'back' }))!.editing, undefined);
  // The sheet header's Back arrow does the same, keeping the planning session.
  const arrow = taskReducer(state, { type: 'closeTopTask' });
  assert.deepEqual(kinds(arrow), ['browse', 'place', 'planner']);
  assert.equal(plannerTask(arrow)!.editing, undefined);
  assert.equal(plannerTask(arrow)!.session, plannerTask(state)!.session);
  assert.equal(sheetHeaderNavigation(state).back, true, 'The arrow is shown while editing');

  const session = plannerTask(state)!.session;
  state = taskReducer(state, { type: 'setDestination', place: museum });
  assert.equal(plannerTask(state)!.session, session, 'The same planning session continues');
  assert.equal(plannerTask(state)!.destination.id, 'museum');
  assert.equal(plannerTask(state)!.editing, undefined);
  assert.equal(plannerTask(state)!.origin.label, ORIGIN_LABELS.device, 'Changing the destination keeps the origin');
  assert.equal(selectedPlace(state)?.id, 'museum', 'The map marks the new destination');

  // Swapping a device origin makes that fixed position the destination, labelled as such.
  const swapped = taskReducer(state, { type: 'swapEndpoints' });
  assert.equal(plannerTask(swapped)!.origin.label, 'Museo');
  assert.equal(plannerTask(swapped)!.origin.place?.id, 'museum');
  assert.equal(plannerTask(swapped)!.destination.name, ORIGIN_LABELS.device);
  assert.deepEqual(plannerTask(swapped)!.destination.coordinate, here);
  // Swapping back restores the searched place's identity.
  const twice = taskReducer(swapped, { type: 'swapEndpoints' });
  assert.equal(plannerTask(twice)!.destination.id, 'museum');
  assert.deepEqual(plannerTask(twice)!.origin.coordinate, here);

  state = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true }, { type: 'editEndpoint', endpoint: 'origin' });
  assert.equal(plannerTask(state)!.originStep, 'idle', 'Searching the origin replaces a pending fix');
  assert.equal(plannerTask(taskReducer(state, { type: 'originLocated', coordinate: here }))!.origin.ready, false, 'A late fix cannot override the search');
  assert.equal(taskReducer(state, { type: 'swapEndpoints' }), state, 'No swap without a settled origin');
  state = taskReducer(state, { type: 'setOriginPlace', place: museum });
  assert.deepEqual(plannerTask(state)!.origin, { coordinate: museum.coordinate, label: 'Museo', ready: true, place: museum });
  assert.equal(plannerInFront(state), true);
  // Map picking and "La tua posizione" remain explicit choices from the origin editor.
  const picking = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true }, { type: 'editEndpoint', endpoint: 'origin' }, { type: 'pickOrigin' });
  assert.equal(plannerTask(picking)!.originStep, 'picking');
  assert.equal(plannerTask(picking)!.editing, undefined);
  const locating = taskReducer(taskReducer(picking, { type: 'editEndpoint', endpoint: 'origin' }), { type: 'locateOrigin' });
  assert.equal(plannerTask(locating)!.originStep, 'locating');
  assert.equal(plannerTask(locating)!.editing, undefined);
  // Endpoint edits apply only to the planner in front.
  const behind = run({ type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: true }, { type: 'originLocated', coordinate: here }, { type: 'openJourneyStop', stop: porta });
  assert.equal(taskReducer(behind, { type: 'setDestination', place: museum }), behind);
  assert.equal(taskReducer(behind, { type: 'editEndpoint', endpoint: 'origin' }), behind);
});

test('step inspection follows the planning stack and cannot replace a transit itinerary', () => {
  let state = run({ type: 'focusSearch' }, { type: 'openPlace', place: cafe }, { type: 'beginRoute', viewport, locating: false }, { type: 'setOrigin', coordinate: here });
  const planned = state;
  state = taskReducer(state, { type: 'openSteps' });
  assert.equal(detailKey(state), 'road:steps');
  assert.equal(plannerInFront(state), false);
  assert.equal(taskReducer(state, { type: 'showStep', index: -1 }), state);
  state = taskReducer(state, { type: 'showStep', index: 2 });
  state = taskReducer(state, { type: 'showStep', index: 3 });
  assert.equal(detailKey(state), 'road:inspect');
  state = taskReducer(state, { type: 'back' });
  assert.equal(detailKey(state), 'road:steps');
  assert.deepEqual(taskReducer(state, { type: 'closeTopTask' }), planned);
  const transit = taskReducer(planned, { type: 'setTravelMode', mode: 'transit' });
  assert.equal(taskReducer(transit, { type: 'openSteps' }), transit);
});

test('walking to a transfer preserves the journey, date, endpoints and original search underneath', () => {
  const transitTime = { kind: 'depart-at', date: '2026-12-17', time: '08:00' } as const;
  const journey = run({ type: 'editQuery' }, { type: 'openPlace', place: museum },
    { type: 'beginRoute', viewport, locating: false, mode: 'transit' }, { type: 'setOrigin', coordinate: here },
    { type: 'setTransitTime', transitTime });
  const board = taskReducer(journey, { type: 'openJourneyStop', stop: porta });
  const walk = taskReducer(board, { type: 'beginRoute', destination: { ...cafe, coordinate: porta.coordinate },
    viewport, locating: false, mode: 'walk' });
  assert.equal(plannerTask(walk)?.session, 2);
  assert.equal(walk.travel.mode, 'walk');
  for (const ready of [true, false]) {
    const picked = ready ? taskReducer(walk, { type: 'setOrigin', coordinate: viewport }) : walk;
    const returned = taskReducer(picked, { type: 'back' });
    assert.equal(boardStop(returned), porta);
    assert.deepEqual(returned.travel, journey.travel);
    const original = taskReducer(returned, { type: 'closeTopTask' });
    assert.equal(plannerTask(original), plannerTask(journey));
    assert.deepEqual(original.root, journey.root);
    assert.equal(selectedPlace(original), museum);
  }
  assert.equal(taskReducer(walk, { type: 'openTab', tab: 'browse' }).travel.mode, 'transit');
});
