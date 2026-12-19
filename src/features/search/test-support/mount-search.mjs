/** React interaction and request ownership. No keyboard, touch, or device behavior is inferred. */
import assert from 'node:assert/strict';
import { mock, spyOn } from 'bun:test';
import { act, createElement } from 'react';
import { prepareIndex } from '../../../services/place-index';
import * as localIndex from '../../../services/place-index';
import { searchPreferences } from '../../../services/search-preferences';
import { searchHistory } from '../../../services/search-history';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { useTaskModel } from '../../app/useTaskModel';

const noOp = () => {};
const frames = [];
globalThis.requestAnimationFrame = callback => frames.push(callback);
const requests = [];
let onRequest;
globalThis.fetch = (input, options) => new Promise(resolve => {
  requests.push({ signal: options.signal, params: new URL(String(input)).searchParams, resolve });
  onRequest?.();
});
const storage = { getItem: async () => null, setItem: async () => {} };
const keyboardListeners = new Map();
const platform = { OS: 'android' };
mock.module('react-native', () => ({
  Keyboard: {
    dismiss: noOp, isVisible: () => false,
    addListener(event, callback) {
      keyboardListeners.set(event, callback);
      return { remove: () => keyboardListeners.delete(event) };
    },
  },
  Platform: platform,
  AppState: { currentState: 'active', addEventListener: noOp },
}));
// MATO answers from recorded stops plus a few synthetic ones; no request reaches fetch.
const mato = await import('../../../services/mato-transit');
const { OFFLINE_MESSAGE, ServiceError } = await import('../../../services/network');
const { fixtureStops, line4 } = await import('../../../services/transit-search.test-support');
const extra = [
  { id: 'gtt:740', code: '740', name: 'CARDUCCI', coordinate: { latitude: 45.0412, longitude: 7.6722 }, lines: ['18'], mode: 'bus' },
  { id: 'gtt:778', code: '778', name: 'MADAMA CRISTINA', coordinate: { latitude: 45.0601, longitude: 7.6851 }, lines: ['18'], mode: 'bus' },
  { id: 'gtt:3333', code: '3333', name: 'SANTA RITA', coordinate: { latitude: 45.0459, longitude: 7.6461 }, lines: ['17'], mode: 'bus' },
  { id: 'gtt:8225', code: '8225', name: 'METRO MARCONI', coordinate: { latitude: 45.05713, longitude: 7.67693 }, lines: ['M1'], mode: 'metro' },
];
// The list on the device, standing in for the bundled one: stop names and codes are read from it.
const listed = [...fixtureStops, ...extra];
const areaCalls = [];
const { distanceMeters } = await import('../../../services/geo');
mock.module('../../../services/stop-list', () => ({
  stopsAround: (center, radius) => { areaCalls.push(center); return listed.filter(stop => distanceMeters(center, stop.coordinate) <= radius); },
  stopByCode: code => listed.find(stop => stop.id === `gtt:${code}`) ?? null,
  stopListDay: () => '19/12/2026',
}));
const offlineLines = new Set();
let lineCalls = 0;
mock.module('../../../services/mato-transit', () => ({
  ...mato,
  fetchLineStops: async name => {
    lineCalls++;
    if (offlineLines.delete(name)) throw new ServiceError(OFFLINE_MESSAGE);
    return name === '4' ? line4 : null;
  },
}));
const { lookupDelays } = await import('../../transit/useAreaStops');
lookupDelays.typingMs = 0;
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
const { useSearch } = await import('../useSearch');
const { usePlaceLookup } = await import('../usePlaceLookup');
const { usePlanner } = await import('../../planner/usePlanner');
const { useKeyboardFrame } = await import('../../app/useKeyboardFrame');
const center = { latitude: 45.0703, longitude: 7.6869 };
const other = { latitude: 45.46, longitude: 9.19 };
let viewport = center;
const camera = {
  searchCenter: center, areaChanged: false, touch: noOp,
  searchHere(at = viewport) { camera.searchCenter = at; camera.areaChanged = false; },
};
const saved = [{ id: 'pin', name: 'Punto salvato', source: 'fixture', coordinate: center, attributions: [] }];
let pinNames;
const location = { coordinate: null, usableForDistances: false, cancel: noOp };
const root = createEmptyRoot();
let search, lookup, tasks, keyboard;
let editing = '';
let active = true;
let collapses = 0;
function SearchHarness() {
  tasks = useTaskModel();
  keyboard = useKeyboardFrame(720, { top: 68, bottom: 48 });
  search = useSearch({
    tasks, camera, saved, pinNames, location, sheet: { collapse: () => { collapses++; } },
    appActive: active, navigationVisible: false,
  });
  lookup = usePlaceLookup(editing, camera.searchCenter, !!editing, saved, location, false, pinNames);
  return null;
}
const render = () => root.render(createElement(SearchHarness));
await act(async () => { render(); });
assert.equal(requests.length, 0);
await act(async () => { search.focus(); });
await act(async () => { search.changeQuery('Via Po 1'); search.submit(); });
assert.equal(requests.length, 0, 'unresolved privacy settings never disclose a query');
assert.equal(search.frame.settled, false);
await act(async () => { await Promise.all([prepareIndex(), searchPreferences.initialize(storage)]); });
assert.equal(requests.length, 1, 'submit while preparing skips the typing delay once ready');
assert.equal(requests[0].params.get('q'), 'Via Po 1');
assert.ok(search.result.places.length, 'local businesses remain available while Photon is pending');
assert.equal(search.frame.settled, true, 'an exact nearby local civic can be framed without waiting for Photon');
assert.equal(search.searching, true, 'supplementary online results are still pending');
assert.deepEqual(search.transit.named, [], 'an address does not invite incidental stop names');
await act(async () => { search.submit(); });
assert.equal(requests.length, 1);
await act(async () => {
  requests[0].resolve(Response.json({ features: [{
    geometry: { type: 'Point', coordinates: [7.685, 45.07] },
    properties: { type: 'house', osm_id: 1, osm_type: 'N', street: 'Via Po', housenumber: '1', city: 'Torino' },
  }] }));
});
const address = search.result.places[0];
assert.equal(address.kind, 'address');
assert.equal(search.frame.settled, true);
await act(async () => { tasks.dispatch({ type: 'openPlace', place: address }); });
assert.equal(search.frame, null, 'opening details consumes any framing intent');
await act(async () => { tasks.dispatch({ type: 'back' }); });
assert.equal(search.query, 'Via Po 1');
assert.equal(search.result.places[0], address, 'Back immediately reuses settled rows');
assert.equal(search.searching, false);
assert.equal(requests.length, 1);

