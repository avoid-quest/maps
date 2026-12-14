import assert from 'node:assert/strict';
import test from 'node:test';
import type { Feature, Point } from 'geojson';
import { endpointLabel, markerHit, matchingStop, renderedLabel, renderedPlace, resolveMapTap } from './map-selection';
import { placeCategoryLabel } from '../../domain/place-category';

const feature = (properties: Record<string, unknown>, longitude = 7.688): Feature<Point> =>
  ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: [longitude, 45.06] } });

test('endpoint selection keeps the station at its ring, leaving area labels, distant POIs and roads as exact taps', () => {
  const at: [number, number] = [7.68804, 45.06];
  const station = feature({ name: 'Marconi', subclass: 'subway' });
  const road = { ...station, properties: { name: 'Via Nizza' },
    geometry: { type: 'LineString' as const, coordinates: [[7.687, 45.06], [7.69, 45.06]] } };
  const point = endpointLabel([station, road], at);
  assert.equal(point?.name, 'Marconi');
  assert.equal(point?.coordinate.longitude, 7.688);
  assert.equal(endpointLabel([feature({ name: 'Torino', class: 'city' })], at), null);
  assert.equal(endpointLabel([feature({ name: 'Marconi', subclass: 'subway' }, 7.692)], at), null);
  assert.equal(endpointLabel([road], at), null);
  assert.equal(renderedLabel([road], at)?.name, 'Via Nizza');
});

test('a later gesture or task cancels a hit and its fallback, while a failed or stalled hit still picks the tapped point once', async () => {
  const station = endpointLabel([feature({ name: 'Marconi', subclass: 'subway' })], [7.688, 45.06])!;
  const choices: string[] = [];
  const select = (point: typeof station) => choices.push(point.name);
  const tap = () => choices.push('point');
  let current = true;
  const pending = resolveMapTap(async () => station, () => current, select, tap);
  current = false;
  await pending;
  await resolveMapTap(async () => null, () => false, select, tap);
  assert.deepEqual(choices, []);
  await resolveMapTap(async () => station, () => true, select, tap);
  await resolveMapTap(async () => { throw new Error('style changed'); }, () => true, select, tap);
  let finish!: (point: typeof station) => void;
  await resolveMapTap(() => new Promise(resolve => { finish = resolve; }), () => true, select, tap);
  finish(station);
  await Promise.resolve();
  assert.deepEqual(choices, ['Marconi', 'point', 'point']);
});

test('a map tap chooses the nearest named point, prefers Italian and does not inherit raw tile links', () => {
  const place = renderedPlace([
    feature({ name: 'Bar', subclass: 'bar' }, 7.68825),
    feature({ 'name:it': '  Caffè\n Torino ', name: 'Coffee', subclass: 'cafe', url: 'https://example.com' }),
    feature({ class: 'school' }, 7.68801),
  ], [7.68801, 45.06]);
  assert.equal(place?.name, 'Caffè Torino');
  assert.equal(place?.category, 'cafe');
  assert.equal(place?.website, undefined);
  assert.match(place?.attributions[0] ?? '', /OpenStreetMap/);
  assert.deepEqual(place?.coordinate, { latitude: 45.06, longitude: 7.688 });
  assert.equal(markerHit([feature({ id: 'far' }, 7.68825), feature({ id: 'near' })], [7.68801, 45.06]), 'near');
});

test('missing names, non-points and invalid coordinates are never selected as places', () => {
  assert.equal(renderedPlace([
    feature({ name: {} }), feature({ name: 'x'.repeat(320) }), feature({ name: 'Hotel' }, 181),
    { properties: { name: 'Strada' }, geometry: { type: 'LineString', coordinates: [[7.68, 45.06], [7.69, 45.06]] } },
  ], [7.688, 45.06]), null);
});

