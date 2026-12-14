/** Mount the actual stop and saved-list actions. The host captures labels and presses, not layout or native gestures. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement, Fragment } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { topTask } from '../../app/task-model';
import { TaskStateProvider, useTaskModel } from '../../app/useTaskModel';
import { savedTravel, STOPS_STORAGE_KEY } from '../../../services/saved-travel';
import { adoptCatalog, catalogStop } from '../../../transit-data/stop-catalog';
import { INITIAL_REFRESH_STATE } from '../../../transit-data/refresh-policy';
import { fixturePackage, fixtureReader, rome } from '../../../transit-data/test-support/fixture';

const root = createEmptyRoot();
const noop = () => null;
const requests = [];
globalThis.fetch = (_, options) => new Promise(resolve => requests.push({ signal: options.signal, resolve }));
Date.now = () => rome('20261109', '08:00');
const original = fixtureReader();
const rerouted = fixturePackage();
rerouted.routes[0][3] = '10N';
const moved = fixturePackage();
moved.stops[0][3] += 0.00001;
const listeners = new Set();
let reader = original;
let status = { meta: reader.meta, refresh: INITIAL_REFRESH_STATE, updateSupported: true, phase: 'ready' };
const current = async () => ({ meta: reader.meta, reader });
mock.module('../../../transit-data/runtime', () => ({
  timetableService: {
    subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
    status: () => status, current, forScheduledBoard: current, check: noop,
  },
  remapService: {},
}));
const navigation = { back: () => false, visible: false, snapshot: { status: 'idle' }, transitPlan: null };
const camera = { center: { latitude: 45.07, longitude: 7.68 }, focus: noop, bookmark: noop, restoreView: noop };
const location = { cancel: noop };
const recovery = [];
const search = { hasSearch: false, result: { places: [], coverage: {} }, openLocalQuery: (...args) => recovery.push(args) };
let tasks, transit, map, frame, sheet, androidBack, alerts, route;
function control(props) {
  frame.controls.set(props.accessibilityLabel ?? props.label ?? props.subtitle ?? props.children, props);
  return null;
}
mock.module('react-native', () => ({
  StyleSheet: {},
  useWindowDimensions: () => ({ width: 400, fontScale: 1 }),
  Platform: { OS: 'android' }, Switch: noop, ActivityIndicator: noop, Keyboard: { dismiss: noop, isVisible: () => false },
  Alert: {}, BackHandler: { addEventListener(_name, listener) { androidBack = listener; return { remove: noop }; } },
  View({ children, accessibilityLabel }) {
    if (accessibilityLabel?.startsWith('Linea ')) frame.rows.push(accessibilityLabel);
    if (accessibilityLabel?.startsWith('Viaggio ·')) frame.visit = accessibilityLabel;
    return children;
  },
}));
mock.module('expo-constants', () => ({ default: { expoConfig: { version: '0.0.0' } } }));
mock.module('../../../ui', () => ({
  Button: control, Chip: control, IconButton: control, ListRow: control, EmptyState: noop, Icon: noop,
  Notice({ text }) { frame.notices.push(text); return null; },
  SheetFlatList({ data, renderItem }) { return data.map(item => createElement(Fragment, { key: item.saved.id }, renderItem({ item }))); },
  Disclosure: noop, Display: noop, Divider: noop, Num: noop, Text: noop, SectionHeader: noop, TransitLineBadge: noop,
  switchColors: noop, transitModeFromLineName: noop, useHairlines: () => ({}),
}));
mock.module('../../../ui/PressableSurface', () => ({ PressableSurface: control }));
mock.module('../../../ui/Text', () => ({ Text({ children, accessibilityRole }) {
  if (children === 'Passaggi da ora') frame.upcoming = true;
  if (accessibilityRole === 'header') frame.headings.push(children);
  return null;
} }));
mock.module('../../../theme', () => ({ useThemeColors: () => ({}), useTheme: () => ({ map: {} }) }));
mock.module('../../app/feedback', () => ({ useFeedback: () => ({ openLink: noop }) }));
mock.module('../../map/useDistanceReference', () => ({ useDistanceReference: () => ({ kind: 'map', coordinate: camera.center }) }));
mock.module('../../map/useMapModel', () => ({ useMapContext: () => ({ camera, location }) }));
mock.module('../../map/MapCanvas', () => ({ default: props => { map = props; return null; } }));
mock.module('../../navigation/useGuidanceCamera', () => ({ useGuidanceCamera: noop }));
mock.module('../../navigation/useNavigation', () => ({ useNavigationContext: () => navigation }));
mock.module('../../search/useSearch', () => ({ useSearchContext: () => search }));
mock.module('../../places/usePlaces', () => ({ usePlacesContext: () => ({ saved: [] }) }));
mock.module('../../planner/JourneyBookmark', () => ({ confirmJourneyRemoval: noop }));
mock.module('../../planner/usePlanner', () => ({ usePlannerContext: () => ({ routes: { route } }) }));
mock.module('../ProviderBoard', () => ({ ProviderBoardView: noop, TransitousDisclosure: noop }));
const { useTransit, TransitProvider } = await import('../useTransit');
const { SheetProvider, useSheetState } = await import('../../app/sheet');
const { useAndroidBack } = await import('../../app/useAndroidBack');
const { SavedTravelPanel } = await import('../SavedTravelPanel');
const { StopSheet } = await import('../StopSheet');
const { AppMap } = await import('../../app/AppMap');
const { JourneyTimeline } = await import('../../planner/TransitJourney');

function Harness() {
  tasks = useTaskModel();
  sheet = useSheetState(tasks, camera);
  transit = useTransit({ tasks, camera, location, navigation, appActive: true });
  useAndroidBack({ tasks, sheet, navigation, search, location });
  if (alerts) transit = { ...transit, board: { ...transit.board, alerts } };
  frame = { controls: new Map(), rows: [], notices: [], headings: [] };
  const top = topTask(tasks.state);
  const content = top.kind === 'stop' || top.kind === 'journeyStop' ? createElement(StopSheet, { stop: top.stop, now: Date.now() })
    : top.kind === 'planner' ? createElement(JourneyTimeline, { plan: route, now: Date.now(), scroll: sheet.scroll, onOpenStop: transit.openJourneyStop })
    : top.kind === 'saved' ? createElement(SavedTravelPanel, { section: 'stops', snapshot: transit.savedTravel, onOpenStop: transit.openStop }) : null;
  return createElement(TaskStateProvider, { value: tasks.state },
    createElement(SheetProvider, { value: sheet },
      createElement(TransitProvider, { value: transit }, createElement(AppMap), content)));
}
const press = async label => {
  const button = frame.controls.get(label);
  assert.ok(button && !button.busy && !button.disabled, [label, ...frame.controls.keys()].join(' / '));
  await act(async () => { await button.onPress(); });
};
const back = () => act(async () => tasks.dispatch({ type: 'back' }));
const publish = next => act(async () => {
  reader = next;
  status = { ...status, meta: reader.meta };
  for (const listener of listeners) listener();
  await adoptCatalog(reader);
});
const disk = new Map();
await savedTravel.initialize({ getItem: async key => disk.get(key) ?? null, setItem: async (key, value) => disk.set(key, value) });
await adoptCatalog(reader);
const stop = catalogStop('A');
await act(async () => root.render(createElement(Harness)));
await act(async () => transit.openStop(stop));
for (const snap of [null, 'peek', 'half', 'full']) {
  if (snap) await act(async () => sheet.request(snap));
  await press('Filtra per linea');
  assert.equal(sheet.requested, 'full');
  assert.equal(sheet.inspectingItem, true);
  assert.equal(sheet.boardSection, 'lines');
  assert.ok(frame.controls.has('Solo linea 10'));
  await act(async () => { assert.equal(androidBack(), true); });
  assert.equal(sheet.requested, snap);
  assert.equal(sheet.inspectingItem, false);
  assert.equal(frame.controls.has('Solo linea 10'), false);
  assert.equal(topTask(tasks.state).kind, 'stop');
}
await press('Filtra per linea');
sheet.scroll.current = 340;
await press('Solo linea 4');
assert.equal(sheet.requested, 'full', 'a previously expanded board stays expanded after selection');
assert.equal(sheet.scroll.current, 0, 'return to the refresh and chosen-line controls');
await press('Linea 4, mostra tutte le linee');
await act(async () => sheet.request('half'));
alerts = { alerts: [{ id: 'notice', title: 'Deviazione', description: 'Cambio di fermata' }], fetchedAt: Date.now(), sourceUpdatedAt: Date.now(), warnings: [], source: 'GTT' };
await act(async () => root.render(createElement(Harness)));
await press('Avvisi (1)');
assert.equal(sheet.requested, 'full');
assert.equal(sheet.boardSection, 'alerts');
await press('Filtra per linea');
assert.equal(sheet.boardSection, 'lines');
assert.equal(frame.controls.has('Nascondi avvisi'), false, 'do not stack notices on the line selector');
await press('Chiudi filtro');
assert.equal(sheet.requested, 'half', 'switching sections does not replace the original height');
alerts = undefined;
await press('Filtra per linea');
sheet.scroll.current = 370;
const restored = sheet.pages().at(-1);
assert.equal(restored.snap, 'half', 'recovery does not persist the transient picker height');
assert.equal(restored.scroll.current, 0, 'a picker offset is not a departure-list offset');
await act(async () => tasks.dispatch({ type: 'toggleSettings' }));
await back();
assert.equal(sheet.requested, 'half');
assert.equal(sheet.boardSection, undefined);
assert.equal(sheet.scroll.current, 0);
await press('Filtra per linea');
await act(async () => sheet.request('peek'));
assert.equal(sheet.boardSection, undefined);
await act(async () => sheet.request('half'));
assert.equal(frame.controls.has('Solo linea 10'), false, 'a drag cancels the temporary section');
await press('Filtra per linea');
await press('Solo linea 10');
assert.ok(frame.rows.some(row => row.startsWith('Linea 10, EPSILON')));
assert.equal(sheet.requested, 'half');
assert.equal(sheet.boardSection, undefined);
await act(async () => sheet.request('full'));
await press('Salva la fermata 101, linea 10');
assert.equal(sheet.requested, 'full', 'a later height change is not undone by a rerender');
const bytes = disk.get(STOPS_STORAGE_KEY);
assert.equal(JSON.parse(bytes).stops[0].line, '10');
const staleFilter = sheet.inspectBoard;
await act(async () => { tasks.dispatch({ type: 'openTab', tab: 'saved' }); staleFilter('lines'); });
assert.equal(sheet.requested, null, 'a late press does not expand the replacement task');
assert.equal(sheet.boardSection, undefined);
const shortcut = [...frame.controls.keys()].find(label => label.startsWith('Linea 10, ALFA, Fermata 101 · verso EPSILON'));
assert.ok(shortcut);
assert.ok(requests.every(request => request.signal.aborted), 'the saved list loads no provider data');
await press(shortcut);
assert.equal(transit.boardLine, '10');
assert.ok(frame.rows.length && frame.rows.every(row => row.startsWith('Linea 10, EPSILON')));
await press('Linea 10, mostra tutte le linee');
assert.ok(frame.rows.some(row => row.startsWith('Linea 4, DELTA')));
assert.equal(disk.get(STOPS_STORAGE_KEY), bytes, 'temporarily inspecting every departure does not rewrite a save');
await back();
await act(async () => map.onPressMarker(stop.id));
assert.equal(transit.boardLine, '10', 'the saved marker agrees with its row');
await publish(fixtureReader(rerouted));
assert.equal(transit.boardLine, undefined);
assert.ok(frame.notices.some(text => text.includes('linea 10 non risulta')));
assert.ok(frame.rows.some(row => row.startsWith('Linea 4,')));
await back();
const changed = 'Fermata 101 · linea 10 non indicata nei nuovi orari. Vedi tutte le linee.';
await press(changed);
assert.equal(transit.boardLine, undefined);
await press('Salva tutte le linee');
assert.equal(frame.notices.some(text => text.includes('linea 10 non risulta')), false);
await publish(original);
await press('Filtra per linea');
await press('Solo linea 10');
await press('Salva linea 10');
assert.equal(transit.savedTravel.stops.length, 1);
assert.equal(transit.savedTravel.stops[0].line, '10');
await publish(fixtureReader(moved));
assert.ok(frame.notices.some(text => text.includes('fermata 101 è cambiata')));
assert.equal(frame.rows.length, 0);
assert.equal(map.markers.length, 0, 'the obsolete platform has no active pin');
assert.equal(frame.controls.size, 0, 'a reused stop ID cannot offer the wrong directions or board');
await back();
assert.equal(map.markers.length, 0);
assert.equal(transit.savedTravel.stops[0].current, null);
await press('Fermata 101 non riconosciuta. Cerca per nome.');
assert.deepEqual(recovery, [['fermata ALFA', stop.coordinate]], 'offer a local lookup without choosing another platform');
await publish(original);
assert.ok(frame.controls.has(shortcut), 'a rollback recovers the original platform and line');
search.hasSearch = true;
search.transit = { code: null, named: [], explicit: true, line: { name: '4', stops: [stop] } };
await act(async () => tasks.dispatch({ type: 'focusSearch' }));
await act(async () => map.onPressMarker(stop.id));
assert.equal(transit.boardLine, '4', 'a typed line takes precedence over a saved line outside Salvati');
assert.equal(frame.upcoming, undefined, 'a stop outside the planner has no trip context');
await back();

// Inspect the chosen trip at a saved stop, change the filter and return to the expanded itinerary.
const endpoint = value => ({ ...value, id: 'mato:gtt:' + value.code });
const destination = catalogStop('D');
route = { id: 'chosen', mode: 'transit', fetchedAt: Date.now(), legs: [{
  id: 'outbound', line: '4', mode: 'tram', headsign: 'DELTA', transitLeg: true, geometry: [],
  fromStop: endpoint(stop), toStop: endpoint(destination), durationSeconds: 540,
  departureAt: rome('20261109', '14:00'), arrivalAt: rome('20261109', '14:09'), timingStatus: 'scheduled',
  intermediateStops: ['Uno', 'Due', 'Tre', 'Quattro'].map(name => ({ name, id: name })),
}] };
await act(async () => tasks.dispatch({ type: 'restoreJourney', destination, origin: { coordinate: stop.coordinate, label: stop.name },
  travel: { mode: 'transit', transitTime: { kind: 'now' } } }));
await act(async () => sheet.request('full'));
sheet.scroll.current = 470;
await press('Mostra fermate');
await press('Partenze della fermata 101, ALFA, linea 4');
assert.equal(transit.boardLine, '4');
assert.equal(frame.visit, 'Viaggio · Salita 14:00 · Linea 4, Verso DELTA, Orario programmato');
assert.ok(frame.upcoming && frame.rows.some(row => row.includes('08:00')));
alerts = { alerts: [
  { id: 'broad', title: 'Evento', description: 'Possibili ritardi.', target: { scope: 'general', lines: [] } },
  { id: 'stop', title: 'Spostamento', description: 'Vedi avviso.', target: { scope: 'stop', lines: [] } },
  { id: 'local', title: 'Deviazione', description: 'Fermate temporanee. '.repeat(15), url: 'https://www.gtt.to.it',
    target: { scope: 'route', lines: ['4', '10'] } },
], fetchedAt: Date.now(), sourceUpdatedAt: Date.now(), warnings: [], source: 'GTT' };
await act(async () => root.render(createElement(Harness)));
const targeted = 'Avvisi per la linea 4 (1), 3 in totale';
assert.equal(frame.controls.get(targeted).children, 'Avvisi (1)');
await press(targeted);
assert.deepEqual(frame.headings, ['Linea 4', 'Fermata 101', 'Altri avvisi GTT']);
assert.ok(frame.controls.has('Apri la fonte · Deviazione'));
await press('Leggi tutto · Deviazione');
assert.equal(sheet.boardSection, 'alerts');
await press('Riduci testo · Deviazione');
assert.equal(sheet.boardSection, 'alerts');
await act(async () => { assert.equal(androidBack(), true); });
alerts = { ...alerts, sourceUpdatedAt: Date.now() - 301_000 };
await act(async () => root.render(createElement(Harness)));
assert.equal(frame.controls.get(targeted + ' · da verificare').children, 'Avvisi (1) · da verificare');
alerts = { ...alerts, sourceUpdatedAt: Date.now(), alerts: [
  ...Array.from({ length: 31 }, (_, index) => ({ id: 'agency' + index, title: 'Avviso ' + index, description: '' })),
  alerts.alerts[2],
  { id: 'last', title: 'Ultimo', description: 'Avviso con fonte', url: 'https://www.gtt.to.it' },
] };
await act(async () => root.render(createElement(Harness)));
await press('Avvisi per la linea 4 (1), 33 in totale');
assert.ok(frame.controls.has('Leggi tutto · Deviazione'));
assert.equal(frame.controls.has('Apri la fonte · Ultimo'), false);
await press('Altri avvisi (3)');
assert.ok(frame.controls.has('Apri la fonte · Ultimo'));
await act(async () => { assert.equal(androidBack(), true); });
alerts = undefined;
await press('Linea 4, mostra tutte le linee');
assert.ok(frame.rows.some(row => row.startsWith('Linea 10,')));
assert.match(frame.visit, /Salita 14:00 · Linea 4/);
await act(async () => { assert.equal(androidBack(), true); });
assert.equal(sheet.scroll.current, 470);
assert.ok(frame.controls.has('Nascondi fermate'));
await press('Partenze della fermata 104, DELTA');
assert.match(frame.visit, /Discesa 14:09 · Linea 4/);
await back();
assert.ok(frame.controls.has('Nascondi fermate'));
route = { ...route, id: 'different' };
await act(async () => root.render(createElement(Harness)));
assert.ok(frame.controls.has('Mostra fermate') && !frame.controls.has('Nascondi fermate'));
await act(async () => root.unmount());
