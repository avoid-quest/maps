import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceMeters } from './geo';
import { osmVenues } from './osm-venues';
import { readIndex } from './place-index';
import { preparePlaceSearch, searchLocalPlaces } from './search';

const castello = { latitude: 45.0703, longitude: 7.6869 };
const away = { latitude: 45.46, longitude: 9.19 };

test('a park that is also a district leads with its mapped sections, with one district result', () => {
  for (const center of [castello, away]) {
    for (const query of ['Parco Dora', 'Parco Dora Torino', 'Torino Parco Dora', 'Parco Dora a Torino']) {
      const prepared = preparePlaceSearch(query, center, 'local-and-online');
      if (query === 'Parco Dora') assert.equal(prepared.online, undefined);
      const places = prepared.local.places;
      const parks = places.slice(0, 4);
      assert.deepEqual(new Set(parks.map(place => place.id)), new Set([
        'osm:W:758075564', 'osm:W:123548922', 'osm:W:123548656', 'osm:W:121211619',
      ]), query);
      for (const park of parks) {
        assert.equal(park.category, 'park');
        assert.match(park.name, /^Parco Dora \(area /);
        assert.equal(park.distanceMeters, distanceMeters(center, park.coordinate));
        assert.ok(park.provenance?.length);
        assert.ok(park.dataUpdatedAt);
      }
      assert.equal(places.filter(place => place.id.endsWith(':6182638640')).length, 1, query);
    }
  }
  assert.equal(searchLocalPlaces('Parco Dora Vitali', castello)[0]?.id, 'osm:W:123548656');
  assert.equal(searchLocalPlaces('Quartiere Parco Dora', castello)[0]?.id, 'osm:N:6182638640');
  assert.equal(searchLocalPlaces('Parco Dora (Spina 3)', castello)[0]?.kind, 'area');
  assert.equal(searchLocalPlaces('Regio Parco', castello)[0]?.kind, 'area');
  assert.ok(!searchLocalPlaces('Parco Dora Milano', castello).some(place => place.category === 'park'));
});

test('park names with a street or a published square alias accept a municipality on either side', () => {
  const index = readIndex().find(source => source.catalog === osmVenues())!;
  for (const row of index.taxonomy.park!) {
    const park = index.catalog.at(row);
    if (!/^(?:parco|giardino) .*\b(?:via|corso|piazza|strada)\b/i.test(park.name) || park.address !== 'Torino') continue;
    for (const query of [park.name + ' Torino', 'Torino ' + park.name]) {
      const result = searchLocalPlaces(query, away)[0];
      assert.equal(result?.category, 'park', query);
      assert.equal(result.name, park.name, query);
      assert.equal(result.address, 'Torino', query);
    }
  }
  assert.equal(searchLocalPlaces('Piazza d’Armi Torino', castello)[0]?.id, 'osm:R:15525019');
  assert.equal(searchLocalPlaces('Giardino di Via Tolmino Milano', castello).length, 0);
  assert.equal(searchLocalPlaces('Via Roma 12', castello)[0]?.kind, 'address');
  assert.equal(searchLocalPlaces('Piazza Castello Torino', castello)[0]?.category, 'square');
});

test('a nearby park can be found by its short name without repeating point labels over the park area', () => {
  for (const query of ['Valentino', 'Parco Valentino', 'Parco del Valentino', 'Parco Valentino Torino']) {
    const places = searchLocalPlaces(query, castello);
    assert.equal(places[0]?.id, 'osm:W:549096612', query);
    assert.equal(places.filter(place => place.name === 'Parco del Valentino').length, 1);
  }
  assert.equal(searchLocalPlaces('Tesoriera', castello)[0]?.id, 'osm:W:36854185');
  assert.equal(searchLocalPlaces('Parco Valentino Mazzola', castello)[0]?.id, 'osm:W:36864736');
  assert.equal(searchLocalPlaces('Castello', castello)[0]?.name, 'Piazza Castello');
  assert.equal(searchLocalPlaces('Parco Ruffini', castello)[0]?.id, 'osm:W:37524337');
  assert.equal(searchLocalPlaces('Parco della Rimembranza Chieri', castello)[0]?.address, 'Chieri');
  assert.equal(searchLocalPlaces('Parco della Rimembranza Torino', castello)[0]?.address, 'Torino');
  assert.equal(searchLocalPlaces('Parco Sempione Milano', castello).length, 0);
  for (const [query, category] of [['parco giochi Lingotto', 'playground'], ['centro commerciale Parco Dora', 'mall']] as const) {
    const result = preparePlaceSearch(query, away, 'local-and-online');
    assert.equal(result.online, undefined);
    assert.equal(result.local.places[0]?.category, category);
  }
});
