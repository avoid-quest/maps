import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import type { Place } from '../domain/types';
import { includeSavedPlaces } from '../features/search/saved-matches';
import { distanceMeters, normalize } from './geo';
import { osmVenues } from './osm-venues';
import { planQuery, preparePlaceSearch, searchLocalPlaces, shouldSearchOnline } from './search';

const castello = { latitude: 45.0703, longitude: 7.6869 };
const milano = { latitude: 45.4642, longitude: 9.19 };
const ids = (places: Place[]) => places.map(place => place.id);

function local(query: string, center = castello) {
  const search = preparePlaceSearch(query, center, 'local-and-online');
  assert.equal(shouldSearchOnline(query), false, query);
  assert.equal(search.online, undefined, query);
  return search.local;
}

test('planning a municipal category before index preparation needs no street, civic or venue packages', () => {
  const probe = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { planQuery } from './search-language';
    assert.equal(planQuery('farmacie di turno a Collegno').city?.name, 'Collegno');
    assert.equal(planQuery('ristoranti Torino').city?.name, 'Torino');
    for (const data of ['osm-streets', 'osm-streets.index', 'osm-civics', 'osm-pois', 'osm-pois.index', 'places.compact', 'places.index']) {
      assert.equal(require.cache[require.resolve('../data/' + data + '.json')], undefined, data);
    }
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});

test('a municipality scopes the category while distances retain the supplied reference', () => {
  const torino = { longitude: 7.682489, latitude: 45.067755 };
  const restaurants = local('ristoranti a Torino', milano);
  assert.equal(restaurants.coverage.radiusMeters, 5000);
  assert.equal(restaurants.places.length, 60);
  assert.ok(restaurants.truncated);
  assert.ok(!restaurants.source.includes('quartieri'));
  for (const place of restaurants.places) {
    assert.ok(distanceMeters(place.coordinate, torino) <= 5000);
    assert.equal(place.distanceMeters, distanceMeters(place.coordinate, milano));
    assert.ok(!['cafe', 'bar', 'bakery', 'coffee_shop'].includes(place.category!));
  }
  for (const query of ['ristoranti Torino', 'Torino ristoranti', 'a Torino cerco un ristorante', 'ristoranti Turin',
    'ristoranti a Torin', 'ristoranti in centro a Torino', 'ristoranti Torino (TO)']) {
    assert.deepEqual(ids(local(query).places), ids(restaurants.places), query);
    assert.equal(planQuery(planQuery(query).areaQuery!).locality, null);
  }
  assert.equal(local('ristoranti', milano).coverage.extent, 'outside');
  assert.equal(preparePlaceSearch('ristorante Milano', milano, 'local-only').local.coverage.extent, 'outside');
  assert.ok(preparePlaceSearch('Ristorante La Madonnina Milano', milano, 'local-and-online').online);
});

