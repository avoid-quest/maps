/** Mount the actual stop and saved-list actions. The host captures labels and presses, not layout or native gestures. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement, Fragment } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { topTask } from '../../app/task-model';
import { TaskStateProvider, useTaskModel } from '../../app/useTaskModel';
import { savedTravel, STOPS_STORAGE_KEY } from '../../../services/saved-travel';
import { boardAnswer, installMato, settle } from './mato-fake.mjs';

const root = createEmptyRoot();
const noop = () => null;
Date.now = () => Date.parse('2026-11-09T06:55:00Z');
const at = (hour, minute) => Date.parse(`2026-11-09T${String(hour - 1).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
const stop = { id: 'gtt:101', code: '101', name: 'ALFA', coordinate: { latitude: 45.07, longitude: 7.68 }, lines: [] };
const destination = { id: 'gtt:104', code: '104', name: 'DELTA', coordinate: { latitude: 45.08, longitude: 7.69 }, lines: [] };
const departures = [
  { line: '4', headsign: 'DELTA', at: at(8, 0) }, { line: '10', headsign: 'EPSILON', at: at(8, 5) },
  { line: '4', headsign: 'DELTA', at: at(8, 10), realtime: true, scheduled: at(8, 8) }, { line: '10', headsign: 'EPSILON', at: at(8, 20) },
];
let boardAlerts = { alerts: [], routeAlerts: {} };
let unreadable = false;
const requests = installMato((name, variables) => name !== 'Board' ? undefined : variables.id === 'gtt:101'
  ? boardAnswer({ ...stop, lat: 45.07, lon: 7.68, routes: { 4: 'TRAM', 10: 'BUS' }, departures, unreadable, ...boardAlerts })
  : boardAnswer({ ...destination, lat: 45.08, lon: 7.69, routes: { 4: 'TRAM' }, departures: [{ line: '4', headsign: 'ALFA', at: at(8, 30) }] }));
const navigation = { back: () => false, visible: false, snapshot: { status: 'idle' }, transitPlan: null };
const camera = { center: { latitude: 45.07, longitude: 7.68 }, focus: noop, bookmark: noop, restoreView: noop };
const location = { cancel: noop };
const recovery = [];
const search = { hasSearch: false, result: { places: [], coverage: {} }, openLocalQuery: (...args) => recovery.push(args) };
let tasks, transit, map, frame, sheet, androidBack, route;
function control(props) {
  frame.controls.set(props.accessibilityLabel ?? props.label ?? props.subtitle ?? props.children, props);
  return null;
}
mock.module('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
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
  frame = { controls: new Map(), rows: [], notices: [], headings: [] };
  const top = topTask(tasks.state);
  const content = top.kind === 'stop' || top.kind === 'journeyStop' ? createElement(StopSheet, { now: Date.now() })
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
const load = () => act(async () => { await settle(450); });
const withAlerts = async value => { boardAlerts = value; await act(async () => transit.board.refresh()); await load(); };
const disk = new Map();
await savedTravel.initialize({ getItem: async key => disk.get(key) ?? null, setItem: async (key, value) => disk.set(key, value) });
await act(async () => root.render(createElement(Harness)));
await act(async () => transit.openStop(stop));
await load();
assert.equal(requests.at(-1).variables.id, 'gtt:101');
assert.ok(!frame.notices.some(text => /Dati incompleti/.test(text)));
unreadable = true;
await act(async () => transit.board.refresh());
await load();
assert.ok(frame.notices.some(text => /Dati incompleti/.test(text)), 'an unreadable line is reported, not hidden');
assert.ok(frame.rows.some(row => row.startsWith('Linea 4,')) && frame.rows.some(row => row.startsWith('Linea 10,')), 'the readable lines stay listed');
unreadable = false;
await act(async () => transit.board.refresh());
await load();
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
await withAlerts({ alerts: [{ id: 'notice', alertHeaderText: 'Deviazione', alertDescriptionText: 'Cambio di fermata' }], routeAlerts: {} });
await press('Avvisi (1)');
assert.equal(sheet.requested, 'full');
assert.equal(sheet.boardSection, 'alerts');
await press('Filtra per linea');
assert.equal(sheet.boardSection, 'lines');
assert.equal(frame.controls.has('Nascondi avvisi'), false, 'do not stack notices on the line selector');
await press('Chiudi filtro');
assert.equal(sheet.requested, 'half', 'switching sections does not replace the original height');
await withAlerts({ alerts: [], routeAlerts: {} });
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
assert.deepEqual(frame.rows.map(row => row.split(', ').slice(0, 3).join(', ')), ['Linea 10, EPSILON, Orari programmati'], 'two timetable times share one row');
assert.equal(sheet.requested, 'half');
assert.equal(sheet.boardSection, undefined);
await act(async () => sheet.request('full'));
await press('Salva la fermata 101, linea 10');
assert.equal(sheet.requested, 'full', 'a later height change is not undone by a rerender');
const bytes = disk.get(STOPS_STORAGE_KEY);
assert.deepEqual(JSON.parse(bytes).stops.map(item => [item.id, item.line]), [['gtt:101', '10']]);
const staleFilter = sheet.inspectBoard;
await act(async () => { tasks.dispatch({ type: 'openTab', tab: 'saved' }); staleFilter('lines'); });
assert.equal(sheet.requested, null, 'a late press does not expand the replacement task');
assert.equal(sheet.boardSection, undefined);
const shortcut = [...frame.controls.keys()].find(label => label.startsWith('Linea 10, ALFA, Fermata 101 · linea 10'));
assert.ok(shortcut, [...frame.controls.keys()].join(' / '));
const fetched = requests.length;
await press(shortcut);
await load();
assert.equal(requests.length, fetched + 1, 'opening the saved stop asks MATO for fresh departures');
assert.equal(transit.boardLine, '10');
assert.ok(frame.rows.length && frame.rows.every(row => row.startsWith('Linea 10, EPSILON')));
await press('Linea 10, mostra tutte le linee');
assert.ok(frame.rows.some(row => row.startsWith('Linea 4, DELTA, Previsione MATO')), 'a prediction is labelled as MATO’s, not as confirmed live data');
assert.equal(disk.get(STOPS_STORAGE_KEY), bytes, 'temporarily inspecting every departure does not rewrite a save');
await back();
await act(async () => map.onPressMarker(stop.id));
assert.equal(transit.boardLine, '10', 'the saved marker agrees with its row');
await press('Linea 10, mostra tutte le linee');
await press('Salva tutte le linee');
assert.equal(JSON.parse(disk.get(STOPS_STORAGE_KEY)).stops[0].line, undefined);
await press('Filtra per linea');
await press('Solo linea 10');
await press('Salva linea 10');
assert.equal(transit.savedTravel.stops.length, 1);
assert.equal(transit.savedTravel.stops[0].line, '10');
await back();
search.hasSearch = true;
search.transit = { code: null, named: [], explicit: true, line: { name: '4', stops: [stop] } };
await act(async () => tasks.dispatch({ type: 'focusSearch' }));
await act(async () => map.onPressMarker(stop.id));
assert.equal(transit.boardLine, '4', 'a typed line takes precedence over a saved line outside Salvati');
assert.equal(frame.upcoming, undefined, 'a stop outside the planner has no trip context');
await back();

// Inspect the chosen trip at a saved stop, change the filter and return to the expanded itinerary.
const endpoint = value => ({ ...value, id: 'mato:' + value.id });
route = { id: 'chosen', mode: 'transit', fetchedAt: Date.now(), legs: [{
  id: 'outbound', line: '4', mode: 'tram', headsign: 'DELTA', transitLeg: true, geometry: [],
  fromStop: endpoint(stop), toStop: endpoint(destination), durationSeconds: 540,
  departureAt: at(14, 0), arrivalAt: at(14, 9), timingStatus: 'scheduled',
  intermediateStops: ['Uno', 'Due', 'Tre', 'Quattro'].map(name => ({ name, id: name })),
}] };
await act(async () => tasks.dispatch({ type: 'restoreJourney', destination: { ...destination, source: 'MATO', attributions: [] },
  origin: { coordinate: stop.coordinate, label: stop.name }, travel: { mode: 'transit', transitTime: { kind: 'now' } } }));
await act(async () => sheet.request('full'));
sheet.scroll.current = 470;
await press('Mostra fermate');
boardAlerts = { alerts: [{ id: 'stop', alertHeaderText: 'Spostamento', alertDescriptionText: 'Vedi avviso.' }], routeAlerts: {
  4: [{ id: 'local', alertHeaderText: 'Deviazione', alertDescriptionText: 'Fermate temporanee. '.repeat(15), alertUrl: 'https://www.gtt.to.it' }],
  10: [{ id: 'local', alertHeaderText: 'Deviazione', alertDescriptionText: 'Fermate temporanee. '.repeat(15), alertUrl: 'https://www.gtt.to.it' }],
} };
await press('Partenze della fermata 101, ALFA, linea 4');
await load();
assert.equal(transit.boardLine, '4');
assert.equal(frame.visit, 'Viaggio · Salita 14:00 · Linea 4, Verso DELTA, Orario programmato');
assert.ok(frame.upcoming && frame.rows.some(row => row.includes('08:00')));
const targeted = 'Avvisi per la linea 4 (1), 2 in totale';
assert.equal(frame.controls.get(targeted).children, 'Avvisi (1)');
await press(targeted);
assert.deepEqual(frame.headings, ['Linea 4', 'Fermata 101']);
assert.ok(frame.controls.has('Apri la fonte · Deviazione'));
await press('Leggi tutto · Deviazione');
assert.equal(sheet.boardSection, 'alerts');
await press('Riduci testo · Deviazione');
assert.equal(sheet.boardSection, 'alerts');
await act(async () => { assert.equal(androidBack(), true); });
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
