import assert from 'node:assert/strict';
import test from 'node:test';
import { searchRows, withBoardingPoints } from '../features/search/search-rows';
import { osmVenues } from './osm-venues';
import { readIndex } from './place-index';
import { preparePlaceSearch, searchLocalPlaces } from './search';
import { fixtureSearch as searchTransit } from './transit-search.test-support';

const center = { latitude: 45.072, longitude: 7.684 };

test('a square has one stable destination for shorthand, initials and city-qualified searches', () => {
  for (const query of ['Castello', 'P.za Castello', 'Piazza Castello', 'Torino Piazza Castello', 'Piazza Castello Torino', 'Castello Torino']) {
    const places = searchLocalPlaces(query, center);
    const square = places[0]!;
    assert.equal(square.id, 'osm:W:1008214981', query);
    assert.equal(square.category, 'square');
    assert.equal(square.provenance?.[0]?.record_id, 'way/1008214981');
    assert.ok(square.dataUpdatedAt);
    assert.ok(!places.some(place => place.kind === 'street' && place.name === square.name && place.address === square.address));
  }
  for (const [query, name] of [
    ['Statuto', 'Piazza Statuto'], ['San Giovanni', 'Piazza San Giovanni'], ['San Carlo', 'Piazza San Carlo'],
    ['Repubblica', 'Piazza della Repubblica'], ['Piazza CLN Torino', 'Piazza C.L.N.'], ['Piazza Carlina Torino', 'Piazza Carlo Emanuele II'],
    ['Vittorio Veneto', 'Piazza Vittorio Veneto'], ['Carlo Felice', 'Piazza Carlo Felice'], ['Solferino', 'Piazza Solferino'],
    ['Mole', 'Mole Antonelliana'], ['Reggia', 'Reggia di Venaria'],
  ] as const) {
    const first = searchLocalPlaces(query, center)[0]!;
    assert.equal(first.name, name, query);
    assert.equal(first.address, query === 'Reggia' ? 'Venaria Reale' : 'Torino', query);
  }
});

test('every mapped piazza leads at its own location, including a municipality where known', () => {
  const index = readIndex().find(source => source.catalog === osmVenues())!;
  const rows = [...index.taxonomy.square!, ...index.taxonomy.attraction!];
  for (const row of rows) {
    const place = index.catalog.at(row);
    if (!/^piazz(?:a|etta|ale) /i.test(place.name)) continue;
    for (const query of [place.name, place.address && place.name + ' ' + place.address]) {
      if (!query) continue;
      const top = searchLocalPlaces(query, place.coordinate)[0];
      assert.equal(top?.id, place.id, query);
      assert.equal(top?.kind, 'place', query);
    }
  }
});

test('street numbers, other towns and independently named businesses keep their own results', () => {
  const local = (query: string) => searchLocalPlaces(query, center);
  assert.equal(local('Piazza Castello 139')[0]?.kind, 'address');
  assert.equal(local('Piazza Castello 139')[0]?.name, 'Piazza Castello 139');
  assert.deepEqual(local('Piazza Castello Milano'), []);
  assert.ok(local('Piazza Castello').some(place => place.category === 'parking'));
  assert.ok(local('Piazza della Repubblica').some(place => place.address === 'Venaria Reale'));
  assert.equal(local('Piazza Cavour')[0]?.address, 'Torino');
  assert.equal(local('Castello di Rivoli')[0]?.category, 'castle');
  assert.equal(local('MediaWorld Torino Castello Smart')[0]?.name, 'MediaWorld Torino Castello Smart');
  assert.equal(local('Porta Nuova')[0]?.id, 'rail:torino-porta-nuova');
  const hamlet = local('San Giovanni').find(place => place.category === 'hamlet')!;
  assert.equal(searchLocalPlaces('San Giovanni', hamlet.coordinate)[0]?.id, hamlet.id);
});

test('a late geocoder response keeps the nearby square and actionable boards in view', async () => {
  const original = global.fetch;
  try {
    global.fetch = async () => Response.json({
      features: [
        ['hamlet', 'Usseglio', 7.162, 45.223], ['village', 'Roppolo', 8.066, 45.418],
        ['hamlet', 'Conzano', 8.456, 45.02], ['platform', 'Torino', 7.68555, 45.07040],
      ].map(([value, city, x, y], i) => ({
        geometry: { type: 'Point', coordinates: [x, y] },
        properties: { type: value === 'platform' ? 'house' : 'locality', osm_type: 'N', osm_id: 111000 + i,
          osm_key: value === 'platform' ? 'public_transport' : 'place', osm_value: value, name: 'Castello', city },
      })),
    });
    const request = preparePlaceSearch('Castello', center, 'local-and-online');
    const transit = searchTransit('Castello', center);
    const combined = await request.online!();
    assert.ok(combined.places.some(place => place.category === 'hamlet'), 'other towns remain available');
    for (const result of [request.local, combined]) {
      const { places } = withBoardingPoints(result, transit);
      const rows = searchRows(places, transit, 'Castello').filter(row => row.kind !== 'section');
      assert.equal(places[0]?.id, 'osm:W:1008214981');
      assert.ok(!places.some(place => place.category === 'platform'));
      assert.equal(rows[1]?.kind, 'stop');
      assert.equal(rows[1]?.stop.code, '472');
    }
  } finally { global.fetch = original; }
});
