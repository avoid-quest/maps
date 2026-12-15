import assert from 'node:assert/strict';
import test from 'node:test';
import type { Coordinate } from '../domain/types';
import { preparePlaceSearch, searchLocalPlaces } from './search';

const torino = { latitude: 45.072, longitude: 7.684 };
const milano = { latitude: 45.4642, longitude: 9.19 };
const feature = (id: number, x: number, y: number, properties: Record<string, string>) => ({
  geometry: { type: 'Point', coordinates: [x, y] },
  properties: { osm_type: 'N', osm_id: id, ...properties },
});
const venue = (id: number, name: string, x: number, y: number) =>
  feature(id, x, y, { name, type: 'house', osm_key: 'amenity', osm_value: 'restaurant' });
const street = (id: number, name: string, x: number, y: number) =>
  feature(id, x, y, { name, type: 'street', osm_key: 'highway', osm_value: 'residential' });
const house = (id: number, street: string, housenumber: string, city: string, x: number, y: number) =>
  feature(id, x, y, { type: 'house', osm_key: 'place', osm_value: 'house', street, housenumber, city });

async function replay(query: string, center: Coordinate, features: ReturnType<typeof feature>[]) {
  const search = preparePlaceSearch(query, center, 'local-and-online');
  const previous = global.fetch;
  try {
    global.fetch = async () => Response.json({ features });
    const settled = await search.online!();
    return { local: search.local, settled };
  } finally { global.fetch = previous; }
}

test('a complete local restaurant name excludes unrelated single-word suggestions after enrichment', async () => {
  const { local, settled } = await replay('Piola Da Cianci', torino, [
    venue(101, 'Da Esterina', 7.815, 45.07), venue(102, 'La Piola dal 1929', 7.665, 45.09),
    street(103, 'Rua Sargento Gilberto Piola da Silva', -50.5, -26.4),
    feature(104, 7.6, 45.6, { name: 'Piolly', type: 'locality', osm_key: 'place', osm_value: 'hamlet' }),
    feature(105, -74.5, 39.3, { name: 'Samuel C. Cianci Memorial Park', osm_key: 'leisure', osm_value: 'park' }),
    street(106, 'Rua Gaudêncio Piola', -49, -22), street(107, 'Rua Teresa Cianci Dardes', -46, -23),
    street(108, 'Cianci Court', -72, 41),
  ]);
  assert.equal(local.places.length, 1);
  assert.equal(local.places[0]?.name, 'Piola Da Cianci');
  assert.deepEqual(settled, local);
});

test('a city qualifier or one unambiguous typo still identifies the same restaurant', async () => {
  for (const query of ['Piola Da Cianci Torino', 'Piola Da Cianic']) {
    const { local, settled } = await replay(query, torino, [
      street(109, 'Cianci Court', -72, 41), venue(110, 'La Piola dal 1929', 7.665, 45.09),
    ]);
    assert.equal(local.places[0]?.name, 'Piola Da Cianci');
    assert.deepEqual(settled, local);
  }
});

test('connectors may be omitted and matching branches and local source identities survive filtering', async () => {
  const { local, settled } = await replay('Piola Cianci', torino, [
    venue(5610302928, 'Da Cianci', 7.6827, 45.0732),
    venue(201, 'Piola da Cianci', 8, 45.123), venue(202, 'Piola Cianciò', 8.01, 45.1),
    venue(203, 'Piola da Cianic', 7.68, 45.08), venue(204, 'La Piola', 7.68, 45.07),
    feature(205, 7.672, 45.075, { name: 'Piola', street: 'Via Cianci', type: 'house' }),
  ]);
  const first = settled.places[0]!;
  assert.equal(first.id, local.places[0]!.id);
  assert.deepEqual(first.provenance, local.places[0]!.provenance);
  assert.equal(first.openingHours, local.places[0]!.openingHours);
  assert.match(first.source, /Photon/);
  assert.deepEqual(settled.places.slice(1).map(place => place.id), ['osm:N:201', 'osm:N:202', 'osm:N:203', 'osm:N:205']);
});

test('without a nearby full name, geocoder spellings and translations stay available', async () => {
  const { local, settled } = await replay('Torre Eiffel', milano, [venue(301, 'Tour Eiffel', 2.295, 48.858)]);
  assert.deepEqual(local.places, []);
  assert.equal(settled.places[0]?.name, 'Tour Eiffel');
  const otherCity = await replay('Piola Da Cianci', milano, [venue(302, 'Da Cianci', 9.19, 45.464)]);
  assert.ok(otherCity.settled.places.some(place => place.id === 'osm:N:302'));
});

