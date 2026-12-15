/** Render the actual choosers with a small host that records tappable rows.
 * The Android journey checks cover touch, keyboard and visible bounds. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, cloneElement, createElement } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { recentPlaces } from '../../../services/recent-places';
import { placeCatalog } from '../../../services/place-catalog';
import { searchLocalResult } from '../../../services/search';
import { EMPTY_TRANSIT_SEARCH } from '../../../services/transit-search';

const center = { latitude: 45.07, longitude: 7.68 };
const address = searchLocalResult('Via Nizza 224', center).places[0];
const museum = searchLocalResult('Museo Egizio', center).places[0];
const privatePin = searchLocalResult('45.07,7.68', center).places[0];
const controls = new Map();
const empty = () => null;
const container = ({ children }) => children;
function button({ label, accessibilityLabel, onPress, onValueChange, disabled, children }) {
  if (!disabled) controls.set(label ?? accessibilityLabel ?? children, onPress ?? onValueChange);
  return null;
}
mock.module('react-native', () => ({
  ActivityIndicator: empty, Pressable: button, ScrollView: container, Switch: button, TextInput: empty, View: container,
  useWindowDimensions: () => ({ width: 360, fontScale: 1, scale: 2 }),
}));
mock.module('../../../theme', () => ({ useThemeColors: () => ({}) }));
mock.module('../../../ui/Text', () => ({ Text: empty, useInputSpacing: empty }));
mock.module('../../../ui', () => ({
  Text: empty, Button: button, Chip: button, Disclosure: empty, Icon: empty, IconButton: button, ListRow: button,
  Loading: empty, Notice: empty, Num: empty, SectionHeader: empty, switchColors: empty, useHairlines: () => ({ floating: {} }),
  SheetFlatList: ({ data, renderItem }) => data.map(item => cloneElement(renderItem({ item }), { key: item.key })),
}));
let selected, accepted = true, term;
const places = { saved: [], isSaved: () => false, openPlace: place => { selected = place; } };
const task = { editing: 'destination', origin: { ready: false }, destination: address };
const planner = { task, editor: { text: '' }, chooseEndpoint: place => { selected = place; return accepted; }, savedTravel: { stops: [] } };
mock.module('../../places/usePlaces', () => ({ usePlacesContext: () => places }));
mock.module('../../places/PlaceRow', () => ({ PlaceRow: ({ place, onPress }) => button({ label: place.id, onPress }) }));
mock.module('../../map/useDistanceReference', () => ({ useDistanceReference: empty }));
mock.module('../../map/useMapModel', () => ({ useMapContext: () => ({ camera: { viewport: () => center } }) }));
mock.module('../../planner/usePlanner', () => ({ usePlannerContext: () => planner }));
mock.module('../../transit/useTransit', () => ({ useTransitContext: () => ({}) }));
mock.module('../../transit/StopRow', () => ({ StopRow: empty }));
mock.module('../../app/useShellActions', () => ({ useShellActions: () => ({}) }));
mock.module('../useSearch', () => ({ useSearchContext: () => ({
  result: searchLocalResult(term, center), query: term, center, transit: EMPTY_TRANSIT_SEARCH,
}) }));
mock.module('../usePlaceLookup', () => ({ usePlaceLookup: query => ({ places: query ? [museum] : [] }) }));
const { SearchResults } = await import('../SearchResults');
const { CategoryShortcuts } = await import('../CategoryShortcuts');
const { EndpointEditor } = await import('../../planner/EndpointEditor');
const { RecentPlacesSettings } = await import('../../settings/RecentPlacesSettings');
const root = createEmptyRoot();
const mount = component => act(async () => {
  controls.clear();
  root.render(createElement(component, { task, endpoint: 'destination' }));
});
const tap = (label, value) => act(async () => {
  assert.ok(controls.has(label), label);
  controls.get(label)(value);
});
let stored;
await recentPlaces.initialize({
  getItem: async () => null, setItem: async (_key, value) => { stored = value; }, removeItem: async () => { stored = null; },
});
let requests = 0;
globalThis.fetch = () => { requests++; throw new Error('unexpected network request'); };
term = 'Via Nizza 224';
await mount(SearchResults);
await tap(address.id);
assert.equal(selected.id, address.id);
assert.equal(stored, undefined);
await mount(RecentPlacesSettings);
await tap('Ricorda i luoghi recenti', true);
term = '45.07,7.68';
await mount(SearchResults);
await tap(privatePin.id);
assert.equal(recentPlaces.getSnapshot().places.length, 0);
term = 'Via Nizza 224';
await mount(SearchResults);
assert.equal(recentPlaces.getSnapshot().places.length, 0, 'rendering does not record a search');
await tap(address.id);
const disputed = placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33');
places.saved = [disputed, address, museum];
await mount(CategoryShortcuts);
assert.ok(!controls.has(address.id), 'the saved list does not duplicate the recent shortcut');
assert.ok(!controls.has(disputed.id), 'a disputed pin remains in Salvati but cannot displace useful shortcuts');
assert.ok(controls.has(museum.id));
places.saved = [address];
selected = undefined;
await tap('Recente, Via Nizza 224, 10126 Torino');
assert.equal(selected.id, address.id);
planner.editor.text = 'Museo Egizio';
await mount(EndpointEditor);
accepted = false;
await tap(museum.id);
assert.deepEqual(recentPlaces.getSnapshot().places.map(place => place.id), [address.id]);
accepted = true;
await tap(museum.id);
planner.editor.text = '';
await mount(EndpointEditor);
assert.ok(![...controls.keys()].some(label => label?.includes(address.name)), 'current endpoint excluded');
const row = [...controls.keys()].find(label => label?.startsWith('Recente, Museo Egizio'));
selected = undefined;
await tap(row);
assert.equal(selected.id, museum.id);
assert.equal(requests, 0);
await tap('Rimuovi ' + row.slice('Recente, '.length) + ' dai recenti');
assert.ok(!stored.includes(museum.name));
await mount(RecentPlacesSettings);
await tap('Ricorda i luoghi recenti', false);
assert.equal(stored, null);
await mount(CategoryShortcuts);
assert.ok(controls.has(address.id), 'saved place was never removed');
await act(async () => root.unmount());
