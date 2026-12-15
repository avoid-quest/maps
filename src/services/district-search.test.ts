import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { distanceMeters, normalize } from './geo';
import { preparePlaceSearch, searchLocalPlaces, shouldSearchOnline } from './search';
import { LOCALITIES } from './search-language';
import type { Directory } from './street-index';

const center = { latitude: 45.0703, longitude: 7.6869 };
const away = { latitude: 45.46, longitude: 9.19 };

test('a district and its confirmed municipality stay local and do not list stores matching only the city', () => {
  const { areas } = require('../data/osm-streets.json') as Directory;
  let checked = 0;
  for (const district of LOCALITIES) {
    const row = areas.find(item => district.id === 'osm:node:' + item[3]);
    const city = row?.[7];
    if (!row || !city) continue;
    for (const query of [district.name + ' ' + city, city + ' ' + district.name, district.name + ' a ' + city,
      'quartiere ' + district.name + ' ' + city]) {
      const prepared = preparePlaceSearch(query, away, 'local-and-online');
      assert.equal(prepared.online, undefined, query);
      assert.equal(shouldSearchOnline(query), false, query);
      const { places, truncated } = prepared.local;
      assert.equal(truncated, false, query);
      assert.ok(places.length < 10, query);
      assert.ok(places.some(place => place.id === 'osm:N:' + row[3] || place.id === 'locality:' + district.id), query);
      assert.ok(places[0]?.kind === 'area' || places[0]?.category === 'park' || places[0]?.id.startsWith('rail:'), query);
      for (const place of places) assert.equal(place.distanceMeters, distanceMeters(away, place.coordinate), query);
      checked++;
    }
  }
  assert.equal(checked, 300);
});

test('the exact district still allows matching venues, rail stations and park sections', () => {
  for (const [query, category] of [
    ['Regio Parco Torino', 'pharmacy'], ['Borgo Dora Torino', 'restaurant'], ['Torino Cit Turin', 'butcher'],
    ['Torino Porta Palazzo', 'marketplace'], ['Città Giardino Torino', 'hotel'], ['Parco Dora Torino', 'park'],
  ] as const) {
    const places = searchLocalPlaces(query, center);
    assert.ok(places.some(place => place.category === category), query);
    assert.ok(!places.some(place => normalize(place.name) === 'torino'), query);
  }
  assert.equal(searchLocalPlaces('Torino Lingotto', center)[0]?.id, 'rail:torino-lingotto');
  assert.equal(searchLocalPlaces('Torino Cit Turin', center)[0]?.name, 'Cit Turin');
  assert.equal(searchLocalPlaces('quartiere Parco Dora Torino', center)[0]?.id, 'osm:N:6182638640');
  assert.equal(searchLocalPlaces('San Salvario Torino', center).length, 1);
  assert.equal(searchLocalPlaces('San Salvario Turin', center)[0]?.name, 'San Salvario');
  assert.equal(searchLocalPlaces('Eataly Lingotto', center)[0]?.name, 'Eataly');
  assert.equal(searchLocalPlaces('Farmacia San Salvario', center)[0]?.name, 'Farmacia San Salvario');
  assert.equal(searchLocalPlaces('Via San Secondo Torino', center)[0]?.kind, 'street');
  const bars = preparePlaceSearch('Bar Pozzo Strada Torino', center, 'local-and-online');
  assert.equal(bars.online, undefined);
  assert.ok(bars.local.places.length > 0);
  assert.deepEqual(bars.local.places, searchLocalPlaces('Bar Pozzo Strada', center));
  for (const query of ['San Salvario Moncalieri', 'San Salvario Milano', 'San Salvario Torino Centro Medico',
    'San Salvario Torin', 'Rough San Salvario', 'Eataly Lingotto Torino', 'Borgo Mercato Moncalieri']) {
    assert.equal(shouldSearchOnline(query), true, query);
  }
});

test('planning a district or prospective landmark never loads the main data files on the keystroke path', () => {
  const result = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { planQuery, shouldSearchOnline } from './search';
    assert.equal(shouldSearchOnline('San Salvario Torino'), false);
    assert.equal(shouldSearchOnline('San Salvario Milano'), true);
    assert.equal(planQuery('bar vicino al Museo Egizio').landmark?.title, 'museo egizio');
    for (const name of ['osm-streets', 'osm-streets.index', 'osm-civics', 'osm-pois', 'osm-pois.index', 'places.compact', 'places.index']) {
      assert.equal(require.cache[require.resolve('../data/' + name + '.json')], undefined, name);
    }
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
