import assert from 'node:assert/strict';
import test from 'node:test';
import { normalize } from '../../services/geo';
import { osmVenues } from '../../services/osm-venues';
import { savedPlace } from '../../services/saved-place';
import { deduplicatePlaces, preparePlaceSearch, searchLocalPlaces } from '../../services/search';
import { facilityAccess, facilityDirection, facilityFee, facilityNote } from './amenities';

const center = { latitude: 45.0703, longitude: 7.6869 };
const nearby = (query: string) => searchLocalPlaces(query, center);

test('public facilities remain distinct and selectable even without a business name', () => {
  for (const [query, category, within] of [
    ['bagno pubblico', 'toilets', 300], ['acqua potabile', 'drinking_water', 160],
    ['colonnina', 'charging_station', 50], ['bancomat', 'atm', 250],
    ['posteggio taxi', 'taxi', 25], ['stazione di servizio', 'fuel', 800],
  ] as const) {
    const { online, local } = preparePlaceSearch(query, center, 'local-and-online');
    assert.equal(online, undefined, query);
    assert.ok(local.places.length > 10 && local.places.every(place => place.category === category), query);
    assert.ok(local.places[0]!.distanceMeters! < within, query);
    assert.equal(new Set(local.places.map(place => place.id)).size, local.places.length);
    assert.ok(local.places.every(place => place.name.trim() && place.provenance?.some(row => row.resource === 'amenity:' + category)));
  }
  assert.deepEqual(nearby('distributore di benzina'), nearby('benzinaio'));
  assert.deepEqual(nearby('bagno pubblico'), nearby('wc'));
  const toilet = nearby('wc')[0]!;
  assert.equal(toilet.id, 'osm:N:2406157465');
  assert.equal(facilityFee(toilet), 'A pagamento');
  assert.ok(facilityAccess(toilet));
  assert.deepEqual(savedPlace(JSON.parse(JSON.stringify(toilet)))!.amenity, toilet.amenity);
  assert.deepEqual(savedPlace({ ...toilet, amenity: { access: false, fee: 0, location: 'unknown' } })?.amenity, undefined);
  const same = { ...toilet, id: 'another' };
  assert.deepEqual(deduplicatePlaces([toilet, same, same]).map(place => place.id), [toilet.id, same.id]);
  assert.ok(!nearby("Servizi igienici Torino").some(place => !normalize(place.name)));
});

test('unknown fees stay unknown and bearings respect location accuracy and their reference', () => {
  const [free, unknown] = nearby('fontanelle');
  assert.equal(facilityFee(free!), 'Gratis');
  assert.equal(facilityFee(unknown!), undefined);
  assert.match(facilityNote(unknown!)!, /OpenStreetMap/);
  const north = { ...unknown!, coordinate: { ...center, latitude: center.latitude + 0.001 } };
  assert.equal(facilityDirection(north, { kind: 'search', coordinate: center }, 111), 'Nord');
  assert.equal(facilityDirection(north, { kind: 'device', coordinate: center, accuracy: 80 }, 111), undefined);
  assert.equal(facilityDirection(north, { kind: 'device', coordinate: center, accuracy: 8 }, 111), 'Nord');
  assert.equal(facilityDirection(north, { kind: 'map', coordinate: north.coordinate }, 0), undefined);
  assert.equal(facilityDirection(north, { kind: 'map', coordinate: { ...center, latitude: center.latitude + 0.002 } }, 111), 'Sud');
});

test('OSM facilities explicitly tagged dispensing=no do not claim a prescription service', () => {
  const entries = osmVenues().entries.filter(row => row.amenity?.dispensing === 'no');
  assert.equal(entries.length, 33);
  for (const row of entries) {
    assert.equal(row.category, 'non_dispensing');
    const full = osmVenues().materialize(row.id)!;
    assert.equal(full.provenance[0]?.resource, 'amenity:pharmacy');
    assert.equal(savedPlace(full)?.amenity?.dispensing, 'no');
  }
});
