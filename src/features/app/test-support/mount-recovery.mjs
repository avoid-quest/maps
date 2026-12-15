/** Recreate the React owner, then take real actions against the recovered
 * state. Android's lifecycle and actual provider behavior have separate checks. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement } from 'react';
import { createEmptyRoot } from './empty-root.mjs';
import { useTaskModel } from '../useTaskModel';
import { defaultSnap } from '../sheet-model';
import { encodeTask, resumeTask } from '../task-resume';
import { savedTravel } from '../../../services/saved-travel';
import { transitousConsent } from '../../../services/transitous-consent';
import { RAIL_PILOT_STATIONS } from '../../../services/transitous-stations';
import { parseRoadRoute } from '../../../services/routing';
import { ServiceError } from '../../../services/network';
import { journey, routedRoad } from '../../../services/saved-travel.test-support';
import { placeCatalog } from '../../../services/place-catalog';

const noop = () => {};
mock.module('react-native', () => ({ Keyboard: { dismiss: noop } }));
const events = [];
mock.module('../../../services/transitous-runtime', () => ({ transitous: {
  async getRailStationBoard(station, { event }) {
    events.push(event);
    return { station, event, retrievedAt: Date.now() };
  },
} }));
let outgoing = 0;
globalThis.fetch = async () => { outgoing++; throw new Error('No external network in test'); };
let attempts = 0, routeFailure;
mock.module('../../../services/routing', () => ({
  planRoutes: async ({ mode }) => {
    attempts++;
    if (routeFailure) throw new ServiceError('simulated provider text', routeFailure);
    return [routedRoad(30, mode).plan];
  },
}));
const { useTransit } = await import('../../transit/useTransit');
const { usePlanner } = await import('../../planner/usePlanner');
const values = new Map();
const storage = {
  getItem: async key => values.get(key) ?? null,
  setItem: async (key, value) => values.set(key, value),
  removeItem: async key => values.delete(key),
};
await savedTravel.initialize(storage);
await transitousConsent.initialize(storage);
const station = RAIL_PILOT_STATIONS[0];
const center = station.coordinate;
let focused, restoredView;
const view = { center, zoom: 17.25, searchCenter: center, areaChanged: true };
const camera = { follow: noop, touch: noop, focus: point => { focused = point; }, viewport: () => center, searchCenter: center, frameRevision: 0,
  bookmark: () => view, restoreView: next => { restoredView = next; } };
const starts = [];
const navigation = { start: options => starts.push(options), visible: false, ready: false, snapshot: { status: 'idle' }, dismissError: noop };
const location = { cancel: noop, checkAuthorized: async () => false };
let collapses = 0;
const sheet = { collapse: () => { collapses++; } };
const root = createEmptyRoot();
let tasks, planner, transit;
function Harness({ initial }) {
  tasks = useTaskModel(initial?.state);
  const props = { tasks, camera, location, navigation, appActive: true, initial };
  transit = useTransit(props);
  planner = usePlanner({ ...props, sheet, suspendBoard: transit.suspend });
  return null;
}
function encode() {
  return encodeTask({
    state: tasks.getState(), query: '', pages: [], view: { center, searchCenter: center, zoom: 15, areaChanged: false },
    preview: planner.routes.preview, editor: planner.editor.text, filters: transit.filters, railEvent: transit.rail.event,
  });
}
async function recover(snapshot = encode()) {
  await act(async () => root.render(null));
  const initial = resumeTask(snapshot);
  assert.ok(initial, 'well-formed task restored');
  await act(async () => root.render(createElement(Harness, { initial })));
  await act(async () => root.render(createElement(Harness)));
}

await act(async () => root.render(createElement(Harness)));
await act(async () => tasks.dispatch({ type: 'focusSearch' }));
await act(async () => transit.openStation(station, { event: 'arrival' }));
assert.equal(transit.rail.event, 'arrival');
assert.equal(defaultSnap(tasks.getState()), 'full', 'show the disclosure or first trains immediately');
assert.deepEqual(events, [], 'an arrival search cannot bypass disclosure');
await act(async () => tasks.dispatch({ type: 'back' }));
assert.equal(tasks.getState().root.kind, 'search');
assert.deepEqual(tasks.getState().details, []);
await act(async () => transit.openStation(station));
assert.equal(transit.rail.event, 'departure');
assert.deepEqual(events, [], 'no automatic acknowledgement');
await act(async () => transit.acceptTransitous());
await act(async () => transit.rail.setEvent('arrival'));
assert.deepEqual(events, ['departure', 'arrival']);
events.length = 0;
await recover();
assert.equal(transit.rail.event, 'arrival');
assert.equal(transit.rail.paused, true);
assert.deepEqual(events, [], 'saved consent alone cannot replay the station request');
await act(async () => transit.rail.setEvent(transit.rail.event));
assert.deepEqual(events, ['arrival']);
const walk = () => tasks.dispatch({
  type: 'beginRoute', viewport: center, locating: false, mode: 'walk',
  destination: { id: 'rail:' + station.key, name: station.name, source: 'Rail', coordinate: center, attributions: [] },
});
await act(async () => walk());
await act(async () => tasks.dispatch({ type: 'back' }));
assert.equal(transit.rail.board.board?.event, 'arrival');
assert.deepEqual(events, ['arrival'], 'Back reuses the requested result');
await act(async () => walk());
await recover();
const castello = { id: '472', name: '472 · CASTELLO', coordinate: { latitude: 45.0701, longitude: 7.6911 },
  category: 'Fermata GTT', source: 'Test', attributions: [] };
focused = undefined;
await act(async () => planner.editEndpoint('destination'));
await act(async () => planner.chooseEndpoint(castello));
assert.equal(planner.task.origin.ready, false);
assert.deepEqual(focused, castello.coordinate, 'with no origin or route, show the selected destination immediately');
assert.equal(attempts, 0);
focused = undefined;
await act(async () => planner.editEndpoint('destination'));
await act(async () => planner.closeEndpointEditor());
assert.equal(focused, undefined, 'cancelling an edit leaves a panned view alone');
await act(async () => planner.editEndpoint('destination'));
await act(async () => planner.editText('Piazza Castello 123'));
await act(async () => planner.pickEndpointOnMap('destination'));
assert.equal(planner.task.mapPick, 'destination');
await recover();
assert.equal(planner.task.mapPick, 'destination');
await act(async () => tasks.dispatch({ type: 'back' }));
assert.equal(planner.task.editing, 'destination');
assert.equal(planner.editor.text, 'Piazza Castello 123');
assert.equal(planner.editor.resumed, true, 'cancel never sends the restored text');
await act(async () => planner.submitEditor());
const abandonedField = planner;
await act(async () => planner.pickEndpointOnMap('destination'));
await act(async () => planner.closeEndpointEditor());
await act(async () => {
  abandonedField.editText('Piazza Castello 1234');
  abandonedField.submitEditor();
});
assert.equal(planner.task.editing, 'destination');
assert.equal(planner.editor.text, 'Piazza Castello 123');
assert.equal(planner.editor.resumed, true, 'an earlier submission cannot authorize another request');
await act(async () => planner.pickEndpointOnMap('destination'));
const beforePick = collapses;
await act(async () => planner.choosePoint(center));
assert.equal(planner.editor.text, '', 'the completed pick drops the draft');
assert.deepEqual(planner.task.destination.coordinate, center);
assert.equal(collapses, beforePick + 1, 'show the map again even when the planner still needs an origin');
assert.equal(focused, undefined);
assert.equal(restoredView, undefined, 'the point chosen on the map is already visible');
await act(async () => planner.editEndpoint('destination'));
await act(async () => planner.pickEndpointOnMap('destination'));
await act(async () => planner.choosePoint(castello.coordinate, castello, true));
assert.deepEqual(restoredView, { ...view, center: castello.coordinate }, 'reveal a hidden pin without changing the user’s zoom');
restoredView = undefined;
await act(async () => tasks.dispatch({ type: 'back' }));
assert.equal(transit.rail.event, 'arrival');
assert.equal(transit.rail.paused, true);
assert.deepEqual(events, ['arrival']);
await act(async () => transit.rail.setEvent('departure'));
assert.deepEqual(events, ['arrival', 'departure']);

const from = { latitude: 45.070111, longitude: 7.691111 };
const to = { latitude: 45.07327, longitude: 7.68275 };
const plan = parseRoadRoute({ code: 'Ok', routes: [{
  distance: 750, duration: 540, geometry: { coordinates: [[from.longitude, from.latitude], [to.longitude, to.latitude]] },
  legs: [{ steps: [{ name: 'Via Roma', distance: 750, maneuver: { type: 'turn', modifier: 'left', location: [from.longitude, from.latitude] } }] }],
}] }, 'walk', Date.now());
const input = { query: { from, to, mode: 'walk', transitTime: { kind: 'now' } }, originLabel: 'Castello', destinationLabel: 'Stazione', plan };
const reverse = { ...input, originLabel: 'Stazione', destinationLabel: 'Castello', query: { ...input.query, from: to, to: from } };
await act(async () => { await savedTravel.saveJourney(reverse); await savedTravel.saveJourney(input); });
await act(async () => planner.restoreJourney(savedTravel.getSnapshot().journeys[0]));
await recover();
assert.equal(planner.savedJourney, savedTravel.getSnapshot().journeys[0]);
assert.ok(planner.routes.route);
assert.match(encode(), /Via Roma/);
await act(async () => planner.removeJourney(planner.savedJourney));
assert.equal(savedTravel.getSnapshot().journeys.length, 1);
assert.deepEqual(savedTravel.getSnapshot().journeys[0].query, reverse.query);
assert.equal(planner.task, null, 'the removed saved view must not remain open');
assert.doesNotMatch(encode(), /45\.070111|Via Roma/);
assert.equal(attempts, 0, 'restoring manual endpoints does not disclose them');

async function openSaved(...entries) {
  await act(async () => {
    await savedTravel.clearJourneys();
    for (const entry of entries) assert.ok(await savedTravel.saveJourney(entry));
  });
  await act(async () => planner.restoreJourney(savedTravel.getSnapshot().journeys[0]));
}
async function whileDeleting(method, interact) {
  const write = storage[method];
  const wait = Promise.withResolvers();
  storage[method] = async (...args) => { await wait.promise; return write(...args); };
  let pending;
  await act(async () => { pending = planner.removeJourney(planner.savedJourney); });
  try { await interact(); }
  finally {
    await act(async () => { wait.resolve(); assert.ok(await pending); });
    storage[method] = write;
  }
}

for (const edit of [false, true]) {
  await openSaved(journey('later-departure'), journey('earlier-departure'));
  const before = encode();
  if (edit) await whileDeleting('setItem', async () => {
    await act(async () => planner.editEndpoint('origin'));
    await act(async () => planner.closeEndpointEditor());
  });
  else await act(async () => planner.removeJourney(planner.savedJourney));
  assert.equal(planner.task, null, 'the other departure does not own this view');
  assert.deepEqual(planner.savedTravel.journeys.map(item => item.plan.id), ['later-departure']);
  await recover(before);
  assert.equal(planner.task, null, 'a state bundle staged before the write cannot revive the trip');
  assert.doesNotMatch(encode(), /earlier-departure/);
}

await openSaved(routedRoad(6000));
assert.doesNotMatch(encode(), /Via Roma/, 'oversized previews are omitted');
await recover();
assert.equal(planner.routes.route.geometry.length, 6000, 'the explicit save remains available locally');
await act(async () => planner.removeJourney(planner.savedJourney));
assert.equal(planner.task, null);
await recover();
assert.doesNotMatch(encode(), /45\.065432/);
assert.equal(attempts, 0);

const disputed = placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33');
for (const origin of [true, false]) {
  const entry = routedRoad(30, 'walk');
  entry.query[origin ? 'from' : 'to'] = disputed.coordinate;
  entry[origin ? 'originLabel' : 'destinationLabel'] = disputed.name;
  focused = undefined;
  await openSaved(entry);
  assert.equal(planner.task, null, 'a legacy disputed endpoint cannot become a navigation destination');
  assert.equal(tasks.getState().details[0].place.id, disputed.id);
  assert.equal(focused, undefined, 'no camera jump to the rejected pin');
  await act(async () => tasks.dispatch({ type: 'back' }));
  assert.equal(tasks.getState().root.kind, 'saved');
  assert.equal(planner.savedTravel.journeys.length, 1, 'the original record is left for the user to remove');
}

for (const field of ['originLabel', 'destinationLabel']) {
  await openSaved({ ...routedRoad(30), [field]: 'La tua posizione' });
  assert.doesNotMatch(encode(), /45\.065432|7\.651234|Via Roma/);
  await recover();
  assert.equal(planner.task, null, 'reopen a saved GPS trip deliberately from Viaggi');
  assert.equal(planner.savedTravel.journeys.length, 1);
}

await openSaved(routedRoad(30, 'car'));
await recover();
await whileDeleting('removeItem', async () => {
  await act(async () => planner.setMode('walk'));
});
assert.equal(planner.routes.route.mode, 'walk', 'removing the old drive cannot dismiss a new walk');
focused = undefined;
await act(async () => planner.editEndpoint('destination'));
await act(async () => planner.chooseEndpoint(castello));
assert.equal(planner.task.destination.id, castello.id);
assert.equal(focused, undefined, 'with an origin, let the route frame both endpoints once');
await act(async () => planner.editEndpoint('destination'));
await act(async () => planner.pickEndpointOnMap('destination'));
const beforeRejection = collapses;
await act(async () => planner.choosePoint(planner.task.origin.coordinate, undefined, true));
assert.equal(planner.task.mapPick, 'destination', 'a rejected tap keeps the picker open');
assert.equal(collapses, beforeRejection);
assert.equal(restoredView, undefined);
await act(async () => planner.choosePoint(center, undefined, true));
assert.equal(planner.task.mapPick, undefined);
assert.equal(restoredView, undefined, 'the next route fit owns both pins');

const road = routedRoad(30);
await act(async () => savedTravel.saveJourney(road));
for (const kind of ['network', 'invalid', 'unavailable', 'rate-limit']) {
  routeFailure = kind;
  await act(async () => tasks.dispatch({ type: 'closeDetails' }));
  await act(async () => tasks.dispatch({
    type: 'beginRoute', viewport: center, locating: false, mode: road.query.mode,
    destination: { id: 'target', name: 'Arrivo', coordinate: road.query.to, attributions: [], source: 'Test' },
  }));
  await act(async () => tasks.dispatch({ type: 'setOrigin', coordinate: road.query.from }));
  const before = attempts;
  for (const action of ['initial', 'recover', 'retry']) {
    if (action === 'recover') await recover();
    if (action === 'retry') await act(async () => planner.routes.refresh());
    assert.equal(attempts, before + Number(action === 'retry'));
    assert.equal(planner.routes.failureKind, kind);
    assert.equal(planner.routes.offlineCopy, kind === 'network');
    assert.equal(!!planner.routes.route, kind === 'network');
    assert.ok(planner.routes.error, 'retry stays available');
    assert.doesNotMatch(encode(), /simulated provider text/);
    if (planner.routes.offlineCopy) planner.startGuidance(); // Must ignore a stale Start tap.
  }
}
// A tap queued behind a swap or another saved trip belongs to the plan it replaced.
routeFailure = undefined;
await openSaved(routedRoad(30, 'walk'));
const first = planner;
await act(async () => {
  planner.swapEndpoints();
  planner.startGuidance();
});
assert.deepEqual(starts, [], 'a queued Start cannot use the pre-swap destination');
await act(async () => tasks.dispatch({ type: 'back' }));
await openSaved(routedRoad(45, 'bicycle'));
const beforeRetry = attempts;
await act(async () => {
  first.routes.refresh();
  first.startGuidance();
});
assert.equal(attempts, beforeRetry, 'an earlier Riprova cannot request the newly opened saved trip');
assert.deepEqual(starts, []);
await act(async () => planner.routes.refresh());
assert.equal(attempts, beforeRetry + 1, 'the current Riprova remains available');
const beforeRefresh = planner;
await act(async () => planner.routes.refresh());
assert.equal(attempts, beforeRetry + 2);
await act(async () => beforeRefresh.startGuidance());
assert.deepEqual(starts, [{ mode: 'bicycle', destination: planner.task.destination.coordinate }],
  'a refresh of the same session keeps Avvia');
assert.equal(outgoing, 0, 'no unsolicited provider requests');
await act(async () => root.unmount());
