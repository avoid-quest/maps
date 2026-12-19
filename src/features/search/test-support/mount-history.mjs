/** Render the actual history views with a small host that records tappable rows.
 * The Android checks cover touch, keyboard and visible bounds. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, cloneElement, createElement } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { searchHistory } from '../../../services/search-history';
import { placeCatalog } from '../../../services/place-catalog';
import { searchLocalResult } from '../../../services/search';
import { EMPTY_TRANSIT_SEARCH } from '../../../services/transit-search';

const center = { latitude: 45.07, longitude: 7.68 };
const address = searchLocalResult('Via Nizza 224', center).places[0];
const museum = searchLocalResult('Museo Egizio', center).places[0];
const stop = { id: 'gtt:472', code: '472', name: 'Porta Nuova', coordinate: center, lines: ['4'] };
const controls = new Map();
const empty = () => null;
const container = ({ children }) => children;
function button({ label, accessibilityLabel, onPress, onValueChange, disabled, children }) {
  if (!disabled) controls.set(label ?? accessibilityLabel ?? children, onPress ?? onValueChange);
  return null;
}
mock.module('react-native', () => ({
  ActivityIndicator: empty, Pressable: button, ScrollView: container, Switch: button, TextInput: empty, View: container,
  Keyboard: { dismiss: () => { keyboardClosed++; } },
  useWindowDimensions: () => ({ width: 360, fontScale: 1, scale: 2 }),
}));
mock.module('../../../theme', () => ({ useThemeColors: () => ({}) }));
mock.module('../../../ui/Text', () => ({ Text: empty, useInputSpacing: empty }));
mock.module('../../../ui', () => ({
  Text: empty, Button: button, Chip: button, Disclosure: empty, Icon: empty, IconButton: button, ListRow: button,
  Loading: empty, Notice: empty, Num: empty, SectionHeader: empty, switchColors: empty, useHairlines: () => ({ floating: {} }),
  SheetFlatList: ({ data, renderItem, ListHeaderComponent }) => [
    createElement(container, { key: 'header' }, ListHeaderComponent), ...data.map(item => cloneElement(renderItem({ item }), { key: item.key }))],
}));
const opened = [];
let accepted = true, term;
const places = { saved: [], roles: {}, isSaved: () => false, openPlace: place => opened.push(['place', place.id]) };
const reported = [];
let keyboardClosed = 0;
const transit = { savedTravel: { stops: [] }, openStop: (value, line) => opened.push(line ? ['stop', value.id, line] : ['stop', value.id]) };
const task = { editing: 'destination', origin: { ready: false }, destination: address };
const planner = {
  task, editor: { text: '' }, savedTravel: { stops: [] },
  chooseEndpoint: place => { opened.push(['endpoint', place.id]); return accepted; },
  beginRoute: async place => { opened.push(['route', place.id]); },
};
const search = {
  get result() { return searchLocalResult(term, center); }, get query() { return term; }, center, transit: EMPTY_TRANSIT_SEARCH,
  runQuery: text => opened.push(['query', text]), chooseCategory: category => opened.push(['category', category]),
};
mock.module('../../places/usePlaces', () => ({ usePlacesContext: () => places }));
mock.module('../../places/PlaceRow', () => ({
  placeIcon: () => 'location-outline',
  PlaceRow: ({ place, onPress, onDirections }) => {
    button({ label: place.id, onPress });
    if (onDirections) button({ label: 'Indicazioni per ' + place.id, onPress: onDirections });
    return null;
  },
}));
mock.module('../../map/useDistanceReference', () => ({ useDistanceReference: () => ({ kind: 'map', coordinate: center }) }));
mock.module('../../map/useMapModel', () => ({ useMapContext: () => ({ camera: { viewport: () => center } }) }));
mock.module('../../planner/usePlanner', () => ({ usePlannerContext: () => planner }));
mock.module('../../transit/useTransit', () => ({ useTransitContext: () => transit }));
mock.module('../../app/feedback', () => ({ useFeedback: () => ({ report: text => reported.push(text) }) }));
mock.module('../../transit/StopRow', () => ({ StopRow: empty }));
mock.module('../../app/useShellActions', () => ({ useShellActions: () => ({}) }));
mock.module('../useSearch', () => ({ useSearchContext: () => search }));
mock.module('../usePlaceLookup', () => ({ usePlaceLookup: query => ({ places: query ? [museum] : [] }) }));
const { SearchResults } = await import('../SearchResults');
const { SearchHome } = await import('../SearchHome');
const { EndpointEditor } = await import('../../planner/EndpointEditor');
const { HistorySettings } = await import('../../settings/HistorySettings');
const root = createEmptyRoot();
const mount = component => act(async () => {
  controls.clear();
  root.render(createElement(component, { task, endpoint: 'destination' }));
});
const tap = (label, value) => act(async () => {
  assert.ok(controls.has(label), `${label} in ${[...controls.keys()].join(' | ')}`);
  controls.get(label)(value);
});
const labels = () => [...controls.keys()].filter(label => typeof label === 'string');
let stored;
await searchHistory.initialize({
  getItem: async () => null, setItem: async (_key, value) => { stored = value; }, removeItem: async () => {},
});
let requests = 0;
globalThis.fetch = () => { requests++; throw new Error('unexpected network request'); };

// Rendering and choosing a result never writes: the task recorder does.
term = 'Via Nizza 224';
await mount(SearchResults);
await tap(address.id);
await tap('Indicazioni per ' + address.id);
assert.deepEqual(opened.splice(0), [['place', address.id], ['route', address.id]]);
assert.equal(stored, undefined);

await act(async () => {
  await searchHistory.record({ kind: 'query', text: 'pizzeria' });
  await searchHistory.record({ kind: 'stop', stop });
  await searchHistory.record({ kind: 'route', place: museum });
  await searchHistory.record({ kind: 'place', place: address });
});
const disputed = placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33');
places.saved = [disputed, address, museum];
await mount(SearchHome);
await tap('Ristoranti');
const rows = labels().filter(label => /recente/.test(label));
assert.deepEqual(rows.map(label => label.split(',')[0]), ['Luogo recente', 'Percorso recente', 'Fermata recente', 'Ricerca recente'], 'newest first');
for (const row of rows) await tap(row);
assert.deepEqual(opened.splice(0), [['category', 'ristoranti'], ['place', address.id], ['route', museum.id], ['stop', 'gtt:472'], ['query', 'pizzeria']]);
assert.ok(!controls.has(address.id) && !controls.has(museum.id), 'saved shortcuts do not repeat recent entries');
assert.ok(!controls.has(disputed.id), 'a disputed pin stays in Salvati only');

// The user's own shortcuts: an unset role says how to set it, a set one plans the
// route in one tap, and a saved stop opens its board with the saved line.
await tap('Casa');
assert.match(reported.splice(0)[0], /Per impostare Casa/);
assert.equal(keyboardClosed, 1, 'the hint is not left hidden behind the keyboard');
assert.deepEqual(opened.splice(0), []);
places.roles = { home: museum };
transit.savedTravel = { stops: [{ current: stop, line: '4' }] };
await mount(SearchHome);
await tap('Casa');
await tap('Porta Nuova · 4');
assert.deepEqual(opened.splice(0), [['route', museum.id], ['stop', 'gtt:472', '4']]);
assert.deepEqual(reported, []);

term = 'pizz';
await mount(SearchResults);
assert.ok(labels().some(label => label.startsWith('Ricerca recente, pizzeria')), 'typing offers a matching earlier search');
term = 'Via Nizza 224';
await mount(SearchResults);
assert.ok(!labels().some(label => label.startsWith('Luogo recente')), 'a listed result is not repeated as recent');

await mount(EndpointEditor);
assert.ok(!labels().some(label => label.includes(address.name) && label.includes('recente')), 'current endpoint excluded');
const recentMuseum = labels().find(label => label.startsWith('Percorso recente, ' + museum.name));
await tap(recentMuseum);
assert.deepEqual(opened.splice(0), [['endpoint', museum.id]]);
assert.ok(!labels().some(label => label.startsWith('Ricerca recente') || label.startsWith('Fermata recente')), 'endpoints offer places only');

await tap(`Rimuovi ${museum.name} dalla cronologia`);
assert.ok(!stored.includes(museum.name));
await mount(HistorySettings);
await tap('Salva la cronologia', false);
assert.deepEqual(JSON.parse(stored), { version: 1, enabled: false, entries: [] });
await mount(SearchHome);
assert.ok(!labels().some(label => /recente/.test(label)));
assert.ok(controls.has(address.id), 'saved places stay');
await mount(HistorySettings);
await tap('Salva la cronologia', true);
await act(async () => { await searchHistory.record({ kind: 'query', text: 'bar' }); });
await mount(HistorySettings);
await tap('Cancella la cronologia');
assert.deepEqual(JSON.parse(stored), { version: 1, enabled: true, entries: [] });
assert.equal(requests, 0);
await act(async () => root.unmount());
