/** React host checks. Native dialogs, gesture hit areas and speech require Android. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement, useImperativeHandle } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';

const alerts = [];
const noop = () => null;
const unavailable = 'Mappa non disponibile · riprova con una connessione';
let map, button, background, handle, notice;
let nativeRequests = 0;
let reject = false;
const cameraMoves = [];
const lineLayers = new Map();
let changeMotion;
function CameraHost(props) {
  useImperativeHandle(props.ref, () => ({
    setStop: options => cameraMoves.push(['stop', options]),
    jumpTo: options => cameraMoves.push(['jump', options]),
    easeTo: options => cameraMoves.push(['ease', options]),
  }), []);
  return null;
}
function MapHost(props) {
  // Every MapCanvas render passes here before the overlay text.
  map = props;
  notice = null;
  useImperativeHandle(props.ref, () => ({
    async getCenter() { return [7.68, 45.07]; },
    async showAttribution() { nativeRequests++; if (reject) throw new Error('View unavailable'); },
  }), []);
  return props.children;
}
function View(props) {
  if (props.style?.testBackground) background = props;
  if (props.accessibilityRole === 'adjustable') handle = props;
  return props.children ?? null;
}
mock.module('expo', () => ({ requireNativeView: () => View }));
mock.module('react-native', () => ({
  AccessibilityInfo: {
    addEventListener(event, callback) {
      assert.equal(event, 'reduceMotionChanged');
      changeMotion = callback;
      return { remove() { changeMotion = undefined; } };
    },
    isReduceMotionEnabled: async () => false,
  },
  Platform: { OS: 'android' },
  Alert: { alert: (...args) => alerts.push(args) },
  View, ActivityIndicator: noop, Image: noop, FlatList: noop, ScrollView: noop,
  StyleSheet: { create: styles => styles, hairlineWidth: 0.5 },
}));
mock.module('@maplibre/maplibre-react-native', () => ({
  Map: MapHost, Camera: CameraHost, GeoJSONSource: props => props.children, Images: noop,
  Layer: props => { if (props.id.startsWith('journey-')) lineLayers.set(props.id, props.beforeId); return null; },
}));
mock.module('../guidance-puck', () => ({ GUIDANCE_IMAGES: {}, puckImage: noop, puckLayout: noop }));
mock.module('../map-icons', () => ({ MAP_ICONS: {}, mapIcon: noop }));
mock.module('../../../theme', () => ({ useTheme: () => ({ scheme: 'light', map: {}, colors: {}, mapStyleJson: 'normal' }) }));
mock.module('../../../theme/ThemeProvider', () => ({ useThemeColors: () => ({}) }));
mock.module('../../../ui/Text', () => ({ Text: props => {
  if (props.children === unavailable) notice = props;
  return null;
} }));
mock.module('../../../ui/Icon', () => ({ Icon: noop }));
mock.module('../../../ui/PressableSurface', () => ({ PressableSurface: props => {
  if (props.accessibilityLabel === 'Fonti della mappa') button = props;
  return null;
} }));
mock.module('@gorhom/bottom-sheet', () => ({
  default: props => [
    createElement(props.backgroundComponent, { key: 'background', pointerEvents: 'none', style: { testBackground: true } }),
    createElement(props.handleComponent, { key: 'handle' }),
  ],
  BottomSheetFlatList: noop, BottomSheetFooter: noop, BottomSheetScrollView: noop,
  SCROLLABLE_STATUS: {}, useBottomSheetInternal: noop,
}));
mock.module('react-native-reanimated', () => ({
  default: { View }, useAnimatedStyle: fn => fn(), useSharedValue: value => ({ value }), useAnimatedReaction: noop,
}));
mock.module('react-native-worklets', () => ({ scheduleOnRN: noop }));

const { default: MapCanvas } = await import('../MapCanvas.native');
const { AppSheet } = await import('../../../ui/Sheet');
const root = createEmptyRoot();
await act(async () => root.render(createElement(MapCanvas, { center: [7.68, 45.07] })));
assert.match(map.accessibilityLabel, /^Mappa MapLibre.*due dita/);
assert.equal(map.attribution, false, 'a single accessible credits control');
assert.equal(map.mapStyle, 'normal');
assert.deepEqual([...lineLayers], [
  ['journey-casing', 'boarding-circle'], ['journey-line', 'boarding-circle'], ['journey-walk', 'boarding-circle'],
], 'a style switch can re-add sources in any order. Keep the route behind the markers');
assert.equal(button.accessibilityLabel, 'Fonti della mappa');
assert.ok(button.surfaceStyle.width >= 48 && button.surfaceStyle.height >= 48);
const press = () => act(async () => { button.onPress(); });
await press();
assert.equal(nativeRequests, 0, 'a cold map has no initialized native attribution dialog yet');
assert.equal(alerts.length, 1);
const stored = { center: [7.71, 45.08], zoom: 15.8, cameraRevision: 1,
  cameraPadding: { top: 90, bottom: 430, left: 20, right: 0 } };
await act(async () => root.render(createElement(MapCanvas, stored)));
assert.equal(cameraMoves.length, 0, 'the camera is not attached until the first style loads');
await act(async () => { map.onDidFinishLoadingStyle(); });
assert.deepEqual(cameraMoves, [['jump', { center: stored.center, zoom: 15.8, padding: stored.cameraPadding }]]);
await act(async () => { map.onDidFinishLoadingMap(); });
assert.equal(cameraMoves.length, 1, 'completion never replays the launch move');
await press();
assert.equal(nativeRequests, 1);
assert.equal(alerts.length, 1, 'loaded map shows actual native source metadata');
await act(async () => { map.onWillStartLoadingMap(); });
await press();
assert.equal(notice, null);
await act(async () => { map.onDidFailLoadingMap(); });
assert.ok(notice, 'a failed map explains that a connection is needed');
assert.equal(map.mapStyle, 'normal', 'a failure keeps the online style and its cached tiles');
await press();
assert.equal(nativeRequests, 1, 'reloading and failed styles retain an offline fallback');
await act(async () => { map.onDidFinishLoadingMap(); });
assert.equal(notice, null, 'a completed load clears the failure');
reject = true;
await press();
assert.equal(nativeRequests, 2);
assert.equal(alerts.length, 4);
for (const [title, body, , options] of alerts) {
  assert.ok(options?.cancelable, 'Android Back dismisses attribution before map startup');
  assert.equal(title, 'Fonti della mappa');
  assert.match(body, /OpenFreeMap.*OpenMapTiles.*OpenStreetMap contributors.*ODbL/);
}
assert.equal(cameraMoves.length, 1, 'loading, failure and credits leave the camera alone');
cameraMoves.length = 0;
const remount = (key, cameraRevision) => act(async () => root.render(createElement(MapCanvas, { ...stored, key, cameraRevision })));
await remount('pan', 1);
await act(async () => { map.onRegionWillChange({ nativeEvent: { userInteraction: true } }); });
await act(async () => { map.onDidFinishLoadingStyle(); });
assert.deepEqual(cameraMoves, [], 'an early pan supersedes the pending launch view');
await remount('pan', 2);
assert.equal(cameraMoves[0][0], 'ease', 'a later explicit choice still works');
cameraMoves.length = 0;
await remount('choose', 1);
await act(async () => { map.onRegionWillChange({ nativeEvent: { userInteraction: true } }); });
await remount('choose', 2);
await act(async () => { map.onDidFinishLoadingStyle(); });
assert.equal(cameraMoves[0][0], 'jump', 'a later choice made before style readiness supersedes the pan');
const { createMapCompass } = await import('../map-compass');
const compass = createMapCompass();
const showMap = cameraRevision => act(async () => root.render(createElement(MapCanvas, { ...stored, key: 'bearing', cameraRevision, compass })));
await showMap(1);
await act(async () => { map.onDidFinishLoadingStyle(); });
assert.equal(map.compass, false, 'the SDK control would be directly underneath Settings');
cameraMoves.length = 0;
const pose = { center: [7.699, 45.09], zoom: 16, bearing: 295, pitch: 30, userInteraction: true };
await act(async () => { map.onRegionIsChanging({ nativeEvent: pose }); });
assert.equal(compass.read(), 65);
await act(async () => { map.onRegionDidChange({ nativeEvent: pose }); });
compass.reset();
assert.deepEqual(cameraMoves, [['stop', { bearing: 0, pitch: 0, duration: 280, easing: 'ease' }]], 'keep the actual map centre, zoom and padding');
changeMotion(true);
assert.equal(cameraMoves.length, 1, 'a settings change never moves the map');
compass.reset();
assert.equal(cameraMoves.at(-1)[1].duration, 0);
await showMap(2);
assert.equal(cameraMoves.at(-1)[1].duration, 0);
await act(async () => { map.onRegionDidChange({ nativeEvent: { ...pose, bearing: 0, pitch: 0 } }); });
assert.equal(compass.read(), null);
changeMotion(false);
await showMap(3);
assert.equal(cameraMoves.at(-1)[1].duration, 450);
const snaps = [];
await act(async () => root.render(createElement(AppSheet, {
  snap: 'half', heights: { peek: 150, half: 320, full: 600 }, windowHeight: 640, width: 360,
  listKey: 'results', scroll: { current: 0 }, onSnapChange: snap => snaps.push(snap),
})));
assert.equal(changeMotion, undefined);
assert.equal(background.accessible, false);
assert.equal(background.pointerEvents, 'none');
assert.equal(handle.accessibilityLabel, 'Altezza della scheda');
for (const name of ['increment', 'decrement']) handle.onAccessibilityAction({ nativeEvent: { actionName: name } });
assert.deepEqual(snaps, ['full', 'peek']);
await act(async () => root.unmount());
