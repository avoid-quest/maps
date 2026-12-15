import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { savedEndpoints } from '../features/planner/saved-endpoints';
import { positionNote } from '../features/places/place-detail-model';
import { includeSavedPlaces } from '../features/search/saved-matches';
import { disputedPin } from './branch-review';
import { distanceMeters } from './geo';
import { osmAddressMatches } from './osm-addresses';
import { placeCatalog } from './place-catalog';
import { createSearchHistory } from './search-history';
import { reviewSavedContacts } from './saved-contacts';
import { disputedEndpoint } from './saved-journey-check';
import { savedPlace } from './saved-place';
import { enrichMapPlace, planQuery, searchLocalResult } from './search';
import { townConflict } from './town-conflict';

const moncalieri = placeCatalog.materialize('overture:be5f4da5-a9ca-4b9b-bee6-6d1556182efb')!;
const castello = { latitude: 45.0703, longitude: 7.6869 };
const address = 'Corso Savona 69 Moncalieri';

test('a different town cannot contribute a false nearby result, contact, recent or legacy destination', async () => {
  const rows = placeCatalog.entries.filter(place => townConflict(place));
  assert.equal(rows.length, 52);
  const history = createSearchHistory();
  await history.initialize({ getItem: async () => null, setItem: async () => {}, removeItem: async () => {} });
  for (const row of rows) {
    const saved = savedPlace(placeCatalog.materialize(row.id))!;
    assert.ok(disputedPin(saved), saved.name);
    assert.match(positionNote(saved)!, /località/);
    assert.ok(positionNote(saved)?.includes(saved.address!));
    const original = disputedEndpoint(saved.name, saved.coordinate);
    assert.equal(original?.id, saved.id);
    assert.ok(reviewSavedContacts(original!, true).unavailable);
    await history.record({ kind: 'place', place: saved });
    await history.record({ kind: 'route', place: saved });
    assert.deepEqual(history.getSnapshot().entries, []);
    const mapped = { name: saved.name, coordinate: saved.coordinate, id: 'map:1', attributions: [], source: 'Map' };
    assert.notEqual(enrichMapPlace(mapped).id, saved.id);
    for (const query of [saved.name, saved.address!]) {
      const local = searchLocalResult(query, saved.coordinate);
      const result = includeSavedPlaces(local, [saved], planQuery(query), saved.coordinate);
      assert.ok(!result.places.some(place => place.id === saved.id), query);
    }
    assert.deepEqual(savedEndpoints({
      destination: mapped, origin: { ready: false, coordinate: castello, label: '' },
    }, [saved], []), []);
  }
  const pizza = rows.find(row => row.name === 'Metro Pizza')!;
  assert.ok(!searchLocalResult('ristoranti', pizza.coordinate).places.some(place => place.id === pizza.id));
  const shop = rows.find(row => row.address?.endsWith(', Turri'))!;
  const local = searchLocalResult(shop.name, shop.coordinate);
  assert.ok(local.places.some(place => place.id.startsWith('osm:') &&
    distanceMeters(place.coordinate, shop.coordinate) < 70), 'the independent grocery store is still reachable');
});

test('a repeated displaced retail pin cannot outrank the mapped civic or enter a nearby category', () => {
  const { places } = searchLocalResult(address, castello);
  assert.equal(places[0]?.id, 'osm:N:6835489146');
  assert.ok(distanceMeters(places[0]!.coordinate, moncalieri.coordinate) > 7700);
  assert.equal(places[1]?.id, 'osm:R:6936653');
  assert.ok(places.every(place => distanceMeters(places[0]!.coordinate, place.coordinate) < 60));
  const mall = searchLocalResult('Porte di Moncalieri', moncalieri.coordinate);
  assert.equal(mall.places[0]?.id, 'osm:R:6936653');
  assert.ok(mall.places[0]?.provenance?.some(source => source.record_id === 'relation/6936653'));
  const disputed = placeCatalog.entries.filter(p => p.address === moncalieri.address && distanceMeters(p.coordinate, moncalieri.coordinate) < 1);
  assert.equal(disputed.length, 6);
  for (const venue of disputed) {
    assert.ok(disputedPin(venue));
    const tapped = { id: 'map:1', name: venue.name, coordinate: venue.coordinate, attributions: [], source: 'Map' };
    assert.deepEqual(enrichMapPlace(tapped), tapped);
    for (const text of [venue.name, 'negozi', 'sushi']) {
      assert.ok(!searchLocalResult(text, venue.coordinate).places.some(p => p.id === venue.id), text);
    }
  }
});

