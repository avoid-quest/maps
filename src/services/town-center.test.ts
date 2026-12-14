import assert from 'node:assert/strict';
import test from 'node:test';
import { searchCities } from '../data/osm-manifest.json';
import { planQuery, preparePlaceSearch, searchLocalPlaces, shouldSearchOnline } from './search';
import type { Directory } from './street-index';

const away = { latitude: 45.46, longitude: 9.19 };
const castello = { latitude: 45.0703, longitude: 7.6869 };

test('town centre queries use a named Centro node or clearly identify the municipal fallback', () => {
  const { areas } = require('../data/osm-streets.json') as Directory;
  for (const [town, , , id] of searchCities as [string, string, string[] | null, number, number, number][]) {
    const district = areas.find(row => row[0] === 'Centro' && row[7] === town);
    for (const query of ['centro ' + town, town + ' centro', 'centro storico di ' + town, town + ' centro storico']) {
      const prepared = preparePlaceSearch(query, away, 'local-and-online');
      assert.equal(prepared.online, undefined, query);
      const { places, warnings, truncated } = prepared.local;
      const place = places[0]!;
      assert.equal(place?.id, 'osm:N:' + (district?.[3] ?? id), query);
      assert.equal(place.kind, 'area', query);
      assert.equal(place.name, district ? 'Centro' : town);
      assert.ok(place.provenance?.length, query);
      assert.ok(place.dataUpdatedAt, query);
      assert.equal(truncated, false);
      if (district) {
        assert.equal(place.address, town);
        assert.deepEqual(warnings, []);
      } else {
        assert.match(warnings.join(' '), /centro/i);
        assert.ok(warnings.join(' ').includes(town), query);
      }
    }
  }
});

test('common central-area word order stays local, including opening requests and retargeting', () => {
  for (const city of ['Torino', 'Rivoli', 'San Mauro Torinese', 'Rivalta di Torino']) {
    for (const category of ['ristoranti', 'farmacie di turno']) {
      const baseline = preparePlaceSearch(category + ' a ' + city, away, 'local-only').local;
      for (const words of ['centro ' + city, 'in centro ' + city, 'centro storico di ' + city, city + ' centro storico',
        'in centro storico a ' + city, 'vicino al centro di ' + city]) {
        const query = category + ' ' + words;
        const prepared = preparePlaceSearch(query, away, 'local-and-online');
        assert.equal(prepared.online, undefined, query);
        assert.equal(planQuery(query).areaQuery, category, query);
        assert.deepEqual(prepared.local.places, baseline.places, query);
        assert.deepEqual(prepared.local.warnings, baseline.warnings, query);
      }
    }
  }
});

test('a known city centre outside the street directory uses the municipal point with a warning', () => {
  for (const [query, name] of [
    ['centro storico Milano', 'Milano'], ['centro storico Roma', 'Roma'], ['Roma centro', 'Roma'],
    ['Milano centro storico', 'Milano'], ['centro di Reggio Emilia', "Reggio nell'Emilia"],
  ] as const) {
    const prepared = preparePlaceSearch(query, castello, 'local-and-online');
    assert.equal(prepared.online, undefined, query);
    const { places, warnings, source } = prepared.local;
    assert.equal(places.length, 1, query);
    assert.equal(places[0]?.name, name, query);
    assert.equal(places[0]?.kind, 'area', query);
    assert.match(source, /GeoNames/);
    assert.match(warnings.join(' '), /centro esatto/);
  }
});

test('centro in a brand or district keeps its meaning, and unknown cities can still be geocoded', () => {
  const first = (query: string) => searchLocalPlaces(query, castello)[0];
  assert.equal(first('Centro Storico Fiat Torino')?.category, 'museum');
  assert.match(first('Benetton centro storico Moncalieri')!.name, /Benetton/);
  assert.equal(first('Torino centro commerciale')?.category, 'shopping_mall');
  assert.equal(first('Torino Centro Europa')?.name, 'Centro Europa');
  assert.equal(planQuery('ristoranti Centro Europa').locality?.locality.name, 'Centro Europa');
  assert.ok(searchLocalPlaces('centro di Torino', castello).some(place => place.name === 'Centro Di Torino'));
  for (const query of ['centro storico Madrid', 'centro storico Parigi', 'centro sportivo Chieri',
    'Centro Medico Torino', 'Centro Storico Fiat', 'centro storico Torin']) assert.ok(shouldSearchOnline(query), query);
});
