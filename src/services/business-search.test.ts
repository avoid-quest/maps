import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize } from './geo';
import { planQuery, preparePlaceSearch, searchLocalPlaces } from './search';
import { fixtureSearch as searchTransit } from './transit-search.test-support';
import { searchRows } from '../features/search/search-rows';

const center = { latitude: 45.0703, longitude: 7.6869 };
const away = { latitude: 45.46, longitude: 9.19 };

test('short business names share the local picker with route codes without making them online queries', () => {
  for (const [q, name] of [['u2', 'U2'], ['Q8', 'Q8'], ['Linea Bagno', 'Linea Bagno']] as const) {
    const { local, online } = preparePlaceSearch(q, center, 'local-and-online');
    assert.equal(online, undefined, q);
    const titles = local.places.map(place => place.name);
    assert.ok(titles.length && titles.every(title => title === name || title === name + ' Supermercato'), q);
    assert.ok(local.places.every((place, i) => i === 0 || place.distanceMeters! >= local.places[i - 1]!.distanceMeters!));
  }
  const stop778 = { id: 'gtt:778', code: '778', name: 'PROVA', coordinate: center, lines: ['10'] };
  const both = searchRows(searchLocalPlaces('778', center), { code: stop778, line: null, named: [], explicit: false }, '778');
  const results = both.filter(row => row.kind !== 'section');
  assert.equal(results[0]?.kind, 'stop');
  assert.ok(results.some(row => row.kind === 'place' && row.place.name === '778'));
  for (const q of ['M1', '472', 'linea 4', 'fermata 778', '13+', '58/']) {
    const search = preparePlaceSearch(q, center, 'local-and-online');
    assert.deepEqual(search.local.places, [], q);
    assert.equal(search.online, undefined, q);
  }
});

test('the accent distinguishes a supermarket name from a street market, also when the map moves', () => {
  for (const q of ['Mercatò', 'MERCATÒ', 'Mercato\u0300', 'Mercatò market', 'supermercato Mercatò', 'Mercatò vicino a me', 'Mercatò Torino']) {
    const { local, online } = preparePlaceSearch(q, center, 'local-and-online');
    assert.equal(online, undefined, q);
    assert.ok(local.places.length && local.places.every(place => normalize(place.name).startsWith('mercato') && place.category !== 'marketplace'), q);
    assert.ok(!local.warnings.some(warning => warning.includes('anche negozi')), q);
  }
  assert.equal(planQuery('Mercatò Torino').areaQuery, 'Mercatò');
  assert.equal(planQuery('mercato Torino').areaQuery, 'mercato');
  assert.equal(searchLocalPlaces('Mercato', center)[0]?.category, 'marketplace');
  assert.equal(searchLocalPlaces('Mercatò', away).length, 0);
});

test('a literal shop name can begin with a transport word without making a geocoder request', () => {
  for (const q of ['Stop Pizza', 'Stop Pizza Torino', 'Stop Pizza vicino a me', 'Stop & Go', 'Linea 451', 'Metro Caffè',
    'Fermata Carducci', 'Linea auto e moto']) {
    const result = preparePlaceSearch(q, center, 'local-and-online');
    assert.equal(result.online, undefined, q);
    const title = normalize(q).replace(/ (?:torino|vicino a me)$/, '');
    assert.ok(result.local.places.length && result.local.places.every(place => normalize(place.name) === title), q);
  }
  for (const q of ['Stop Pizza vicino a me', 'Stop Pizza in zona']) {
    assert.deepEqual(preparePlaceSearch(q, away, 'local-and-online').local.places, []);
  }
  for (const q of ['stop 472', 'fermata castello', 'metro marconi', 'linea 4', 'Stop Pizza Moncalieri']) {
    const result = preparePlaceSearch(q, center, 'local-and-online');
    assert.equal(result.online, undefined, q);
    assert.deepEqual(result.local.places, [], q);
  }
  // A bare transport word or a line number can also be a complete shop title.
  for (const q of ['Linea', 'Gtt', 'Binario 27', 'Line Ottica', 'Metro']) {
    const result = preparePlaceSearch(q, center, 'local-and-online');
    assert.equal(result.online, undefined, q);
    assert.equal(result.local.places[0]?.name, q, q);
    assert.ok(result.local.places.every(place => normalize(place.name) === normalize(q)), q);
  }
  const metro = searchRows(searchLocalPlaces('metro', center), searchTransit('metro', center), 'metro');
  const first = metro.find(row => row.kind !== 'section');
  assert.equal(first?.kind, 'stop', 'the M1 line leads, the shop follows');
  assert.ok(metro.some(row => row.kind === 'place' && row.place.name === 'Metro'));
});