test('old saves keep their coordinates and civic warning but cannot reinsert a conflicting pin', () => {
  const saved = savedPlace(moncalieri)!;
  assert.ok(disputedPin(saved));
  assert.deepEqual(saved.coordinate, moncalieri.coordinate);
  assert.deepEqual(saved.provenance, moncalieri.provenance);
  assert.match(positionNote(saved)!, /Corso Savona 69/i);
  const local = searchLocalResult(address, castello);
  assert.equal(includeSavedPlaces(local, [saved], planQuery(address), castello), local);
  assert.deepEqual(savedEndpoints({
    destination: local.places[0]!, origin: { ready: false, coordinate: castello, label: '' },
  }, [saved], []), []);
});

test('only an exact street, municipality and number on an independent point or entrance can conflict', () => {
  const candidate = (address: string) => disputedPin({ ...moncalieri, address });
  assert.equal(candidate('C.so Savona, 69, 10024 Moncalieri (TO)'), true);
  assert.equal(candidate('Corso Savona 69'), false);
  assert.equal(candidate('Corso Savona 69, Torino'), false);
  assert.equal(candidate('Corso Savona 69/Z, Moncalieri'), false);
  assert.equal(candidate('Corso Savona 690, Moncalieri'), false);
  assert.equal(candidate('Corso Savon 69, Moncalieri'), false);
  assert.equal(candidate('Via Savona 69, Moncalieri'), false);
  assert.equal(candidate('Corso Savona 69, 10121 Moncalieri'), false);
  assert.equal(disputedPin({ ...moncalieri, id: 'point:45,7' }), false);
  assert.equal(disputedPin({ ...moncalieri, coordinate: { latitude: 44.98356, longitude: 7.70532 } }), false);
  assert.equal(disputedPin({ ...moncalieri, coordinate: undefined }), false);
  assert.equal(candidate('Via Crea 10, Grugliasco'), false, 'a distant shopping centre alone is not a mapped house number');
  assert.equal(candidate('Corso Casale 10, Torino'), true);
  assert.equal(candidate('Via Roma 96, Torino'), true);
});

test('every excluded civic match is independently supported by a mapped point or entrance', () => {
  // A different release bypasses the separately reviewed Bertola duplicate.
  const excluded = placeCatalog.entries.filter(p => disputedPin(p, 'unreviewed'));
  assert.equal(excluded.length, 70);
  for (const venue of excluded) {
    const matches = osmAddressMatches(planQuery(venue.address!), venue.coordinate);
    const civic = matches.find(hit => hit.place.kind === 'address' && hit.rank === 13);
    assert.ok(civic, venue.name);
    assert.match(String(civic.place.provenance?.[0]?.resource), /^(point|entrance)$/, venue.name);
    assert.ok(distanceMeters(venue.coordinate, civic.place.coordinate) > 1000, venue.name);
    assert.equal(disputedPin({ ...venue, coordinate: civic.place.coordinate }), false, venue.name);
  }
});

test('checking a saved place does not import the full street or civic databases', () => {
  const probe = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { disputedPin } from './branch-review';
    import { loadedPacks } from './data-packs';
    const loaded = name => loadedPacks().includes(name);
    assert.ok(!loaded('osm-civic-checks.index'));
    const pin = { id: 'overture:fixture', coordinate: { latitude: 45.052574, longitude: 7.68998 } };
    assert.equal(disputedPin({ ...pin, address: 'Corso Savona' }), false);
    assert.ok(!loaded('osm-civic-checks.index'));
    assert.equal(disputedPin({ ...pin, address: 'Corso Savona 69, Moncalieri' }), true);
    assert.ok(loaded('osm-civic-checks.index'));
    for (const name of ['osm-streets', 'osm-streets.index', 'osm-civics', 'osm-pois', 'places.compact', 'places.index']) {
      assert.ok(!loaded(name), name);
    }
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});
