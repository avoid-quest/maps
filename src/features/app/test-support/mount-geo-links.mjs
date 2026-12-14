/** Mounted React task and search hooks. Android resolution and the system chooser are exercised separately. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement } from 'react';
import { createEmptyRoot } from './empty-root.mjs';
import { topTask } from '../task-model';
import { useTaskModel } from '../useTaskModel';
import { prepareIndex } from '../../../services/place-index';
import { searchPreferences } from '../../../services/search-preferences';

const point = 'geo:0,0?q=45.0703,7.6869(Piazza%20Castello)';
const address = 'geo:0,0?q=Via+Nizza+224';
const noop = () => {};
const prompts = [], notices = [], requests = [], handoffs = [];
let inbox = point, resume;
const native = {
  take() { const value = inbox; inbox = null; return value; },
  addListener(event, callback) {
    assert.equal(event, 'onResume');
    resume = callback;
    return { remove() { resume = null; } };
  },
  async openElsewhere(uri) {
    handoffs.push(uri);
    throw new Error('No matching external app');
  },
};
mock.module('expo', () => ({ requireOptionalNativeModule: name => name === 'AvoidGeoLinks' ? native : null }));
mock.module('react-native', () => ({
  Platform: { OS: 'android' },
  Keyboard: { dismiss: noop },
  Alert: { alert: (title, message, buttons, options) => prompts.push({ title, message,
    cancel: buttons[0].onPress, accept: buttons[1].onPress, dismiss: options.onDismiss }) },
  ToastAndroid: { show: text => notices.push(text) },
  Linking: { openURL: () => assert.fail('An unfiltered VIEW can resolve to the sender') },
}));
globalThis.fetch = async input => {
  requests.push(new URL(input).searchParams.get('q'));
  return Response.json({ features: [] });
};
const { useSearch } = await import('../../search/useSearch');
const { useGeoLinks } = await import('../useGeoLinks');
const { useAppFeedback } = await import('../feedback');
await Promise.all([prepareIndex(), searchPreferences.initialize({ getItem: async () => null, setItem: async () => {} })]);
const center = { latitude: 45.0703, longitude: 7.6869 };
const camera = {
  searchCenter: center, touch: noop, areaChanged: false,
  searchHere: noop, focus(value) { this.searchCenter = value; },
};
const location = { cancel: noop };
const navigation = { visible: false, ready: false, busy: null, error: null };
let active = true;
let tasks, search, feedback;
function Harness() {
  tasks = useTaskModel();
  feedback = useAppFeedback(tasks);
  const places = { openPlace: place => tasks.dispatch({ type: 'openPlace', place }) };
  search = useSearch({ tasks, camera, location, sheet: { collapse: noop }, appActive: active,
    navigationVisible: navigation.visible, saved: [] });
  useGeoLinks({ appActive: active, navigation, tasks, search, places });
  return null;
}
const root = createEmptyRoot();
const render = () => act(async () => root.render(createElement(Harness)));
const send = uri => act(async () => { inbox = uri; resume(); });
const action = type => act(async () => tasks.dispatch({ type }));
const top = () => topTask(tasks.getState());
const pause = ms => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });

await render();
assert.equal(top().kind, 'browse', 'do not preempt a restoring session');
navigation.ready = true;
await render();
assert.equal(top().place.name, 'Punto sulla mappa');
assert.deepEqual(top().place.coordinate, center);
assert.equal(inbox, null);
await act(async () => feedback.openInOtherApp(top().place));
assert.equal(handoffs.length, 1);
assert.match(feedback.message, /Nessun’altra app/);
await action('back');
assert.equal(feedback.message, '', 'the error belongs to the closed sheet');
await send(point);
await act(async () => {
  const closing = feedback.openInOtherApp(top().place);
  tasks.dispatch({ type: 'back' });
  await closing;
});
assert.equal(feedback.message, '', 'a late rejection cannot attach to the next task');
await act(async () => resume());
assert.equal(top().kind, 'browse', 'normal resume does not replay the link');

active = false;
await render();
await send(address);
assert.equal(top().kind, 'browse');
active = true;
await render();
await pause(180);
assert.equal(search.query, 'Via Nizza 224');
assert.equal(search.result.places[0].name, search.query);
assert.equal(search.onlinePaused, true);
assert.equal(search.frame?.settled, true, 'the map shows the received address even when it is off screen');
await act(async () => search.changeQuery('Via Po 19'));
assert.equal(search.frame, null, 'editing retires the request to move the map');
await pause(180);
await act(async () => search.searchArea());
await pause(500);
assert.equal(search.onlinePaused, true);
assert.deepEqual(requests, [], 'receiving, editing or moving the map never discloses a query');

await send(point);
assert.equal(top().kind, 'search');
const prior = prompts.pop();
await send('geo:45,8');
const recent = prompts.pop();
await act(async () => { prior.accept(); recent.cancel(); recent.accept(); });
assert.equal(top().kind, 'search', 'old prompts cannot act after cancellation or replacement');
await send(point);
await act(async () => prompts.pop().accept());
assert.deepEqual(top().place.coordinate, center);
await action('back');
assert.equal(search.query, 'Via Po 19');
await act(async () => search.submit());
assert.deepEqual(requests, ['Via Po 19'], 'only the explicit submission is sent');

await act(async () => tasks.dispatch({ type: 'beginRoute', destination: search.result.places[0], viewport: center, locating: false }));
const planner = top();
assert.equal(planner.kind, 'planner');
await send(address);
assert.match(prompts.at(-1).message, /percorso/);
await act(async () => prompts.pop().dismiss());
assert.equal(top(), planner);
await send('geo:0,0?q=Via+Po&private=x');
assert.equal(top(), planner);
assert.equal(prompts.length, 0);
assert.doesNotMatch(notices.pop(), /private|Via Po/);
await send(point);
const confirmation = prompts.pop();
navigation.visible = true;
await render();
await act(async () => confirmation.accept());
await send(address);
assert.equal(prompts.length, 0);
assert.equal(top(), planner);
assert.match(notices.pop(), /navigazione/);
navigation.visible = false;
await render();
assert.equal(top(), planner, 'stopping guidance cannot open a delayed link');
await send(address);
await act(async () => prompts.pop().accept());
await pause(180);
assert.equal(top().kind, 'search');
assert.equal(search.query, 'Via Nizza 224');
assert.equal(search.onlinePaused, true);
assert.deepEqual(requests, ['Via Po 19']);
for (const uri of [point, address]) {
  const street = { kind: 'street', id: 'public-street', name: 'Via Po', coordinate: center, source: 'Test', attributions: [] };
  await act(async () => tasks.dispatch({ type: 'openPlace', place: street }));
  await act(async () => search.findHouseNumber(street));
  assert.equal(tasks.state.searchParents.length, 1);
  await send(uri);
  await act(async () => prompts.pop().accept());
  assert.equal(top().kind, uri === point ? 'place' : 'search');
  assert.equal(tasks.state.searchParents, undefined, 'an accepted link starts outside the old lookup');
  await action('back');
  assert.equal(top().kind, 'browse');
}
await action('toggleSettings');
await send(address);
await act(async () => prompts.pop().accept());
assert.equal(search.query, 'Via Nizza 224', 'an accepted text link can replace settings above the bare map');
assert.equal(top().kind, 'search');
await action('back');
const stop = { id: '472', code: '472', coordinate: center, name: 'Castello', lines: ['15'] };
await act(async () => tasks.dispatch({ type: 'restoreJourney', destination: planner.destination,
  origin: { coordinate: center, label: 'Partenza' }, travel: { mode: 'transit', transitTime: { kind: 'now' } } }));
await act(async () => tasks.dispatch({ type: 'openJourneyStop', stop }));
await act(async () => search.openLocalQuery('fermata Castello', center));
await send(point);
assert.match(prompts.at(-1).message, /percorso/, 'confirmation must mention a covered journey');
await act(async () => prompts.pop().accept());
assert.equal(top().kind, 'place');
await action('back');
assert.equal(top().kind, 'browse');
assert.deepEqual(requests, ['Via Po 19']);
await act(async () => root.unmount());
assert.equal(resume, null);