test('an unambiguous numbered street has its own offline pin even outside the extract', () => {
  for (const query of ['Via Nizza 224', 'Via Po 19', 'Via Po 4/A', 'Via Nizza 224b', 'Via Cigna 118']) {
    const local = searchLocalPlaces(query, torino)[0]!;
    const distant = searchLocalPlaces(query, milano)[0]!;
    assert.equal(distant?.kind, 'address', query);
    assert.equal(distant.id, local.id, query);
    assert.equal(distant.address, local.address, query);
    assert.deepEqual(distant.provenance, local.provenance, query);
    assert.ok(distant.distanceMeters! > 100_000, query);
  }
  // Two equally ranked Via Podgora 25 points in Collegno are 151 m apart.
  assert.equal(searchLocalPlaces('Via Podgora 25', torino)[0]?.kind, 'address');
  for (const query of ['Via Roma', 'Via Roma 20', 'Via Podgora 25', 'Via Nizaz 224', 'Via Nizza 224 Milano', 'Hangar 107']) {
    assert.ok(!searchLocalPlaces(query, milano).some(place => place.kind === 'address'), query);
  }
});

test('a closer online civic wins and wrong streets, suffixes and street-only matches do not trail it', async () => {
  const { settled } = await replay('Via Po 19', milano, [
    house(401, 'Via Po', '19', 'Milano', 9.189, 45.464), house(402, 'Via Po', '19A', 'Milano', 9.2, 45.46),
    house(403, 'Via Monteu da Po', '19', 'Torino', 7.7, 45.07), street(404, 'Via Po', 9.189, 45.464),
  ]);
  assert.equal(settled.places[0]?.id, 'osm:N:401');
  assert.deepEqual(settled.places.filter(place => place.kind === 'address').map(place => place.address), ['Milano', '10124 Torino']);
  assert.ok(!settled.places.some(place => place.kind === 'street'));
  const named = await replay('Via Po 19 Torino', milano, [house(405, 'Via Po', '19', 'Milano', 9.19, 45.464)]);
  assert.deepEqual(named.settled, named.local);
  assert.equal(named.settled.places[0]?.address, '10124 Torino');
});

test('online enrichment keeps nearby businesses at the exact civic ahead of addresses in other towns', async () => {
  const { local, settled } = await replay('Via Roma 20', torino, [
    house(501, 'Via Roma', '20', 'Pino Torinese', 7.771, 45.043),
    house(502, 'Via Roma', '20b', 'Torino', 7.68, 45.06),
  ]);
  assert.deepEqual(settled.places.slice(0, 2), local.places.slice(0, 2));
  assert.ok(settled.places.some(place => place.address === 'Rivoli'));
  assert.ok(!settled.places.some(place => place.id === 'osm:N:502'));
});

test('a provider returning only different civic suffixes leaves clearly labelled alternatives', async () => {
  const { local, settled } = await replay('Via Nizza 224/C', torino, [
    house(601, 'Via Nizza', '224', 'Torino', 7.668, 45.035),
    house(602, 'Via Nizza', '224/B', 'Torino', 7.668, 45.035),
  ]);
  assert.deepEqual(local.places, []);
  assert.deepEqual(settled.places.map(place => place.name), ['Via Nizza 224', 'Via Nizza 224/B']);
  assert.match(settled.warnings.join(' '), /Civico non confermato/);
});

test('a late suggestion cannot displace a mapped civic whose street uses a different spelling', async () => {
  const { local, settled } = await replay('Via XX Settembre 1', torino, [
    street(701, 'Via XX Settembre', 7.68, 45.07), venue(702, 'Settembre', 7.685, 45.071),
  ]);
  assert.equal(local.places[0]?.name, 'Via Venti Settembre 1');
  assert.deepEqual(settled.places[0], local.places[0]);
});

test('a mapped station from Photon folds into the published station board row', async () => {
  const station = (id: number, name: string, x: number, y: number) => feature(id, x, y,
    { name, type: 'house', osm_key: 'railway', osm_value: 'station', street: 'Piazza Carlo Felice', city: 'Torino' });
  const { settled } = await replay('porta nuova', torino, [
    station(763783245, 'Porta Nuova', 7.678958, 45.062754),
    venue(201, 'Panetteria Porta Nuova', 7.6795, 45.0629),
  ]);
  const stations = settled.places.filter(place => place.category === 'station');
  assert.deepEqual(stations.map(place => place.id.split(':')[0]), ['rail']);
  assert.ok(settled.places.some(place => place.name === 'Panetteria Porta Nuova'));
});

test('a nearby local place with every query word stays ahead of a distant online namesake', async () => {
  const sanSalvario = { latitude: 45.0563, longitude: 7.6839 };
  const { settled } = await replay('ospedale valdese', sanSalvario, [
    feature(301, 7.2229, 44.8212, { name: 'Ospedale Valdese', type: 'house', osm_key: 'amenity', osm_value: 'hospital', city: 'Torre Pellice' }),
  ]);
  assert.equal(settled.places[0]?.name, 'Ospedale Evangelico Valdese');
  assert.ok(settled.places.some(place => place.name === 'Ospedale Valdese'), 'the distant namesake stays available');
});