await act(async () => { search.changeQuery('45.0703, 7.6869'); search.submit(); });
assert.deepEqual(search.result.places.map(place => place.id), ['point:45.070300,7.686900']);
assert.equal(search.searching, false);
assert.equal(search.frame.settled, true);
assert.deepEqual(search.transit.named, []);
assert.equal(requests.length, 1, 'submitted coordinates are resolved on the device');

let focuses = 0;
search.inputRef.current = { isFocused: () => false, focus() { focuses++; } };
await act(async () => { search.clearQuery(); });
assert.equal(tasks.state.root.kind, 'search');
assert.equal(search.hasSearch, false);
await act(async () => { search.chooseCategory('ristoranti'); });
for (const frame of frames.splice(0)) frame();
assert.equal(focuses, 0, 'a superseded clear cannot reopen the keyboard over a category');
assert.ok(search.result.places.length);
const priorCollapses = collapses;
viewport = other;
camera.areaChanged = true;
await act(async () => { render(); });
assert.equal(camera.searchCenter, center, 'a pan alone does not move the search');
await act(async () => { search.changeQuery('bar'); });
assert.equal(camera.searchCenter, other);
assert.equal(search.category, '');
assert.equal(search.result.coverage.extent, 'outside');
assert.deepEqual(search.transit.named, []);
assert.equal(collapses, priorCollapses);
assert.equal(requests.length, 1);

