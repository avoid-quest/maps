import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceMeters } from './geo';
import { planQuery, preparePlaceSearch, searchLocalPlaces } from './search';

const center = { latitude: 45.0703, longitude: 7.6869 };
const away = { latitude: 45.46, longitude: 9.19 };

test('a named hospital wins over a district with the same name, even if the map is elsewhere', () => {
  for (const [title, name, id] of [
    ['Ospedale Regina Margherita', 'Ospedale Infantile Regina Margherita', 'osm:W:1196653949'],
    ['Ospedale Sant’Anna', "Ospedale Ginecologico-Ostetrico Sant'Anna", 'osm:W:305681074'],
    ['Ospedale Sant Anna', "Ospedale Ginecologico-Ostetrico Sant'Anna", 'osm:W:305681074'],
    ['Ospedale Santanna', "Ospedale Ginecologico-Ostetrico Sant'Anna", 'osm:W:305681074'],
  ] as const) {
    for (const query of [title, title + ' Torino', 'Torino ' + title, title + ' a Torino']) {
      const prepared = preparePlaceSearch(query, away, 'local-and-online');
      assert.equal(prepared.online, undefined, query);
      const { places, coverage } = prepared.local;
      assert.equal(places[0]?.name, name, query);
      assert.equal(places[0]?.id, id, query);
      assert.equal(places[0]?.distanceMeters, distanceMeters(away, places[0].coordinate), query);
      assert.equal(coverage.radiusMeters, null, query);
      assert.ok(places.every(place => place.category === 'hospital' && place.address?.endsWith('Torino')), query);
      assert.equal(places[0]?.provenance?.[0]?.resource, 'amenity:hospital', query);
      assert.ok(places[0]?.dataUpdatedAt);
    }
  }
});

test('district, municipality and nearby requests retain their explicit area', () => {
  for (const query of ['Ospedale in zona Regina Margherita', 'Ospedali Regina Margherita',
    'Ospedale Regina Margherita a Collegno', 'Ospedale a Sant’Anna', 'Ospedale di Rivoli', 'Ospedale Lingotto',
    'Ospedale vicino a Regina Margherita', 'Ospedale Regina Margherita vicino a me']) {
    const area = planQuery(query).locality!.locality;
    const search = preparePlaceSearch(query, center, 'local-and-online');
    assert.equal(search.online, undefined, query);
    assert.equal(search.local.coverage.radiusMeters, area.radiusMeters, query);
    assert.ok(search.local.places.every(place => distanceMeters(area.coordinate, place.coordinate) <= area.radiusMeters), query);
  }
  assert.equal(searchLocalPlaces('Ospedale di Rivoli', center)[0]?.name, 'Ospedale di Rivoli');
  assert.equal(searchLocalPlaces('Ospedale Regina Margherita Milano', center).length, 0);
});

test('the requested hospital outranks its chapel while a named emergency department stays findable', () => {
  for (const query of ['Ospedale Mauriziano', 'Ospedale Mauriziano Torino']) {
    const places = searchLocalPlaces(query, center);
    assert.equal(places[0]?.name, 'Ospedale Mauriziano Umberto I', query);
    assert.ok(places.some(place => place.category === 'place_of_worship'));
  }
  assert.equal(searchLocalPlaces('Cappella Ospedale Mauriziano', center)[0]?.category, 'place_of_worship');
  assert.equal(searchLocalPlaces('Pronto Soccorso Ospedale Mauriziano', center)[0]?.name, 'Pronto Soccorso Ospedale Mauriziano');
  assert.equal(searchLocalPlaces('Ospedale Sant’Anna - Emergency', center)[0]?.name, "Ospedale Sant'Anna - Emergency");
});
