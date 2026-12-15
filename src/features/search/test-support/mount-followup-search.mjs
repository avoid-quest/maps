/** React interaction tests. Native keyboard, gesture and layout timing need Android checks. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement, useImperativeHandle } from 'react';
import { disputedPin } from '../../../services/branch-review';
import { placeCatalog } from '../../../services/place-catalog';
import { prepareIndex } from '../../../services/place-index';
import { searchPreferences } from '../../../services/search-preferences';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { hasTaskAboveRoot, topTask } from '../../app/task-model';
import { encodeTask, resumeTask } from '../../app/task-resume';
import { TaskStateProvider, useTaskModel } from '../../app/useTaskModel';

const root = createEmptyRoot();
const noop = () => null;
const frames = [], requests = [];
globalThis.requestAnimationFrame = callback => frames.push(callback);
globalThis.fetch = (input, options) => new Promise(resolve => {
  requests.push({ signal: options.signal, text: new URL(String(input)).searchParams.get('q'), resolve });
});
const storage = { getItem: async () => null, setItem: async () => {} };
mock.module('@react-native-async-storage/async-storage', () => ({ default: storage }));
let androidBack, controls, field, visible = false;
mock.module('react-native', () => ({
  Alert: {}, BackHandler: { addEventListener(_name, listener) { androidBack = listener; return { remove: noop }; } },
  Platform: { OS: 'android' },
  Keyboard: { dismiss() { visible = false; }, isVisible: () => visible },
  useWindowDimensions: () => ({ width: 360, scale: 2, fontScale: 1 }),
  Pressable: noop, View: ({ children }) => children,
  TextInput(props) {
    field = props;
    useImperativeHandle(props.ref, () => ({
      focus() { visible = true; props.onFocus(); },
      blur() { visible = false; props.onBlur(); },
      isFocused: () => visible,
    }));
    return null;
  },
}));
mock.module('../../../theme', () => ({ useThemeColors: () => ({}) }));
mock.module('../../../ui', () => ({
  Icon: noop, useHairlines: () => ({}), IconButton({ label, onPress }) { controls.set(label, onPress); return null; },
}));
mock.module('../../../ui/Text', () => ({ useInputSpacing: noop }));
const { useMapCamera } = await import('../../map/useMapCamera');
const { useSheetState } = await import('../../app/sheet');
const { useAndroidBack } = await import('../../app/useAndroidBack');
const { useShellController, ShellActionsProvider } = await import('../../app/useShellActions');
const { useSearch, SearchProvider } = await import('../useSearch');
const { SearchField } = await import('../SearchField');
await Promise.all([prepareIndex(), searchPreferences.initialize(storage)]);
const listing = placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33');
assert.ok(disputedPin(listing));
const saved = [listing];
const location = { cancel: noop };
const navigation = { back: () => false };
let tasks, camera, sheet, search, shell, active = true;
function Harness() {
  tasks = useTaskModel();
  camera = useMapCamera();
  sheet = useSheetState(tasks, camera);
  search = useSearch({ tasks, camera, sheet, location, appActive: active, navigationVisible: false, saved });
  shell = useShellController({ tasks, camera, sheet, location, search });
  useAndroidBack({ tasks, sheet, search, location, navigation });
  controls = new Map();
  return createElement(TaskStateProvider, { value: tasks.state },
    createElement(ShellActionsProvider, { value: shell },
      createElement(SearchProvider, { value: search }, hasTaskAboveRoot(tasks.state) ? null
        : createElement(SearchField, { begin: noop, end: noop }))));
}
const run = callback => act(async () => { callback(); });
const render = () => run(() => root.render(createElement(Harness)));
const pause = ms => act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); });
const press = label => run(() => { assert.ok(controls.has(label), label); controls.get(label)(); });
const back = () => run(() => assert.equal(androidBack(), true));
const top = () => topTask(tasks.getState());
await render();

// Salvati → a disputed pin → local verification. Preserve both the warning and the list.
await run(() => { shell.openTab('saved'); shell.showSaved('places'); });
await run(() => sheet.request('full'));
const savedList = sheet.scroll;
savedList.current = 640;
await run(() => tasks.dispatch({ type: 'openPlace', place: listing }));
await run(() => sheet.request('full'));
const warning = sheet.scroll;
warning.current = 78;
const original = camera.bookmark();
await run(() => search.openLocalQuery(listing.address));
await pause(180);
assert.equal(field.value, listing.address);
assert.equal(search.onlinePaused, true);
assert.equal(sheet.requested, null);
assert.equal(sheet.scroll.current, 0);
assert.ok(controls.has('Indietro'));
assert.equal(search.frame?.settled, true);
const originalFrame = search.frame.key;
await run(() => { camera.touch('gesture'); camera.userMoved({ latitude: 45.08, longitude: 7.72 }, 17); });
assert.ok(camera.areaChanged);
const originalReference = search.center;
await run(search.showOnMap);
assert.equal(search.onlinePaused, true);
assert.deepEqual(search.center, originalReference);
assert.equal(sheet.requested, 'peek');
assert.equal(camera.areaChanged, false);
assert.notEqual(search.frame.key, originalFrame);
assert.equal(search.frame.settled, true);
await run(() => sheet.collapse());
const raw = encodeTask({ state: tasks.state, view: camera.bookmark(), pages: sheet.pages(), query: search.query,
  editor: '', filters: [], preview: noop });
assert.ok(!raw.includes(listing.id), 'the hidden saved place is absent from Android snapshots');
const restored = resumeTask(raw);
assert.equal(restored.query, listing.address);
assert.deepEqual(restored.pages.map(page => [page.key, page.scroll.current]), [['search', 0]]);
assert.equal(restored.state.searchParents, undefined);
await run(() => shell.toggleSettings());
await back();
assert.equal(top().kind, 'search');
active = false;
await render();
active = true;
await render();
await pause(500);
assert.deepEqual(requests, []);
await back();
assert.equal(top().place, listing);
assert.equal(sheet.scroll, warning);
assert.equal(sheet.requested, 'full');
assert.equal(sheet.scroll.current, 78);
assert.deepEqual(camera.bookmark().searchCenter, original.searchCenter);
assert.deepEqual(camera.bookmark().center, { latitude: 45.08, longitude: 7.72 }, 'a deliberate move survives a lookup');
assert.equal(search.frame, null);
await run(shell.closeTopTask);
assert.equal(top().section, 'places');
assert.equal(sheet.scroll, savedList);
assert.equal(sheet.scroll.current, 640);
await run(shell.closeTask);

// Local street refinement plus a nested address verification. Abandon a real, pending lookup.
const street = { kind: 'street', id: 'public-street', name: 'Via Venti Settembre',
  coordinate: { latitude: 45.0703, longitude: 7.6869 }, source: 'Test', attributions: [] };
await run(() => search.openLocalQuery('Via XX Settembre'));
await run(() => sheet.request('full'));
const streetList = sheet.scroll;
streetList.current = 395;
await run(() => tasks.dispatch({ type: 'openPlace', place: street }));
await run(() => search.findHouseNumber(street));
await run(() => { field.onLayout(); frames.shift()(); });
assert.equal(visible, true);
assert.equal(field.value, street.name + ' ');
await run(() => field.onChangeText(field.value + '64'));
await pause(180);
assert.equal(search.result.places[0].name, 'Via Venti Settembre 64');
await back();
assert.equal(visible, false);
assert.equal(top().kind, 'search');
await run(() => tasks.dispatch({ type: 'openPlace', place: listing }));
await run(() => search.openLocalQuery(listing.address));
await press('Indietro');
assert.equal(top().place, listing);
await run(shell.closeTopTask);
assert.equal(field.value, 'Via Venti Settembre 64');
await pause(180);
assert.equal(search.onlinePaused, true);
assert.equal(requests.length, 0);
// Android's submit event carries the field's text.
await run(() => field.onSubmitEditing({ nativeEvent: { text: field.value } }));
assert.equal(requests.length, 1);
assert.equal(requests[0].text, field.value);
const oldField = field;
await press('Indietro');
assert.equal(top().place, street);
assert.equal(requests[0].signal.aborted, true);
await run(() => {
  oldField.onFocus();
  oldField.onChangeText('Via Po 33');
  oldField.onSubmitEditing({ nativeEvent: { text: 'Via Po 33' } });
});
assert.equal(top().place, street, 'events from a removed field cannot replace the restored task');
await run(shell.closeTopTask);
await run(() => requests[0].resolve(Response.json({ features: [] })));
await pause(180);
await pause(500);
assert.equal(field.value, 'Via XX Settembre');
assert.equal(sheet.scroll, streetList);
assert.equal(sheet.scroll.current, 395);
assert.equal(search.onlinePaused, true);
assert.equal(requests.length, 1, 'Back and late provider completion never disclose the original query');
await press('Chiudi ricerca');
assert.equal(top().kind, 'browse');

// A changed stop may suggest searching a distant area. Back undoes the automatic move.
await run(() => { shell.openTab('saved'); shell.showSaved('stops'); });
const before = camera.bookmark();
const lookup = () => search.openLocalQuery('fermata Castello', { latitude: 45.08, longitude: 7.66 });
await run(lookup);
assert.notDeepEqual(camera.bookmark().center, before.center);
await press('Indietro');
assert.equal(top().section, 'stops');
assert.deepEqual(camera.bookmark(), before);
await run(lookup);
await run(shell.closeTask);
assert.equal(top().kind, 'browse');
assert.equal(tasks.state.searchParents, undefined);
assert.equal(search.query, '');
assert.equal(androidBack(), false);
await run(() => root.unmount());