location.coordinate = center;
await act(async () => { search.changeQuery('farmacie vicino a me'); search.submit(); });
assert.deepEqual(search.center, other, 'an unusable fix never overrides the map');
assert.equal(search.result.coverage.extent, 'outside');
assert.match(search.result.warnings.join(' '), /centro della mappa/);
location.usableForDistances = true;
await act(async () => { editing = 'farmacie vicino a me'; render(); });
assert.deepEqual(search.center, center, 'an explicit nearby request uses a suitable device fix');
assert.equal(search.result.places[0].id, 'osm:N:4736054574');
assert.equal(search.result.places[0].amenity.dispensing, 'yes');
assert.ok(search.result.places[0].distanceMeters < 100);
assert.deepEqual(lookup.center, center);
assert.equal(lookup.places[0].id, search.result.places[0].id);
assert.deepEqual(search.result.warnings, []);
assert.equal(camera.searchCenter, other, 'a nearby search does not change subsequent provider bias');
await act(async () => { search.searchArea(); camera.searchHere(); });
assert.equal(search.query, 'farmacie', 'the map action removes the conflicting scope from the field');
assert.deepEqual(search.center, other);
assert.equal(search.result.coverage.extent, 'outside');
await act(async () => { search.changeQuery('farmacie Lingotto'); editing = 'farmacie Lingotto'; render(); });
assert.deepEqual(search.center, { latitude: 45.02615, longitude: 7.64989 });
assert.deepEqual(lookup.center, search.center);
assert.ok(search.result.places[0].distanceMeters < 2000, 'distance and area filter agree');
assert.equal(search.result.coverage.radiusMeters, 2000);
await act(async () => { search.searchArea(); camera.searchHere(); });
assert.equal(search.query, 'farmacie');
assert.deepEqual(search.center, other);
// The station comes from the bundled list. Neither the device nor the
// view supplies this centre, and the hours warning survives a map search.
await act(async () => { editing = 'farmacia di turno vicino alla stazione di Porta Susa'; search.changeQuery(editing); render(); });
assert.equal(search.result.coverage.radiusMeters, 1000);
assert.deepEqual(lookup.center, search.center);
assert.notDeepEqual(search.center, center);
assert.notDeepEqual(search.center, other);
assert.equal(lookup.places[0].id, search.result.places[0].id);
assert.ok(lookup.places[0].distanceMeters <= 1000);
assert.match(lookup.warning, /Turni e orari non verificati/);
assert.match(search.result.warnings.join(' '), /Turni e orari non verificati/);
await act(async () => { search.submit(); lookup.submit(); });
assert.equal(requests.length, 1, 'a named station category stays on the device');
await act(async () => { search.searchArea(); camera.searchHere(); });
assert.equal(search.query, 'farmacia di turno');
assert.deepEqual(search.center, other);
assert.match(search.result.warnings.join(' '), /Turni e orari non verificati/);
await act(async () => { search.changeQuery('fermate vicino a me'); editing = ''; render(); });
await settle();
assert.equal(search.transit.named[0].code, '409');
await act(async () => { search.changeQuery('stazioni vicino a me'); search.submit(); });
assert.equal(search.result.places[0].name, 'Torino Porta Nuova');
assert.equal(requests.length, 1, 'nearby lookups never send their device centre to a geocoder');

await act(async () => { search.changeQuery('Punto sal'); search.submit(); });
if (requests.length < 2) await new Promise(resolve => { onRequest = resolve; });
assert.equal(search.result.places[0].id, 'pin');
assert.equal(requests[1].params.get('q'), 'Punto sal', 'only what was typed, never the saved name');
assert.notEqual(requests[1].params.get('lat'), String(saved[0].coordinate.latitude));
assert.equal(requests[1].params.get('lat'), String(viewport.latitude));
await act(async () => { requests[1].resolve(new Response('', { status: 503 })); });
assert.match(search.error, /non disponibile/);
assert.equal(search.result.places[0].id, 'pin', 'an online error never discards a saved match');
await act(async () => { search.retry(); });
if (requests.length < 3) await new Promise(resolve => { onRequest = resolve; });
await act(async () => {
  const write = searchPreferences.setPolicy('local-only');
  assert.equal(requests[2].signal.aborted, true, 'opt-out cancels before React commits');
  await write;
  requests[2].resolve(Response.json({ features: [] }));
});
assert.equal(search.result.places[0].id, 'pin');
assert.equal(search.error, '');
assert.equal(search.searching, false);