test('a known town outside category coverage cannot turn into a nearby venue, street or online category request', () => {
  for (const [query, name, category] of [
    ['ristoranti Milano', 'Milano', 'ristoranti'], ['bar a Milano', 'Milano', 'bar'],
    ['Milano ristoranti', 'Milano', 'ristoranti'], ['farmacie di turno a Cuneo', 'Cuneo', 'farmacie di turno'],
    ['pizzerie a Roma', 'Roma', 'pizzerie'], ['ristoranti in centro a Roma', 'Roma', 'ristoranti'],
    ['bar vicino a Ivrea', 'Ivrea', 'bar'], ['ristoranti Aosta AO', 'Aosta', 'ristoranti'],
    ['supermercati a San Donà di Piave', 'San Donà di Piave', 'supermercati'],
    ['bar a Reggio Emilia', "Reggio nell'Emilia", 'bar'], ['bar a Bra', 'Bra', 'bar'],
    ['bar Milano centro', 'Milano', 'bar'], ['bar a Genova centro storico', 'Genova', 'bar'],
    ['farmacie a Milano aperte ora', 'Milano', 'farmacie aperte ora'],
    ['farmacia a Roma di turno', 'Roma', 'farmacia di turno'],
    ['bar a San Donato Milanese', 'San Donato Milanese', 'bar'],
    ['ristoranti a Montà', 'Montà', 'ristoranti'], ['bar Piazza Armerina', 'Piazza Armerina', 'bar'],
    ['bar a Calasca-Castiglione', 'Calasca-Castiglione', 'bar'],
    ['farmacie a San Nicola la Strada aperte ora', 'San Nicola la Strada', 'farmacie aperte ora'],
    ['ristoranti nel comune di Parella', 'Parella', 'ristoranti'],
  ] as const) {
    const search = preparePlaceSearch(query, castello, 'local-and-online');
    const result = search.local;
    const plan = planQuery(query);
    // Category searches stay on the device: the answer is an honest coverage notice.
    assert.equal(search.online, undefined, query);
    assert.equal(shouldSearchOnline(query), false, query);
    assert.equal(plan.city?.name, name, query);
    assert.equal(plan.areaQuery, category, query);
    assert.equal(result.coverage.extent, 'outside', query);
    assert.deepEqual(result.places, [], query);
    assert.match(result.source, /GeoNames/);
    assert.doesNotMatch(result.source, /quartieri/);
    assert.equal(planQuery(category).locality, null);
    assert.ok(local(category).places.length > 0);
  }
  // A complete local title is a name search: no town, no warning and no geocoder.
  const title = local('Bar Roma');
  assert.equal(planQuery('ristoranti a Parella').locality?.locality.kind, 'suburb');
  const exact = title.places.map(place => normalize(place.name) === 'bar roma');
  assert.ok(exact.indexOf(false) > 1);
  assert.equal(exact.lastIndexOf(true), exact.indexOf(false) - 1, 'every complete title leads');
  assert.deepEqual(title.warnings, []);
  assert.deepEqual(preparePlaceSearch('bar a Roma', castello, 'local-only').local.places, []);
  assert.ok(local('Bar Roma vicino a me').places.every(place => distanceMeters(place.coordinate, castello) < 5000));
  assert.ok(shouldSearchOnline('Via Roma 11 Cuneo'));
  assert.ok(shouldSearchOnline('Duomo Milano'));
});

test('town names, distinct prefixes and districts use the requested place even across a nearby border', () => {
  const city = local('ristoranti Collegno', milano);
  assert.equal(city.coverage.extent, 'partial');
  assert.ok(city.places.length > 10);
  assert.ok(city.places.every(place => /collegno$/i.test(place.address ?? '')));
  for (const query of ['Collegno ristoranti', 'trova un ristorante a Collegno', 'ristoranti a Colleg']) {
    assert.deepEqual(ids(local(query).places), ids(city.places), query);
  }
  for (const [query, name] of [
    ['supermercati Settimo', 'Settimo Torinese'], ['bar San Mauro', 'San Mauro Torinese'],
    ['bar Rivalta di Torino', 'Rivalta di Torino'], ['bagni pubblici a Venaria', 'Venaria Reale'],
    ['bancomat a Leinì', 'Leini'], ['farmacie a San Salvario Torino', 'San Salvario'], ['bar Cit Turin', 'Cit Turin'],
  ] as const) {
    const area = planQuery(query).locality!.locality;
    assert.equal(area.name, name);
    const result = local(query, milano);
    assert.ok(result.places.length, query);
    assert.ok(result.places.every(place => distanceMeters(area.coordinate, place.coordinate) <= area.radiusMeters), query);
  }
  assert.equal(planQuery('bar Riva').city, undefined, 'an ambiguous prefix cannot choose between municipalities');
  assert.equal(searchLocalPlaces('Collegno', milano)[0]?.kind, 'area');
});

test('pharmacy discovery requires positive OSM evidence even among literal names and saved results', () => {
  const positive = new Set(osmVenues().entries.filter(row => row.amenity?.dispensing === 'yes')
    .map(row => row.id.replace('osm:N:', 'node/').replace('osm:W:', 'way/')));
  // “Farmacie Comunali Torino” is also a listed title, which leads its own query.
  for (const query of ['farmacie', 'farmacia Torino', 'Torino farmacie', 'farmacie in zona Aurora', 'farmacie a Collegno',
    'farmacie comunali Torino', 'farmacie comunali a Torino', 'farmacie in via Po', 'farmacia via Nizza', 'farmacia a San Salvario Torino']) {
    const result = local(query);
    assert.ok(result.places.length, query);
    for (const place of result.places) {
      assert.equal(place.category, 'pharmacy', place.name);
      assert.equal(place.amenity?.dispensing, 'yes', place.name);
      assert.ok(place.provenance?.some(source => source.resource === 'amenity:pharmacy' &&
        positive.has(String(source.record_id)) && source.version && source.update_time), place.name);
    }
    const saved: Place = { id: 'legacy', name: query, source: 'snapshot', coordinate: castello, attributions: [] };
    assert.equal(includeSavedPlaces(result, [saved], planQuery(query), castello), result);
  }
  const town = local('farmacie a Collegno').places;
  assert.ok(town.every(place => /Collegno$/i.test(place.address ?? '')));
  const unnamed = town.filter(place => place.amenity?.unnamed);
  assert.ok(unnamed.length > 1);
  assert.equal(new Set(ids(unnamed)).size, unnamed.length);
  assert.ok(unnamed.every(place => !place.openingHours && !place.phone && !place.website));
});