test('business names survive incomplete city names, civic suffixes, and street abbreviations', () => {
  for (const [q, title] of [
    ['Caffè Villar', 'Caffé Villar'], ['Caffè Villar a Torino', 'Caffé Villar'],
    ['Torino Caffè Villar', 'Caffé Villar'], ['Bar Aurora Torino', 'Bar Aurora'],
    ['Farmacia San Salvario Torino', 'Farmacia San Salvario'],
    ['100 E Lode Cafè', '100 E Lode Cafè'], ['MD S.p.A.', 'MD S.p.A.'],
  ] as const) {
    assert.equal(normalize(searchLocalPlaces(q, center)[0]?.name ?? ''), normalize(title), q);
  }
  assert.equal(preparePlaceSearch('Caffè Villar', center, 'local-and-online').online, undefined);
  assert.equal(planQuery('caffè a Villarbasse').locality?.locality.name, 'Villarbasse');
  assert.ok(searchLocalPlaces('caffè a Villarbasse', center).every(place => place.name !== 'Caffé Villar'));
  assert.ok(searchLocalPlaces('Caffè Villar Collegno', center).every(place => place.name !== 'Caffé Villar'));
});

test('a complete business title wins over reading one of its words as a town or district', () => {
  // Pharmacies are often named after an owner whose surname is also a comune.
  for (const title of ['Farmacia Cosenza', 'Farmacia Montanaro', 'Farmacia Novara', 'Re Kebab', 'Caffè di Roma',
    'Salerno Caffè', 'Gelato di Cascina']) {
    const search = preparePlaceSearch(title, center, 'local-and-online');
    assert.equal(normalize(search.local.places[0]?.name ?? ''), normalize(title), title);
    assert.equal(search.local.places[0]?.distanceMeters! < 8000, true, title);
    assert.equal(planQuery(title).locality?.locality.id.startsWith('geonames:'), true, title);
  }
  // Inside a mapped district the title leads that area's list, whatever its own category.
  for (const [title, district] of [['Bar Crocetta', 'Crocetta'], ['Farmacia Lingotto', 'Lingotto'],
    ['Farmacia San Donato', 'San Donato']] as const) {
    assert.equal(planQuery(title).locality?.locality.name, district, title);
    const places = searchLocalPlaces(title, center);
    assert.equal(normalize(places[0]?.name ?? ''), normalize(title), title);
    assert.ok(places.length > 10, title);
  }
  // A linking word keeps the area. A category beyond the bundled data gets a coverage
  // answer and is never sent to the geocoder.
  for (const query of ['farmacia a Cosenza', 'kebab a Re', 'caffè a Roma']) {
    const search = preparePlaceSearch(query, center, 'local-and-online');
    assert.deepEqual(search.local.places, [], query);
    assert.equal(search.online, undefined, query);
    assert.equal(search.local.coverage?.extent, 'outside', query);
  }
  const chieri = searchLocalPlaces('pizzeria Chieri', center);
  assert.ok(chieri.length && chieri.every(place => /Chieri$/.test(place.address ?? '')));
});