await act(async () => { active = false; render(); });
await act(async () => { active = true; editing = 'Punto'; render(); });
assert.deepEqual(lookup.places, [], 'an old saved snapshot is not briefly actionable before local ranking');
await act(async () => { lookup.submit(); });
assert.equal(lookup.places[0].id, 'pin');
await act(async () => { editing = 'Via Ni'; render(); });
assert.deepEqual(lookup.places, [], 'edits immediately remove the previously selectable result');
await act(async () => { editing = 'Via Nizza 224 Torino'; render(); });
await act(async () => { lookup.submit(); });
assert.equal(lookup.places[0]?.name, 'Via Nizza 224', 'a quick submit flushes only the last edit');
await act(async () => { editing = 'fermata 472'; render(); });
await settle();
assert.equal(lookup.places[0].category, 'Fermata');
assert.equal(lookup.places[0].name, '472 · CASTELLO');
assert.match(lookup.places[0].address, /^Linee 13, 13\+/);
assert.equal(lookup.places[0].source, 'MATO / 5T');
const opposite = lookup.places[0];
await act(async () => { editing = '471'; render(); });
await settle();
assert.equal(lookup.places[0].name, '471 · CASTELLO');
assert.notEqual(lookup.places[0].id, opposite.id);
await act(async () => { editing = 'ristoranti a Roma'; render(); });
assert.deepEqual(lookup.places, []);
assert.match(lookup.warning, /Zona fuori copertura/);
assert.equal(lookup.onlineLookup, false);
await act(async () => { editing = 'farmacie a Milano aperte ora'; render(); });
assert.match(lookup.warning, /Zona fuori copertura/);
assert.match(lookup.warning, /Turni e orari non verificati/);
assert.doesNotMatch(lookup.warning, /Chiama/, 'no pharmacy was found');
await act(async () => { editing = 'farmacie aperte ora'; render(); });
assert.match(lookup.warning, /Turni e orari non verificati/);
assert.equal(lookup.error, '');
await act(async () => { editing = 'geo:0,0?q'; render(); });
assert.match(lookup.warning, /latitudine/);
assert.deepEqual(lookup.places, []);
await act(async () => { editing = '45,0703; 7,6869'; render(); });
assert.equal(lookup.places[0].id, 'point:45.070300,7.686900');
assert.equal(lookup.warning, '');
assert.equal(requests.length, 3, 'local-only endpoint edits do not make additional requests');
await act(async () => { keyboard.begin(); });
assert.equal(keyboard.opening, true, 'present the editor during Android keyboard startup');
assert.equal(keyboard.height, 604);
await act(async () => { keyboardListeners.get('keyboardDidShow')({ endCoordinates: { height: 262, screenY: 410 } }); });
assert.equal(keyboard.visible, true);
assert.equal(keyboard.height, 342);
assert.equal(keyboard.opening, false);
await act(async () => { keyboardListeners.get('keyboardDidHide')(); });
assert.equal(keyboard.visible || keyboard.opening, false, 'Android Back can hide the keyboard without blurring the field');
await act(async () => { keyboard.begin(); });
await act(async () => { keyboard.end(); });
assert.equal(keyboard.opening, false, 'rapid cancellation before an IME appears');
platform.OS = 'web';
await act(async () => { keyboard.begin(); });
assert.equal(keyboard.opening, false, 'desktop focus leaves the draggable sheet available');
platform.OS = 'android';
await act(async () => { root.unmount(); });
assert.equal(keyboardListeners.size, 0);

