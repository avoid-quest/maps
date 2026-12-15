import assert from 'node:assert/strict';
import test from 'node:test';
import { searchRows } from '../features/search/search-rows';
import { distanceMeters } from './geo';
import { osmAddressMatches } from './osm-addresses';
import { osmVenues } from './osm-venues';
import { planQuery, preparePlaceSearch, searchLocalPlaces } from './search';
import { fixtureSearch as searchTransit } from './transit-search.test-support';

const torino = { longitude: 7.6869, latitude: 45.0703 };
const away = { longitude: 9.19, latitude: 45.46 };
const catalog = (id: string) => osmVenues().materialize(id)!;
const local = (text: string, center = torino) => searchLocalPlaces(text, center);
function leading(text: string, center = torino) {
  const first = searchRows(local(text, center), searchTransit(text, center), text).find(row => row.kind !== 'section');
  assert.ok(first?.kind === 'place', text);
  return first.place;
}

test('published aliases lead to the mapped site and keep its identity, date and source', () => {
  for (const [id, queries] of [
    ['osm:W:110679251', ['Duomo', 'Duomo di Torino', 'Duomo Torino', 'Torino Duomo', 'Cattedrale di Torino']],
    ['osm:R:2396534', ['Palazzo di Città', 'Palazzo Civico', 'Palazzo Civico Torino']],
    ['osm:W:155607572', ['Castello di Santena']],
    ['osm:W:515714256', ['Gran Madre', 'Gran Madre di Dio', 'Gran Madre Torino']],
    ['osm:N:3374712388', ['Borgo Medievale', 'Borgo Medioevale', 'Borgo Medievale Torino']],
    ['osm:R:2396528', ['Palazzo Reale Torino']],
    ['osm:W:1173001071', ['Mercato Centrale']],
    ['osm:W:371314695', ['Parco La Mandria']],
  ] as const) {
    const source = catalog(id);
    for (const query of queries) {
      const first = leading(query);
      assert.equal(first.id, id, query);
      assert.equal(first.name, source.name, query);
      assert.deepEqual(first.coordinate, source.coordinate, query);
      assert.equal(first.dataUpdatedAt, source.dataUpdatedAt, query);
      assert.deepEqual(first.provenance, source.provenance, query);
      assert.deepEqual(first.attributions, source.attributions, query);
      assert.ok(!('aliases' in first));
    }
  }
  assert.equal(leading('Università di Torino').name, 'Università degli Studi di Torino');
  assert.ok(local('Borgo Medioevale').some(row => row.category === 'ferry_terminal'));
});

test('the city and a more specific business or venue title override local shorthand', () => {
  const west = { latitude: 45.095, longitude: 7.62 };
  assert.equal(leading('Duomo', west).id, 'osm:W:110679251');
  assert.equal(leading('Borgo Medievale', west).id, 'osm:N:3374712388');
  assert.equal(leading('Gran Madre', west).id, 'osm:W:515714256');
  assert.equal(leading('Duomo di Torino', away).id, 'osm:W:110679251');
  assert.equal(leading('Duomo di Chieri').id, 'osm:W:396957603');
  assert.equal(leading('Duomo', catalog('osm:W:396957603').coordinate).id, 'osm:W:396957603');
  assert.deepEqual(local('Duomo di Milano'), []);
  assert.equal(leading('Duomo bistrot').category, 'italian_restaurant');
  assert.equal(leading('Bar Duomo').category, 'bar');
  assert.equal(leading('Farmacia Gran Madre').category, 'pharmacy');
  assert.equal(leading('Piazza Gran Madre di Dio').kind, 'street');
  assert.equal(leading('Castello del Borgo Medievale').id, 'osm:N:2012649764');
  assert.equal(leading('Galleria Sabauda Torino').id, 'osm:N:246516619');
  assert.equal(leading('Piazza Paradiso Collegno').id, 'osm:W:630622672');
  assert.equal(leading('Chiesa di Santa Maria di Piazza Torino').id, 'osm:W:319749014');
});

