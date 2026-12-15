import test from 'node:test';
import assert from 'node:assert/strict';
import { idleNavigation, type NavigationSnapshot } from '../../domain/navigation';
import { arrivalMap, destinationName, roadEndpoints } from './arrival-map';

const destination = { latitude: 45.07, longitude: 7.68 };
const place = { name: 'Museo', id: 'm', coordinate: destination, source: 'Test', attributions: [] };
const arrived: NavigationSnapshot = { ...idleNavigation, status: 'arrived', destination, mode: 'transit', sessionId: 'trip' };

test('the arrival screen stays at the chosen destination after the route and GPS are cleared', () => {
  const view = arrivalMap(arrived)!;
  assert.equal(view.markers.length, 1);
  assert.equal(view.markers[0]!.id, view.selected);
  assert.deepEqual(view.markers[0]!.coordinate, [7.68, 45.07]);
  assert.equal(destinationName(arrived, place), 'Museo');
  assert.equal(destinationName(arrived, { ...place, coordinate: { ...destination, latitude: 46 } }), undefined);
  assert.equal(arrivalMap({ ...arrived, destination: undefined }), null);
  assert.equal(arrivalMap({ ...arrived, destination: { latitude: NaN, longitude: 0 } }), null);
  assert.equal(arrivalMap({ ...arrived, status: 'stopped' }), null);
});

test('a road ending away from the destination shows both points without implying a walkable connection', () => {
  const routeEnd = { latitude: 45.076, longitude: 7.676 };
  const walk: NavigationSnapshot = { ...arrived, mode: 'walk', routeEnd };
  const view = arrivalMap({ ...walk, destinationDistanceMeters: 710 })!;
  assert.deepEqual(view.markers.map(marker => marker.label), ['Destinazione', 'Fine percorso']);
  const [west, south, east, north] = view.bounds;
  for (const point of [routeEnd, destination]) {
    assert.ok(point.latitude > south && point.latitude < north && point.longitude > west && point.longitude < east);
  }
  assert.equal(arrivalMap({ ...walk, destinationDistanceMeters: 15 })!.markers.length, 1);
});

test('road guidance, failure and retry keep the selected point separate from the road and the retained position', () => {
  const start = { latitude: 45.08, longitude: 7.69, timestamp: 100, accuracyMeters: 5 };
  const end = { latitude: 45.073, longitude: 7.681 };
  const active: NavigationSnapshot = { ...arrived, mode: 'walk', status: 'navigating', location: start,
    route: { geometry: [start, end], source: 'OSM', fetchedAt: 100 } };
  const installed = roadEndpoints(active)!;
  assert.deepEqual(installed.markers.map(marker => marker.label), ['Destinazione', 'Fine percorso']);
  assert.deepEqual(installed.markers[0]!.coordinate, [destination.longitude, destination.latitude]);
  assert.deepEqual(installed.markers[1]!.coordinate, [end.longitude, end.latitude]);
  assert.equal(roadEndpoints({ ...active, destination: end })!.markers.length, 1, 'no second marker at a matching road end');
  for (const status of ['routing', 'error', 'waiting-for-fix'] as const) {
    const waiting = roadEndpoints({ ...active, status, route: null })!;
    assert.deepEqual(waiting.markers, [installed.markers[0]!]);
    const [west, south, east, north] = waiting.bounds;
    for (const point of [destination, start]) assert.ok(point.latitude > south && point.latitude < north && point.longitude > west && point.longitude < east);
  }
  for (const patch of [{ sessionId: null }, { status: 'idle' }, { status: 'stopped' }, { status: 'arrived' },
    { destination: undefined }, { destination: { ...destination, latitude: 95 } }, { mode: 'transit' }] as const) {
    assert.equal(roadEndpoints({ ...active, ...patch }), null);
  }
});