// A process recreation is not permission to re-send an old query.
camera.searchCenter = center;
const recovered = createEmptyRoot();
let planner;
function RecoveredHarness() {
  const model = useTaskModel({
    root: { kind: 'search', category: '', inputOpen: false }, travel: { mode: 'walk', transitTime: { kind: 'now' } },
    details: [], settings: false, sessions: 0,
  });
  search = useSearch({ tasks: model, camera, saved, location, sheet: { collapse: noOp },
    initialQuery: 'Via Nizza 224', appActive: true, navigationVisible: false });
  planner = usePlanner({ tasks: model, camera, location, sheet: { collapse: noOp },
    navigation: { visible: false, snapshot: { status: 'idle' }, dismissError: noOp },
    initial: { editor: 'Via Po 19' }, appActive: true, suspendBoard: noOp });
  lookup = usePlaceLookup(planner.editor.text, center, true, saved, location, planner.editor.resumed);
  return null;
}
await act(async () => { await searchPreferences.setPolicy('local-and-online'); });
const readiness = spyOn(localIndex, 'indexReady').mockReturnValue(false);
const failure = spyOn(localIndex, 'prepareIndex').mockRejectedValue(new Error('Index not ready'));
await act(async () => { recovered.render(createElement(RecoveredHarness)); });
await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
assert.match(search.error, /Dati locali/);
assert.match(lookup.error, /Dati locali/);
readiness.mockRestore();
failure.mockRestore();
await act(async () => { search.retry(); lookup.retry(); });
assert.equal(search.result.places[0].name, 'Via Nizza 224');
assert.equal(lookup.places[0].name, 'Via Po 19');
assert.equal(search.onlinePaused, true);
assert.equal(lookup.onlinePaused, true);
assert.equal(search.searching, false);
assert.equal(search.frame, null);
await act(async () => { planner.editText('Via Po 18'); });
await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
assert.equal(lookup.places[0].name, 'Via Po 18');
assert.equal(lookup.onlinePaused, true, 'editing an unfinished endpoint must not send the restored text');
await act(async () => { await new Promise(resolve => setTimeout(resolve, 550)); });
assert.equal(requests.length, 3, 'neither field replays a query on restore');
await act(async () => { search.submit(); });
if (requests.length < 4) await new Promise(resolve => { onRequest = resolve; });
assert.equal(requests[3].params.get('q'), 'Via Nizza 224');
assert.equal(search.onlinePaused, false);
await act(async () => { planner.submitEditor(); });
if (requests.length < 5) await act(async () => { await new Promise(resolve => { onRequest = resolve; }); });
assert.equal(requests[4].params.get('q'), 'Via Po 18');
assert.equal(lookup.onlinePaused, false);
await act(async () => { recovered.unmount(); });
assert.equal(requests[3].signal.aborted, true);
assert.equal(requests[4].signal.aborted, true);
const submitted = requests.length;

// A cold hospital query can match an unrelated district until the name
// index is ready. Both pickers should measure from the chosen map area.
const hospital = createEmptyRoot();
const cold = spyOn(localIndex, 'indexReady').mockReturnValue(false);
let ready;
const waiting = new Promise(resolve => { ready = resolve; });
const preparing = spyOn(localIndex, 'prepareIndex').mockReturnValue(waiting);
active = true;
editing = 'Ospedale Sant’Anna';
camera.searchCenter = viewport = center;
await act(async () => { hospital.render(createElement(SearchHarness)); });
await act(async () => { search.focus(); search.changeQuery('Ospedale Regina Margherita'); });
assert.deepEqual(lookup.places, []);
assert.deepEqual(search.result.places, []);
cold.mockRestore();
preparing.mockRestore();
await act(async () => { ready(); });
assert.equal(search.result.places[0].name, 'Ospedale Infantile Regina Margherita');
assert.deepEqual(search.center, center);
assert.equal(lookup.places[0].name, "Ospedale Ginecologico-Ostetrico Sant'Anna");
assert.deepEqual(lookup.center, center);
await act(async () => { search.submit(); lookup.submit(); });
assert.equal(requests.length, submitted, 'ambiguity resolution stays local');
await act(async () => { hospital.unmount(); });