test('Italian on-duty and opening requests show unfiltered pharmacies with an explicit warning', () => {
  const all = local('farmacie a Torino', milano);
  for (const query of ['farmacie di turno a Torino', 'farmacia aperta ora Torino', 'Torino farmacia aperta adesso',
    'farmacia a Torino di turno oggi', 'farmacie a Torino aperte 24 ore su 24', 'farmacia h24 a Torino',
    'dove trovo una farmacia notturna a Torino?', 'cerco la farmacia di turno più vicina a Torino']) {
    const result = local(query, milano);
    assert.deepEqual(ids(result.places), ids(all.places), query);
    assert.match(result.warnings.join(' '), /Turni e orari non verificati.*Chiama/i, query);
    assert.ok(planQuery(planQuery(query).areaQuery!).hoursUnavailable, query);
  }
  const nearby = planQuery('farmacia di turno più vicina a me');
  assert.equal(nearby.nearMe, true);
  assert.equal(nearby.areaQuery, 'farmacia di turno');
  const outside = local('farmacia di turno più vicina a me', milano);
  assert.equal(outside.coverage.extent, 'outside');
  assert.match(outside.warnings.join(' '), /Turni/);
});

test('pharmacy address qualifiers cannot revive an unconfirmed shop or an unrelated civic', () => {
  const street = local('farmacie via Po').places;
  for (const query of ['farmacia via Po Torino', 'Torino farmacie in via Po', 'Via Po farmacia', 'farmacie di turno in Via Po']) {
    assert.deepEqual(ids(local(query).places), ids(street), query);
  }
  for (const query of ['farmacia via Po 51', 'Via Po 51 farmacia', 'farmacia Po 51', 'farmacia via Po 4/A Torino',
    'farmacia in Regione Gonzole 10 a Orbassano']) {
    assert.deepEqual(local(query).places, [], query);
  }
  // The verified OSM pharmacy, possibly merged with its own Overture listing.
  const pharmacies = (query: string) => local(query).places.map(place =>
    place.provenance?.find(source => source.resource === 'amenity:pharmacy')?.record_id);
  assert.deepEqual(pharmacies('farmacia Via Po 4 a Torino'), ['node/4736054574']);
  assert.deepEqual(pharmacies('farmacia via Nizza 354 Torino'), ['node/4735763253']);
  assert.deepEqual(pharmacies('farmacia in Via Tripoli 15 A a Torino'), ['node/3147953801']);
  assert.deepEqual(pharmacies('farmacia in corso Francia a Collegno'), ['node/9358187465']);
  const torino = local('farmacia via Torino').places;
  assert.ok(torino.length && torino.every(place => /^Via Torino\b/i.test(place.address ?? '')));
});

test('specific business names are still searchable, including conflicting names and explicit non-dispensing tags', () => {
  for (const name of ['Caffè Torino', 'Ristorante Torino', 'Bar Torino']) {
    assert.equal(normalize(local(name).places[0]!.name), normalize(name));
  }
  assert.equal(searchLocalPlaces('Blanche Torino', castello)[0]?.category, 'clothing_store');
  assert.equal(local('Farmacia San Salvario').places[0]?.name, 'Farmacia San Salvario');
  for (const [query, category] of [['Farmacia Del Cambio', 'cafe'], ['Farmacia Ciotta', 'non_dispensing'],
    ['Farmacia Granero', 'drugstore'], ['Farmacia Dora', 'pharmacy']] as const) {
    assert.ok(searchLocalPlaces(query, castello).some(place => place.category === category), query);
  }
  const matched = local('farmacia via Po 14').places[0]!;
  assert.ok(matched.id.startsWith('overture:') && matched.amenity);
  matched.amenity.dispensing = 'no';
  assert.equal(local('farmacia via Po 14').places[0]?.amenity?.dispensing, 'yes');
});
