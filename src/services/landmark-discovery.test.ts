import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceMeters } from './geo';
import { osmVenues } from './osm-venues';
import { resolveSearchName } from './place-index';
import { planQuery, preparePlaceSearch, shouldSearchOnline } from './search';

const away = { latitude: 45.46, longitude: 9.19 };
const here = { latitude: 45.0703, longitude: 7.6869 };
const resolved = (query: string) => resolveSearchName(planQuery(query));

function around(query: string, id: string) {
  const plan = resolved(query);
  const area = plan.locality?.locality;
  assert.equal(area?.kind, 'landmark', query);
  assert.equal(area?.id, id, query);
  assert.deepEqual(area?.coordinate, osmVenues().materialize(id)?.coordinate, query);
  assert.equal(shouldSearchOnline(query), false, query);
  const { local, online } = preparePlaceSearch(query, away, 'local-and-online');
  assert.equal(online, undefined, query);
  assert.match(local.source, /OpenStreetMap locale/);
  assert.doesNotMatch(local.source, /quartieri|Transitous/);
  assert.equal(local.coverage.radiusMeters, 1000, query);
  assert.ok(local.places.length, query);
  for (const place of local.places) {
    assert.ok(distanceMeters(area!.coordinate, place.coordinate) <= 1000, query);
    assert.equal(place.distanceMeters, distanceMeters(away, place.coordinate), query);
  }
  // The field's explicit map retarget drops the landmark alone.
  const moved = resolved(plan.areaQuery!);
  assert.equal(moved.locality, null, query);
  assert.deepEqual(moved.categoryTerms, plan.categoryTerms, query);
  assert.equal(moved.hoursUnavailable, plan.hoursUnavailable, query);
  const remote = preparePlaceSearch(plan.areaQuery!, away, 'local-and-online');
  assert.equal(remote.online, undefined, query);
  assert.equal(remote.local.coverage.extent, 'outside', query);
  return local;
}

test('a complete published landmark or alias anchors nearby categories independently of the visible map', () => {
  for (const [query, id] of [
    ['dove posso mangiare nei pressi del Museo Egizio?', 'osm:N:246516587'],
    ['bar  vicino   alla  Mole Antonelliana', 'osm:W:83111423'],
    ['parcheggi vicino allo Stadio Olimpico Grande Torino', 'osm:W:652725229'],
    ['bagni pubblici vicino a Piazza Castello', 'osm:W:1008214981'],
    ['gelaterie nei pressi di P.zza Carlina', 'osm:W:1058261663'],
    ['parcheggi attorno al Parco del Valentino', 'osm:W:549096612'],
    ['Cerca un bar vicino all’Allianz Stadium', 'osm:R:1642536'],
    ['caffè nelle vicinanze di Juventus Stadium', 'osm:R:1642536'],
    ['pizzerie intorno al Politecnico di Torino', 'osm:R:3802268'],
    ['ristoranti vicino a Lingotto Fiere', 'osm:W:458042770'],
  ] as const) around(query, id);
  const ids = (query: string) => around(query, 'osm:N:246516587').places.map(place => place.id);
  assert.deepEqual(ids('ristoranti vicino al Museo Egizio'), ids('ristoranti vicino a Egyptian Museum'));
});

test('only an explicit municipality can distinguish homonymous landmarks, and a city can still contain two', () => {
  for (const center of [here, away]) {
    for (const title of ['Piazza Vittorio Veneto', 'Piazza della Repubblica', 'Chiesa di San Rocco a Torino']) {
      const query = 'bar vicino a ' + title;
      const { local, online } = preparePlaceSearch(query, center, 'local-and-online');
      assert.equal(online, undefined, query);
      assert.deepEqual(local.places, [], query);
      assert.match(local.warnings.join(' '), title.endsWith('Torino') ? /nome più preciso/ : /Aggiungi il comune/);
      assert.equal(resolved(query).locality, null, query);
      assert.equal(resolved(query).areaQuery, undefined, query);
    }
  }
  around('bar vicino a Piazza della Repubblica Mappano', 'osm:W:304323884');
  around('bar vicino a Piazza della Repubblica a Torino', 'osm:W:1122104136');
  around('bar vicino a Torino Piazza Vittorio Veneto', 'osm:W:770935465');
});

test('the category retains hours uncertainty, pharmacy evidence and its own modifiers when anchored', () => {
  const pharmacy = around('Farmacia di turno vicino all’Ospedale Molinette', 'osm:W:149116211');
  assert.match(pharmacy.warnings.join(' '), /Turni e orari non verificati/);
  assert.ok(pharmacy.places.every(place => place.amenity?.dispensing === 'yes'));
  const cafes = around('Caffè vicino alla Reggia di Venaria aperti ora', 'osm:W:245298433');
  assert.match(cafes.warnings.join(' '), /Nessun filtro per orario/);
  const pharmacies = (kind: string) => preparePlaceSearch(kind + ' vicino alla Biblioteca comunale di Alpignano', away, 'local-only').local.places;
  const all = pharmacies('farmacie');
  assert.ok(all.some(place => !/comunale/i.test(place.name)));
  assert.deepEqual(pharmacies('farmacie comunali'), all.filter(place => /comunale/i.test(place.name)));
});

test('partial names, businesses, unsupported requests, transport and device searches keep their own interpretation', () => {
  for (const query of ['bar vicino alla Mole', 'ristoranti vicino al Museo Egiz', 'parcheggi gratuiti nei pressi del Museo Egizio',
    'bar vicino a Carrefour Express', 'bar vicino a Piazza Castello 4', 'parcheggi vicino a Piazza Castello Caselle Torinese',
    'ristoranti vicino a Palazzo Madama Milano', 'bar vicino a Milano Centrale']) {
    assert.notEqual(resolved(query).locality?.locality.kind, 'landmark', query);
    assert.ok(shouldSearchOnline(query), query);
  }
  assert.equal(resolved('bar vicino a Porta Palazzo').locality?.locality.kind, 'neighbourhood');
  assert.equal(resolved('bar vicino a Porta Susa').locality?.locality.kind, 'station');
  assert.ok(resolved('linea 4 vicino al Museo Egizio').onlyTransit);
  for (const query of ['Piazza Castello vicino a me', 'ristoranti vicino a me', 'fermata Museo Egizio', '45.0703, 7.6869']) {
    assert.notEqual(resolved(query).locality?.locality.kind, 'landmark', query);
    assert.equal(shouldSearchOnline(query), false, query);
  }
});