// From a street, only the civic needs typing. Do not query another area or
// disclose a map label while the user is still entering the house number.
const streetRoot = createEmptyRoot();
const street = { kind: 'street', id: 'public-street', name: 'Via Venti Settembre', coordinate: center, source: 'Test', attributions: [] };
editing = '';
viewport = camera.searchCenter = other;
await act(async () => { streetRoot.render(createElement(SearchHarness)); });
await act(async () => { tasks.dispatch({ type: 'openPlace', place: street }); });
let civicFocuses = 0;
search.inputRef.current = { focus() { civicFocuses++; } };
await act(async () => { search.findHouseNumber(street); });
assert.equal(civicFocuses, 0);
search.inputLaidOut();
frames.pop()();
assert.equal(civicFocuses, 1);
assert.equal(search.query, 'Via Venti Settembre ');
assert.equal(search.frame, null);
assert.deepEqual(camera.searchCenter, center);
await act(async () => { search.changeQuery(search.query + '64'); });
assert.equal(search.typing, true, 'the list can hold its previous rows until the edit settles');
await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
assert.equal(search.typing, false);
assert.equal(search.result.places[0].name, 'Via Venti Settembre 64');
assert.equal(search.onlinePaused, true);
assert.equal(requests.length, submitted);
await act(async () => { search.findHouseNumber(street); search.inputLaidOut(); tasks.dispatch({ type: 'back' }); });
frames.pop()();
assert.equal(civicFocuses, 1, 'a deferred focus never resurrects a closed query');
await act(async () => { streetRoot.unmount(); });

// A park can be a destination, its surrounding neighbourhood or part of
// the name of a nearby shopping centre. Both pickers should agree.
const parks = createEmptyRoot();
viewport = camera.searchCenter = center;
editing = 'Parco Dora';
await act(async () => { parks.render(createElement(SearchHarness)); });
await act(async () => { search.focus(); search.changeQuery(editing); });
await act(async () => { search.submit(); lookup.submit(); });
const sections = search.result.places.slice(0, 4);
assert.ok(sections.length === 4 && sections.every(place => place.category === 'park'));
assert.deepEqual(lookup.places.slice(0, 4), sections);
assert.deepEqual(search.center, center);
assert.equal(search.frame.settled, true);
await act(async () => { tasks.dispatch({ type: 'openPlace', place: sections[1] }); });
await act(async () => { tasks.dispatch({ type: 'back' }); });
assert.equal(search.query, 'Parco Dora');
assert.equal(search.result.places[1].id, sections[1].id);
await act(async () => {
  editing = 'centri commerciali a Grugliasco';
  search.changeQuery('centro commerciale Parco Dora');
  parks.render(createElement(SearchHarness));
});
await act(async () => { search.submit(); lookup.submit(); });
assert.equal(search.result.places[0].name, 'Parco commerciale Dora');
assert.ok(lookup.places.some(place => place.name === 'Shopville Le Gru'));
assert.equal(requests.length, submitted, 'the park name and scoped categories remain local');
await act(async () => {
  editing = 'Santa Rita Torino';
  search.changeQuery('Parella Torino');
  parks.render(createElement(SearchHarness));
});
await act(async () => { search.submit(); lookup.submit(); });
await settle();
assert.deepEqual(search.result.places.map(place => place.name), ['Parella']);
assert.deepEqual(search.transit.named, [], 'a distant town sharing the district name is not a nearby boarding point');
assert.equal(lookup.places[0].name, 'Santa Rita');
assert.ok(lookup.places.some(place => place.category === 'Fermata' && place.name.includes('SANTA RITA')));
assert.equal(requests.length, submitted, 'neither field uploads a known district with its municipality');
await act(async () => {
  editing = 'centro di Torino';
  search.changeQuery('centro storico Moncalieri');
  parks.render(createElement(SearchHarness));
});
await act(async () => { search.submit(); lookup.submit(); });
assert.equal(search.result.places[0].name, 'Moncalieri');
assert.match(search.result.warnings[0], /centro esatto/);
assert.deepEqual(search.transit.named, []);
assert.equal(lookup.places[0].name, 'Centro');
assert.equal(lookup.places[0].address, 'Torino');
assert.ok(!lookup.places.some(place => place.category === 'Fermata'));
assert.equal(requests.length, submitted);
await act(async () => { parks.unmount(); });