test('street labels choose the segment beside the tap, retaining the map credit without inventing a civic or an edit date', () => {
  const street = {
    properties: { name: 'Via Venti Settembre', class: 'minor' },
    geometry: { type: 'MultiLineString' as const, coordinates: [
      [[7.695, 45.06], [7.695, 45.07]], [[7.686, 45.05], [7.686, 45.06], [7.686, 45.07]],
    ] },
  };
  const result = renderedLabel([street], [7.68602, 45.0625])!;
  assert.equal(result.kind, 'street');
  assert.equal(result.name, street.properties.name);
  assert.equal(placeCategoryLabel(result.category), 'Strada');
  assert.deepEqual(result.coordinate, { latitude: 45.0625, longitude: 7.686 });
  assert.equal(result.address, undefined);
  assert.equal(result.dataUpdatedAt, undefined);
  assert.equal(result.provenance, undefined);
  assert.match(result.attributions[0]!, /OpenStreetMap/);
  assert.match(result.source, /OpenFreeMap/);
  assert.equal(renderedLabel([street], [8, 45.0625]), null);
});

test('a point or facility comes before the road, and category-only dots never acquire a business identity', () => {
  const road = { properties: { name: 'Via Po' }, geometry: { type: 'LineString' as const, coordinates: [[7.68, 45.06], [7.69, 45.06]] } };
  const at: [number, number] = [7.688, 45.06003];
  const water = renderedLabel([road, feature({ subclass: 'drinking_water', phone: '123' })], at)!;
  assert.equal(water.name, 'Acqua potabile');
  assert.equal(water.amenity?.unnamed, true);
  assert.equal(water.phone, undefined);
  assert.equal(renderedLabel([feature({ subclass: 'constructor' })], at), null);
  assert.equal(renderedLabel([feature({ name: 'Torino', class: 'city' })], at)?.kind, 'area');
  const next = renderedLabel([road, feature({ name: 'Università', subclass: 'tram_stop' })], at);
  assert.equal(next?.name, 'Università');
  assert.equal(renderedLabel([road], at)?.name, 'Via Po');
  assert.equal(renderedLabel([{ ...road, properties: { name: '' } }], at), null);
  assert.equal(renderedLabel([{ ...road, geometry: { type: 'LineString', coordinates: [[181, 45.06], [7.688, 45.06]] } }], at), null);
});

test('a nearby stop board requires an unambiguous transport label and matching position', () => {
  const place = renderedPlace([feature({ name: 'Università', subclass: 'tram_stop' })], [7.688, 45.06])!;
  const stop = { id: '1', name: 'UNIVERSITA', code: '1', lines: ['4'], coordinate: place.coordinate };
  assert.equal(matchingStop(place, [stop]), stop);
  assert.deepEqual(matchingStop(place, [{ ...stop, name: 'Fermata 1 - UNIVERSITA' }])?.code, '1');
  assert.equal(matchingStop(place, [stop, { ...stop, id: '2' }]), null);
  assert.equal(matchingStop(place, [{ ...stop, coordinate: { ...place.coordinate, latitude: 45.069 } }]), null);
  assert.equal(matchingStop({ ...place, category: 'university' }, [stop]), null);
});

test('Castello Capolinea resolves only to the terminus, and ambiguous platforms keep the choice open', () => {
  const place = renderedPlace([feature({ name: 'Castello Capolinea', subclass: 'tram_stop' })], [7.688, 45.06])!;
  const terminus = { id: '409', name: 'Fermata 409 - CASTELLO CAP', code: '409', lines: ['7'], coordinate: place.coordinate };
  const plain = { ...terminus, id: '472', code: '472', name: 'Fermata 472 - CASTELLO' };
  assert.equal(matchingStop(place, [plain, terminus]), terminus);
  assert.equal(matchingStop(place, [plain]), null);
  assert.equal(matchingStop({ ...place, name: 'Castello' }, [plain, terminus]), plain);
  assert.equal(matchingStop({ ...place, name: 'Castello' }, [plain, { ...plain, code: '471', name: 'Fermata 471 - CASTELLO' }]), null);
});
