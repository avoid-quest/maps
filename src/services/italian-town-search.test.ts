import assert from 'node:assert/strict';
import test from 'node:test';
import { placeResultFrame, selectionZoom } from '../features/map/map-presentation';
import { positionNote, sourceLines } from '../features/places/place-detail-model';
import { canFrameLocalResult } from '../features/search/search-frame';
import { distanceMeters } from './geo';
import { createSearchHistory } from './search-history';
import { savedPlace } from './saved-place';
import { preparePlaceSearch, searchLocalPlaces, searchPlaces } from './search';

const center = { latitude: 45.0703, longitude: 7.6869 };
const milan = { latitude: 45.4642, longitude: 9.19 };
const local = (q: string) => preparePlaceSearch(q, center, 'local-only').local;

test('a complete town leads with a bounded, attributed point before any name lookup can finish', async () => {
  for (const [name, query] of [
    ['Milano', 'Milano'], ['Roma', 'Rome'], ['Roma', 'Roma'], ['Cuneo', 'Cuneo'], ['Reggio nell’Emilia', 'Reggio Emilia'],
    ['Aosta', 'Aosta AO'], ['Genova', 'Genoa'], ['Trino', 'Trino'], ['Sestriere', 'Sestriere'], ['Ciriè', 'Cirie'],
    ['Alba', 'Alba (CN)'], ['Piscina', 'Comune di Piscina'], ['Firenze', 'Firenze, Italia'], ['Re', 'Re VB'],
    ['Città di Castello', 'Citta di Castello'], ['Città di Castello', 'Città di Castello PG'],
  ]) {
    const result = local(query!);
    const town = result.places[0]!;
    assert.equal(town?.kind, 'area', query);
    assert.equal(town.name.replace("'", "’"), name, query);
    assert.match(town.id, /^geonames:\d+$/);
    assert.match(result.source, /GeoNames/);
    assert.match(town.address!, /[A-Z]{2}/);
    assert.match(town.dataUpdatedAt!, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(town.distanceMeters, distanceMeters(center, town.coordinate));
    assert.match(positionNote(town)!, /indicativa/);
    const saved = savedPlace(town)!;
    assert.deepEqual(sourceLines(saved), sourceLines(town));
    assert.match(sourceLines(saved).join(' '), /GeoNames.*CC BY 4.0/);
    assert.ok(canFrameLocalResult(query!, town));
  }
  const places = local('Milano').places;
  assert.ok(distanceMeters(milan, places[0]!.coordinate) < 1500);
  assert.equal(selectionZoom(places[0]!, 18), 11.5);
  assert.equal(placeResultFrame(places, center).maxZoom, 11.5);
  assert.ok(places.slice(1).some(place => place.name === 'Milano' && place.category === 'alcohol'), 'keep the actual shop');
  const history = createSearchHistory();
  await history.initialize({ getItem: async () => null, setItem: async () => {}, removeItem: async () => {} });
  await history.record({ kind: 'place', place: places[0]! });
  const [recent] = history.getSnapshot().entries;
  assert.equal(recent?.kind === 'place' && recent.place.id, places[0]!.id);
});

test('cities, streets, neighbourhoods, landmarks and literal names remain distinct', () => {
  for (const query of ['Torino', 'Turin', 'Rivoli', 'Moncalieri', 'Chieri']) {
    const places = searchLocalPlaces(query, milan);
    assert.ok(places[0]?.id.startsWith('osm:'), query);
    assert.equal(places[0]?.kind, 'area');
    assert.ok(!places.some(place => place.id.startsWith('geonames:')));
  }
  assert.equal(local('Parella').places[0]?.category, 'suburb');
  assert.equal(local('Racconigi').places[0]?.category, 'station');
  assert.equal(local('Mango').places[0]?.category, 'clothing_store');
  for (const query of ['Parella', 'Racconigi', 'Mango']) {
    assert.ok(local(query).places.slice(0, 3).some(place => place.id.startsWith('geonames:')), query);
  }
  for (const query of ['Milano RM', 'Via Milano', 'Via Roma 11', 'Roma in zona', 'stazione di Milano',
    'centro commerciale Roma', 'Piazza Cuneo', 'Caffè Torino', 'San Salvario', 'Parella Torino', 'Bar Milano vicino a me']) {
    assert.ok(!local(query).places.some(place => place.id.startsWith('geonames:')), query);
  }
});

test('a matching online town is shown once while an unrelated namesake stays a separate choice', async () => {
  const prior = global.fetch;
  try {
    global.fetch = async () => Response.json({ features: [
      { geometry: { coordinates: [7.705, 45.07] }, properties: { type: 'house', osm_id: 12, osm_type: 'N', name: 'Firenze', osm_key: 'shop', osm_value: 'clothes' } },
      { geometry: { coordinates: [11.255, 43.769] }, properties: { type: 'city', osm_id: 13, osm_type: 'N', name: 'Firenze', osm_key: 'place', osm_value: 'city' } },
    ] });
    const result = await searchPlaces('Firenze', { center });
    assert.equal(result.places[0]?.id, 'osm:N:13');
    assert.ok(result.places.some(place => place.id === 'osm:N:12'));
    assert.equal(result.places.filter(place => place.kind === 'area' && place.name === 'Firenze').length, 1);
    assert.equal(local('Firenze').places[0]?.source, 'GeoNames', 'online lookup did not change offline data');
  } finally { global.fetch = prior; }
});