// A code can also be the literal name of a shop. The planner, list and
// framing logic must agree on whether a nearby boarding point exists.
const shops = createEmptyRoot();
viewport = camera.searchCenter = center;
await act(async () => { editing = 'U2'; shops.render(createElement(SearchHarness)); });
await act(async () => { search.focus(); search.changeQuery('Linea Bagno'); });
assert.equal(search.result.places[0].name, 'Linea Bagno');
assert.deepEqual(search.transit.named, [], 'an incidental stop in another town cannot take the map');
assert.match(lookup.places[0].name, /^U2/);
await act(async () => { editing = 'Stop Pizza'; search.changeQuery(editing); shops.render(createElement(SearchHarness)); });
assert.equal(search.result.places[0].name, 'Stop Pizza');
assert.equal(lookup.places[0].name, 'Stop Pizza');
assert.deepEqual(search.transit.named, [], 'a distant stop containing PIZZA in its description is incidental');
await act(async () => { editing = 'Fermata Carducci'; search.changeQuery(editing); shops.render(createElement(SearchHarness)); });
await settle();
assert.equal(search.transit.named[0].code, '740', 'an actual matching boarding point still leads');
assert.equal(lookup.places[0].category, 'Fermata');
assert.ok(lookup.places.some(place => place.name === 'Fermata Carducci'));
// A metro station named beside a possible business is found across town, 1.7 km away, without MATO.
await act(async () => { search.changeQuery('Marconi metro'); });
// A name that may also be a place waits for typing to pause.
await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
assert.deepEqual(search.transit.named.map(stop => stop.code), ['8225']);
await act(async () => { search.changeQuery('778'); });
await settle();
assert.equal(search.transit.code.code, '778');
assert.ok(search.result.places.some(place => place.name === '778'));
await act(async () => { search.submit(); lookup.submit(); });
assert.equal(requests.length, submitted);
await act(async () => { shops.unmount(); });

// Named proximity and a deliberate map search must agree across both
// surfaces. A fresh fix influences this query only.
const nearby = createEmptyRoot();
viewport = camera.searchCenter = other;
location.coordinate = center;
location.usableForDistances = true;
await act(async () => { editing = 'U2 vicino a me'; nearby.render(createElement(SearchHarness)); });
await act(async () => { search.focus(); search.changeQuery('Grom vicino a me'); });
await act(async () => { search.submit(); lookup.submit(); });
assert.deepEqual(search.center, center);
assert.deepEqual(lookup.center, center);
assert.match(search.result.places[0].name, /^Grom/i);
assert.match(lookup.places[0].name, /^U2/);
assert.deepEqual(search.transit.named, []);
assert.deepEqual(camera.searchCenter, other);
await act(async () => { search.searchArea(); camera.searchHere(); });
await act(async () => { search.submit(); });
assert.equal(search.query, 'Grom in zona');
assert.deepEqual(search.center, other);
assert.deepEqual(search.result.places, []);
assert.equal(search.result.coverage.extent, 'outside');
await act(async () => { search.changeQuery('472 vicino a me'); });
await settle();
assert.equal(search.transit.code?.code, '472');
// Stop names and codes come from the list on the device: MATO is asked nothing for them.
lineCalls = 0;
await act(async () => { search.changeQuery('fermate vicino a me'); });
await settle();
assert.ok(search.transit.named.length && search.transit.named.every(stop => Math.abs(stop.coordinate.latitude - center.latitude) < 0.02),
  'nearby stops are chosen by the device distance on the phone');