test('same-name landmarks resolve by proximity even when another match has more alias words', () => {
  for (const [query, ids] of [
    ['Natività di Maria Vergine', ['osm:W:150881342', 'osm:W:291465043']],
    ['Chiesa di Santa Croce', ['osm:W:285491804', 'osm:W:245035923']],
  ] as const) {
    for (const id of ids) assert.equal(leading(query, catalog(id).coordinate).id, id, query);
  }
  const anchored = preparePlaceSearch('bar vicino al Duomo di Torino', away, 'local-and-online');
  assert.equal(anchored.online, undefined);
  assert.ok(anchored.local.places.length);
  const target = catalog('osm:W:110679251').coordinate;
  assert.ok(anchored.local.places.every(place => distanceMeters(target, place.coordinate) <= 1000));
  const ambiguous = preparePlaceSearch('bar vicino alla Chiesa di Santa Croce', torino, 'local-and-online');
  assert.equal(ambiguous.online, undefined);
  assert.deepEqual(ambiguous.local.places, []);
  assert.match(ambiguous.local.warnings.join(' '), /Aggiungi il comune/);
});

test('calendar dates keep the road type, month, town and complete published civic', () => {
  for (const [id, forms] of [
    ['osm:W:372496062', ['Largo IV Marzo', 'Largo 4 Marzo', 'Largo Quattro Marzo', 'Torino Largo 4 Marzo']],
    ['osm:W:36818172', ['Via IV Marzo', 'Via 4 Marzo', 'Via Quattro Marzo']],
    ['osm:W:80877389', ['Piazza 18 Dicembre', 'Piazza XVIII Dicembre', 'Piazza Diciotto Dicembre']],
    ['osm:N:4736084012', ['Largo IV Marzo 9/B Torino', 'Largo 4 Marzo 9b', 'Largo Quattro Marzo 9b']],
    ['osm:N:4326756412', ['Via 1° Maggio 27 Alpignano', 'Via I Maggio 27 Alpignano', 'Via Primo Maggio 27 Alpignano']],
    ['address:osm:W:253025618', ['Via 8 Marzo 4 Beinasco', 'Via VIII Marzo 4 Beinasco', 'Via Otto Marzo 4 Beinasco']],
  ] as const) {
    for (const query of forms) assert.equal(leading(query).id, id, query);
  }
  assert.equal(leading('Largo IV Marzo 9').name, 'Largo Quattro Marzo 9');
  assert.equal(leading('Piazza 18 Dicembre 1').name, 'Piazza Diciotto Dicembre 1');
  for (const query of ['Via IV Marzo 9b', 'Largo IV Marzo 9a', 'Largo 4 Maggio 9b', 'Largo III Marzo 9b',
    'Largo 4 Marzo 9b Rivoli', 'Piazzetta IV Marzo 9b', 'Largo 4 Marzo 9b 10123 Torino']) {
    assert.deepEqual(osmAddressMatches(planQuery(query), torino), [], query);
  }
});

test('a late geocoder suggestion cannot replace a local landmark or an established street date with a business', async () => {
  const original = global.fetch;
  try {
    global.fetch = async input => Response.json({
      features: [{
        geometry: { type: 'Point', coordinates: [7.687, 45.0704] },
        properties: { type: 'house', osm_type: 'N', osm_id: 1112398, city: 'Torino', osm_key: 'amenity', osm_value: 'cafe',
          name: new URL(String(input)).searchParams.get('q') },
      }],
    });
    for (const [query, id] of [
      ['Duomo di Torino', 'osm:W:110679251'], ['Borgo Medievale', 'osm:N:3374712388'],
      ['Largo IV Marzo', 'osm:W:372496062'], ['Torino Largo 4 Marzo 9b', 'osm:N:4736084012'],
    ] as const) {
      const request = preparePlaceSearch(query, torino, 'local-and-online');
      const merged = await request.online!();
      assert.equal(request.local.places[0]?.id, id, query);
      assert.equal(merged.places[0]?.id, id, query);
      assert.ok(merged.places.some(place => place.id === 'osm:N:1112398'));
    }
  } finally { global.fetch = original; }
});
