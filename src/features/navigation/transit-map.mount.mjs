/** React host checks. MapLibre hit testing and rendering still require a native run. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement, Fragment, useImperativeHandle } from 'react';
import { createEmptyRoot } from '../app/test-support/empty-root.mjs';
import { plannerTask, topTask } from '../app/task-model';
import { TaskStateProvider, useTaskModel } from '../app/useTaskModel';

const noop = () => null;
const View = ({ children }) => children ?? null;
const sources = {};
const buttons = {};
const requests = [];
const probes = [];
let labelLookup = () => [];
function MapHost({ ref, children }) {
  useImperativeHandle(ref, () => ({
    async queryRenderedFeatures(point, options) {
      probes.push([point, options.layers]);
      return labelLookup();
    },
  }), []);
  return children;
}
globalThis.requestAnimationFrame = callback => callback(0);
globalThis.fetch = (url, options) => new Promise(resolve => requests.push({ signal: options.signal, resolve }));
Date.now = () => Date.parse('2026-12-15T07:00:00Z');
const navigation = { visible: false, snapshot: { status: 'idle' }, transitPlan: null };
const focus = [];
const camera = {
  center: { latitude: 45.07, longitude: 7.68 }, guidanceOverview: 0, guidanceRecenter: 0,
  focus() { focus.push(topTask(tasks.getState()).kind); },
  bookmark() { return { center: this.center, zoom: 14 }; }, restoreView: noop,
};
const location = { cancel: noop };
const origin = { id: 'gtt:2603', code: '2603', name: 'STAZIONE LINGOTTO', coordinate: { latitude: 45.0262, longitude: 7.6568 }, lines: ['14'] };
const exit = { id: 'gtt:488', code: '488', name: 'GARRONE', coordinate: { latitude: 45.0131, longitude: 7.6498 }, lines: [] };
const destination = { id: 'destination', name: 'Garrone', coordinate: exit.coordinate };
const endpoint = stop => ({ ...stop, id: 'mato:' + stop.id });
let route = {
  mode: 'transit', fetchedAt: Date.now(), legs: [{
    id: 'trip', mode: 'bus', transitLeg: true, line: '14', timingStatus: 'scheduled', durationSeconds: 600,
    fromStop: endpoint(origin), toStop: endpoint(exit), geometry: [origin.coordinate, exit.coordinate],
  }],
};
let tasks, transit, sheet;
mock.module('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
  AccessibilityInfo: { addEventListener: () => ({ remove() {} }), isReduceMotionEnabled: async () => false },
  View, Image: noop, ActivityIndicator: noop, Keyboard: { dismiss: noop }, Alert: {}, StyleSheet: { create: styles => styles },
  useWindowDimensions: () => ({ width: 360, fontScale: 1 }),
}));
mock.module('expo-constants', () => ({ default: { expoConfig: { version: '0.0.0' } } }));
mock.module('@maplibre/maplibre-react-native', () => ({
  Map: MapHost, Camera: noop, Images: noop, Layer: noop,
  GeoJSONSource: props => { sources[props.id] = props; return null; },
}));
mock.module('../map/guidance-puck', () => ({ GUIDANCE_IMAGES: {}, puckImage: noop, puckLayout: noop }));
mock.module('../map/map-icons', () => ({ MAP_ICONS: {} }));
mock.module('../../theme', () => ({ useTheme: () => ({ map: {}, colors: {} }), useThemeColors: () => ({}) }));
mock.module('../../ui', () => ({
  Icon: noop, IconButton: noop, Notice: noop, Num: noop, Text: noop, TransitLineBadge: noop,
  Button: props => { buttons[props.children] = props; return null; },
}));
mock.module('../../ui/IconButton', () => ({ IconButton: noop }));
mock.module('../../ui/Icon', () => ({ Icon: noop }));
mock.module('../../ui/Button', () => ({ Button: noop }));
mock.module('../../ui/Text', () => ({ Text: noop }));
mock.module('../../ui/PressableSurface', () => ({ PressableSurface: noop }));
mock.module('../map/useMapModel', () => ({ useMapContext: () => ({ camera, location }) }));
mock.module('./useNavigation', () => ({ useNavigationContext: () => navigation }));
mock.module('../places/usePlaces', () => ({ usePlacesContext: () => ({ saved: [] }) }));
mock.module('../search/useSearch', () => ({ useSearchContext: () => ({ result: { places: [] } }) }));
mock.module('../planner/usePlanner', () => ({
  usePlannerContext: () => {
    const task = plannerTask(tasks.state);
    return { task, mode: tasks.state.travel.mode, routes: { route: task ? route : null } };
  },
}));
const { default: MapCanvas } = await import('../map/MapCanvas.native');
mock.module('../map/MapCanvas', () => ({ default: MapCanvas }));
const { useTransit, TransitProvider } = await import('../transit/useTransit');
const { SheetProvider, useSheetState } = await import('../app/sheet');
const { AppMap } = await import('../app/AppMap');
const { JourneyTimeline } = await import('../planner/TransitJourney');
const root = createEmptyRoot();
function Harness() {
  tasks = useTaskModel();
  sheet = useSheetState(tasks, camera);
  transit = useTransit({ tasks, camera, location, appActive: true, navigation });
  return createElement(TaskStateProvider, { value: tasks.state },
    createElement(TransitProvider, { value: transit }, createElement(Fragment, null,
      createElement(SheetProvider, { value: sheet },
        createElement(AppMap, { height: 640, guidanceViewport: { width: 360, height: 640, left: 0, top: 0, right: 360, bottom: 640 } })),
      createElement(JourneyTimeline, { plan: route, now: Date.now(), onOpenStop: transit.openJourneyStop }))));
}
const dispatch = (...actions) => act(async () => { for (const action of actions) tasks.dispatch(action); });
const render = () => act(async () => root.render(createElement(Harness)));
const pins = () => sources.places.data.features;
const badge = () => pins().find(item => item.properties.kind === 'boarding');
const tap = (features, handler = sources.places.onPress) => act(async () => {
  handler({ stopPropagation: noop, nativeEvent: { features, point: [121, 224], lngLat: features[0].geometry.coordinates } });
});
const begin = { type: 'beginRoute', destination, mode: 'transit', viewport: origin.coordinate, locating: false };
const choose = { type: 'setOrigin', coordinate: origin.coordinate };
const back = { type: 'back' };
try {
  await render();
  await dispatch(begin, choose);
  const session = plannerTask(tasks.state).session;
  const boarding = badge();
  assert.equal(boarding.properties.label, '14');
  assert.equal(requests.length, 0, 'displaying a journey never opens its boards');
  await tap([pins()[0], boarding]);
  assert.equal(transit.stop.id, origin.id, 'a coincident origin cannot intercept the boarding tap');
  assert.equal(transit.boardLine, '14', 'the planned line is selected while the board loads');
  assert.equal(requests.length, 1, 'opening the board asks MATO once');
  assert.deepEqual(focus, ['journeyStop']);
  assert.equal(badge(), undefined);
  await act(async () => transit.selectBoardLine());
  assert.equal(transit.boardLine, undefined);
  await dispatch(back);
  assert.equal(plannerTask(tasks.state).session, session);
  assert.equal(badge().properties.label, '14');
  assert.ok(requests.length && requests.every(request => request.signal.aborted));
  assert.equal(buttons['Partenze linea 14'].accessibilityLabel, 'Partenze della fermata 2603, STAZIONE LINGOTTO, linea 14');
  await act(async () => buttons['Partenze linea 14'].onPress());
  assert.equal(transit.boardLine, '14', 'the timeline opens the same filtered board');
  await dispatch(back);
  await act(async () => buttons['Partenze · 488'].onPress());
  assert.equal(transit.stop.id, exit.id);
  assert.equal(transit.boardLine, undefined, 'an exit has no boarding filter');
  await dispatch(back);
  for (const action of [{ type: 'editEndpoint', endpoint: 'origin' }, { type: 'pickEndpoint', endpoint: 'destination' }, { type: 'toggleSettings' }]) {
    const previousHandler = sources.places.onPress;
    const moves = focus.length;
    await dispatch(action);
    assert.equal(badge(), undefined);
    await tap([boarding]);
    await tap([boarding], previousHandler);
    assert.equal(transit.stop, null, 'a late marker event cannot open a hidden board');
    assert.equal(focus.length, moves, 'a discarded tap cannot move the camera');
    await dispatch(back);
  }
  await act(async () => {
    tasks.dispatch({ type: 'editEndpoint', endpoint: 'destination' });
    buttons['Partenze linea 14'].onPress();
  });
  assert.equal(transit.stop, null, 'the task transition precedes React rendering the editor');
  await dispatch(back);
  const delayed = sources.places.onPress;
  const original = route;
  route = { ...route, legs: [{ ...route.legs[0], line: '18' }] };
  await render();
  assert.equal(badge().properties.label, '18');
  await tap([boarding], delayed);
  assert.equal(transit.stop, null, 'an earlier alternative must not reopen an obsolete line at the same stop');
  const station = { id: 'mato:2:830000452', name: 'TORINO LINGOTTO', coordinate: exit.coordinate };
  const train = { ...route.legs[0], id: 'train', fromStop: station, tripId: 'mato:2:72', mode: 'rail', line: 'SFM', geometry: [exit.coordinate, origin.coordinate] };
  route = { ...route, legs: [...route.legs, train] };
  await render();
  const rail = pins().find(item => item.properties.label === 'SFM');
  const bus = badge();
  assert.deepEqual(probes, [], 'ordinary taps need no second map query');
  labelLookup = () => [bus];
  await tap([rail, bus]);
  assert.deepEqual(probes, [[[121, 224], ['boarding-line']]]);
  assert.equal(transit.boardLine, '18', 'a rotated line number can be closer to the rail dot');
  await dispatch(back);
  let release;
  labelLookup = () => new Promise(resolve => { release = resolve; });
  await tap([rail, bus]);
  await dispatch({ type: 'toggleSettings' });
  await act(async () => release([bus]));
  assert.equal(transit.stop, null, 'a label lookup cannot open a board over a different page');
  await dispatch(back);
  await tap([rail]);
  assert.equal(transit.stop.id, '2:830000452', 'a rail boarding opens its own MATO stop');
  assert.equal(transit.boardLine, 'SFM');
  await dispatch(back);
  assert.equal(plannerTask(tasks.state).session, session);
  route = original;
  await render();
  navigation.visible = true;
  await render();
  assert.equal(badge(), undefined);
  await tap([boarding], delayed);
  assert.equal(transit.stop, null);
  navigation.visible = false;
  await render();
  await act(async () => transit.openStop(origin, '18'));
  await dispatch(begin, choose);
  await tap([badge()]);
  assert.equal(transit.boardLine, '14');
  await dispatch(back, back);
  assert.equal(transit.boardLine, '18', 'the board below a planner retains its own filter');
} finally {
  await act(async () => root.unmount());
}