await act(async () => { search.changeQuery('245'); });
assert.equal(search.transit.code?.code, '245', 'a typed code is answered at once');
await settle();
assert.equal(lineCalls, 0, 'the digits of a listed stop are not also asked of MATO as a line');
assert.equal(search.result.warnings.join(' '), '');
// Only a line still needs MATO, and says so when it cannot be reached.
offlineLines.add('4');
await act(async () => { search.changeQuery('linea 4'); });
await settle();
assert.match(search.result.warnings.join(' '), /Serve una connessione per cercare le linee/);
await act(async () => { search.retry(); });
await settle();
assert.equal(search.transit.line?.name, '4', 'retrying the search also retries the line lookup');
assert.equal(lineCalls, 2);
camera.searchCenter = other;
await act(async () => { search.changeQuery('472 vicino a me'); });
await settle();
location.usableForDistances = false;
await act(async () => { editing = 'in zona'; nearby.render(createElement(SearchHarness)); });
assert.deepEqual(lookup.places, [], 'an incomplete query cannot pick an incidental Zona Industriale');
assert.equal(search.transit.code, null);
assert.match(search.result.warnings[0], /centro della mappa/);
assert.equal(requests.length, submitted);
await act(async () => { nearby.unmount(); });
viewport = camera.searchCenter = center;

// Neither search field can submit a personal label or a prefix to Photon.
const pins = createEmptyRoot();
const pin = { id: 'point:45.070300,7.686900', name: 'Punto sulla mappa', source: 'fixture', coordinate: center, attributions: [] };
pinNames = null;
await act(async () => { editing = 'Portico ovest'; pins.render(createElement(SearchHarness)); });
await act(async () => { search.focus(); search.changeQuery('Portic'); });
await act(async () => { search.submit(); lookup.submit(); });
assert.equal(requests.length, submitted, 'do not race the startup favourites read');
saved.push(pin);
pinNames = new Map([[pin.id, 'Pòrtico ovest']]);
await act(async () => { pins.render(createElement(SearchHarness)); });
assert.equal(search.result.places[0].id, pin.id);
assert.equal(lookup.places[0].id, pin.id);
assert.equal(search.result.places[0].name, 'Punto sulla mappa');
await act(async () => { search.changeQuery('Portico ovest'); editing = 'Oves'; pins.render(createElement(SearchHarness)); });
await act(async () => { search.submit(); lookup.submit(); });
assert.equal(lookup.places[0].id, pin.id);
assert.equal(search.result.places[0].id, pin.id);
await act(async () => { tasks.dispatch({ type: 'openPlace', place: pin }); });
pinNames = new Map();
saved.pop();
await act(async () => { pins.render(createElement(SearchHarness)); });
await act(async () => { tasks.dispatch({ type: 'back' }); search.submit(); lookup.submit(); });
assert.ok(!search.result.places.some(place => place.id === pin.id));
await act(async () => { await new Promise(resolve => setTimeout(resolve, 600)); });
assert.equal(requests.length, submitted, 'renaming or removing the pin must not release the text behind the sheet');
await act(async () => { search.changeQuery('Via Po 19'); });
await act(async () => { search.submit(); });
if (requests.length === submitted) await act(async () => { await new Promise(resolve => { onRequest = resolve; }); });
assert.equal(requests[submitted].params.get('q'), 'Via Po 19', 'a new public search is still usable');
// Android can deliver the submit key before React commits the last keystroke. The submit handler
// rendered with the previous text must still record the text the field holds.
const recordedQueries = [];
const recordSpy = spyOn(searchHistory, 'record').mockImplementation(async entry => { recordedQueries.push(entry); });
await act(async () => { search.changeQuery('piazza castel'); });
await act(async () => {
  const beforeCommit = search;
  beforeCommit.changeQuery('piazza castello');
  beforeCommit.submit();
});
assert.deepEqual(recordedQueries.filter(entry => entry.kind === 'query').map(entry => entry.text), ['piazza castello'],
  'a submit just after the last keystroke records the whole query');
await act(async () => { search.submit('piazza castello 1'); });
assert.equal(recordedQueries.at(-1).text, 'piazza castello 1', 'the text in the submit event wins over the rendered query');
recordSpy.mockRestore();
await act(async () => { pins.unmount(); });
