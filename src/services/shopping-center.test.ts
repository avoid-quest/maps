import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceMeters, normalize } from './geo';
import { deduplicatePlaces, planQuery, preparePlaceSearch, shouldSearchOnline } from './search';

const castello = { latitude: 45.0703, longitude: 7.6869 };
const away = { latitude: 45.46, longitude: 9.19 };

test('shopping centre discovery is local and does not send people to car parks or tenants', () => {
  for (const query of ['centro commerciale', 'centri commerciali', 'centri commerciali a Torino',
    'centri commerciali vicino a me', 'centro commerciale in zona', 'shopping center', 'shopping mall', 'Torino centro commerciale']) {
    const search = preparePlaceSearch(query, castello, 'local-and-online');
    assert.equal(search.online, undefined, query);
    assert.equal(search.local.coverage.radiusMeters, 5000, query);
    assert.ok(search.local.places.length >= 4, query);
    const centers = search.local.places;
    for (const [i, place] of centers.entries()) {
      assert.ok(place.category === 'mall' || place.category === 'shopping_mall', place.name);
      assert.doesNotMatch(place.name, /carrefour|marcopolo|popup store/i);
      assert.ok(place.provenance?.length, place.name);
      assert.ok(centers.slice(0, i).every(other => normalize(other.name) !== normalize(place.name)
        || distanceMeters(other.coordinate, place.coordinate) > 160), place.name);
    }
  }
  assert.equal(preparePlaceSearch('centri commerciali', away, 'local-only').local.coverage.extent, 'outside');
  const hours = preparePlaceSearch('centri commerciali aperti ora a Torino', away, 'local-and-online');
  assert.match(hours.local.warnings.join(' '), /Nessun filtro per orario/);
  assert.equal(planQuery('centro commerciale vicino a me').nearMe, true);
  const town = preparePlaceSearch('centri commerciali a Grugliasco', away, 'local-and-online');
  assert.equal(town.online, undefined);
  assert.ok(town.local.places.some(place => place.name === 'Shopville Le Gru'));
  assert.ok(town.local.places.every(place => place.address?.endsWith('Grugliasco')));
  const station = preparePlaceSearch('centri commerciali Porta Nuova', away, 'local-and-online');
  assert.equal(station.local.coverage.radiusMeters, 1000);
  assert.equal(station.online, undefined);
});

test('a named shopping centre or its published alias leads stores mentioning it in their address', () => {
  for (const [name, expected] of [
    ['Le Gru', 'Shopville Le Gru'], ['Le Gru Grugliasco', 'Shopville Le Gru'], ['Piazza Paradiso', 'Piazza Paradiso'],
    ['Piazza Paradiso Collegno', 'Piazza Paradiso'], ['Area12', 'Centro Commerciale Area 12'],
    ['Area 12', 'Centro Commerciale Area 12'], ['Torino Outlet Village', 'Torino Outlet Village'],
    ['Lingotto', 'Centro Commerciale Lingotto'], ['Officine S', 'Officine S'], ['Le Vallette', 'Centro Commerciale Le Vallette'],
    ['Settimo Cielo Retail Park', 'Settimo Cielo Retail Park'], ['45 Nord', '45° Nord'], ['I Viali', 'I Viali'],
    ['Millecity', 'Millecity'], ['Porte di Torino', 'Porte di Torino'], ['Parco Dora', 'Parco commerciale Dora'],
    ['Lingotto Torino', 'Centro Commerciale Lingotto'], ['To Dream', 'To Dream Urban District'],
  ] as const) {
    const first = preparePlaceSearch('centro commerciale ' + name, away, 'local-only').local.places[0];
    assert.equal(first?.name, expected, name);
    assert.ok(first.category === 'mall' || first.category === 'shopping_mall');
    assert.ok(first.provenance?.length, name);
  }
  const store = preparePlaceSearch('centro commerciale Porte di Moncalieri', castello, 'local-only').local.places[0];
  assert.equal(store?.id, 'osm:R:6936653');
  assert.equal(store.category, 'supermarket', 'the source category is not overwritten by the query');
  assert.equal(preparePlaceSearch('Area 12', castello, 'local-only').local.places[0]?.category, 'mall');
  assert.equal(preparePlaceSearch('Area12', castello, 'local-only').local.places[0]?.category, 'mall');
  assert.equal(preparePlaceSearch('Mondojuve', castello, 'local-only').local.places[0]?.category, 'mall');
  assert.equal(preparePlaceSearch('centro commerciale 8 Gallery', castello, 'local-only').local.places[0]?.category, 'attraction');
  assert.equal(preparePlaceSearch('Conad', castello, 'local-only').local.places[0]?.category, 'grocery_store');
  assert.equal(preparePlaceSearch('Via Roma 12', castello, 'local-only').local.places[0]?.kind, 'address');
  for (const query of ['Le Gru', 'C.C. Le Gru', 'CC Le Gru', 'centro commerciale Le G']) {
    assert.equal(preparePlaceSearch(query, castello, 'local-only').local.places[0]?.id, 'osm:W:39541433', query);
  }
  assert.ok(shouldSearchOnline('Centro commerciale Roma Est'));
  assert.ok(shouldSearchOnline('Centro commerciale Le Gru Milano'));
  assert.equal(preparePlaceSearch('Centro commerciale Le Gru Milano', castello, 'local-only').local.places.length, 0);
});

test('a later geocoder suggestion cannot put a tenant ahead of an exact shopping centre alias', async () => {
  const original = global.fetch;
  try {
    global.fetch = async () => Response.json({ features: [{
      geometry: { type: 'Point', coordinates: [castello.longitude, castello.latitude] },
      properties: { type: 'house', osm_type: 'N', osm_id: 111507, osm_key: 'shop', osm_value: 'clothes',
        name: 'Centro commerciale Le Gru', city: 'Grugliasco' },
    }] });
    const prepared = preparePlaceSearch('Centro commerciale Le Gru', castello, 'local-and-online');
    const remote = await prepared.online!();
    assert.equal(remote.places[0]?.id, 'osm:W:39541433');
    assert.ok(remote.places.some(place => place.id === 'osm:N:111507'));
  } finally { global.fetch = original; }
});

test('separate parts of a centre never supply contact details to another pin or hide an adjacent branch', () => {
  const first = { id: 'a', name: 'Centro commerciale Esempio', address: 'Via Po 1, Torino',
    category: 'mall', coordinate: castello, source: 'Test', attributions: ['Test'] };
  const other = { ...first, id: 'b', category: 'shopping_mall', phone: '011123456',
    coordinate: { ...castello, latitude: castello.latitude + 0.001 } };
  assert.deepEqual(deduplicatePlaces([first, other]), [first]);
  assert.equal(deduplicatePlaces([first, { ...other, address: 'Via Po 3, Torino' }]).length, 2);
  assert.equal(deduplicatePlaces([first, { ...other, category: 'clothes' }]).length, 2);
});
