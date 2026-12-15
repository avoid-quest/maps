import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceMeters, normalize } from './geo';
import { LOCAL_SEARCH_RADIUS_METERS } from './place-coverage';
import { planQuery, preparePlaceSearch, searchLocalPlaces, shouldSearchOnline } from './search';
import { getRailPilotStation } from './transitous-stations';

const center = { latitude: 45.0703, longitude: 7.6869 };
const away = { latitude: 45.46, longitude: 9.19 };

test('named proximity requests and explicit map retargets stay local and keep the original spelling', () => {
  for (const [query, expected] of [
    ['U2 vicino a me', /^U2\b/i], ['la Q8 più vicina a me', /^Q8\b/i],
    ['Caffè Villar vicino a me', /^Caffé Villar$/], ['vicino a me, La Romana', /La Romana/i],
    ['Grom near me', /^Grom/i], ['Grom vicino a me.', /^Grom/i],
    ['Dov’è la gelateria Grom più vicina a me?', /^Grom/i],
    ['Cercami Piola Da Cianci vicino a me', /^Piola Da Cianci$/i],
    ['Linea Bagno vicino a me', /^Linea Bagno$/], ['Eataly Lingotto vicino a me', /^Eataly$/],
    ['Piazza Castello vicino a me', /^Piazza Castello$/], ['Via Po 4 A vicino a me', /^Via Po 4a$/],
  ] as const) {
    const plan = planQuery(query);
    assert.ok(plan.nearMe && plan.nearbyName && plan.areaQuery, query);
    const moved = planQuery(plan.areaQuery);
    assert.equal(moved.nearMe, false);
    assert.equal(moved.nearbyName, plan.nearbyName);
    for (const term of [query, plan.areaQuery]) {
      assert.equal(shouldSearchOnline(term), false, term);
      const { local, online } = preparePlaceSearch(term, center, 'local-and-online');
      assert.equal(online, undefined, term);
      assert.match(local.places[0]?.name ?? '', expected, term);
      assert.equal(local.coverage.radiusMeters, LOCAL_SEARCH_RADIUS_METERS);
      assert.ok(local.places.every(place => distanceMeters(center, place.coordinate) <= LOCAL_SEARCH_RADIUS_METERS), term);
      const outside = preparePlaceSearch(term, away, 'local-and-online');
      assert.equal(outside.online, undefined);
      assert.equal(outside.local.coverage.extent, 'outside');
      assert.deepEqual(outside.local.places, []);
    }
  }
  assert.equal(shouldSearchOnline('Grom'), true);
  assert.equal(planQuery('Via Vicino').nearbyName, undefined);
  for (const query of ['vicino a me', 'near me', 'in zona', 'nei paraggi']) {
    assert.equal(shouldSearchOnline(query), false);
    assert.deepEqual(searchLocalPlaces(query, center), [], query);
  }
});

test('a nearer branch can have a longer title, but a word fragment or a shop on a similar street cannot stand in for one', () => {
  const station = getRailPilotStation('torino-porta-nuova')!.coordinate;
  for (const [query, title] of [
    ['Conad', 'Conad City'], ['Carrefour', 'Carrefour Express'], ['La Romana', 'Gelateria La Romana'],
  ] as const) {
    const exact = searchLocalPlaces(query, station)[0]!;
    const nearby = searchLocalPlaces(query + ' qui vicino', station)[0]!;
    assert.equal(nearby.name, title);
    assert.ok(nearby.distanceMeters! + 100 < exact.distanceMeters!);
  }
  for (const query of ['Grom', 'Ikea']) {
    const places = searchLocalPlaces(query + ' nei paraggi', center);
    assert.ok(places.length > 0);
    assert.ok(places.every(place => normalize(place.name).split(' ').includes(normalize(query))));
    assert.deepEqual(searchLocalPlaces(query + ' in zona', { latitude: 45.0702, longitude: 7.5198 }), []);
  }
  assert.equal(normalize(searchLocalPlaces('Gromm qui vicino', center)[0]!.name), 'grom');
  assert.equal(searchLocalPlaces('Bar Aurora vicino a me', center)[0]?.name, 'Bar Aurora');
  for (const query of ['linea SPX vicino a me', 'linea 58/ vicino a me', 'fermata 472 vicino a me', 'metro più vicina a me']) {
    const plan = planQuery(query);
    assert.ok(plan.onlyTransit && !plan.nearbyName, query);
    assert.equal(shouldSearchOnline(query), false);
  }
});

test('a nearer namesake cannot displace an exact business without branch evidence', () => {
  const cigna = { latitude: 45.0937, longitude: 7.6828 };
  for (const [query, point, namesake] of [
    ['Apple', center, 'Apple Premium Reseller'],
    ['Accademia', center, 'Accademia di medicina'],
    ['Piper Pub', cigna, 'Piper Pub Di Ordioni Fabio'],
    ['Andrea Carni', { latitude: 45.08876, longitude: 7.69877 }, 'Macelleria Andrea Carni'],
  ] as const) {
    const places = searchLocalPlaces(query + ' vicino a me', point);
    assert.equal(places[0]?.name, query);
    const other = places.find(place => place.name === namesake);
    assert.ok(other && other.distanceMeters! + 100 < places[0].distanceMeters!, query);
  }
  for (const [query, point, branch] of [
    ['MD', cigna, 'MD S.p.A.'],
    ['Grom', { latitude: 45.0799, longitude: 7.6516 }, 'Grom Cernaia'],
    ['Poste Italiane', { latitude: 45.1058, longitude: 7.6995 }, 'Poste Italiane - Torino via Verrès'],
  ] as const) {
    const places = searchLocalPlaces(query + ' in zona', point);
    assert.equal(places[0]?.name, branch);
    assert.ok(places.some(place => place.name === query && place.distanceMeters! > places[0]!.distanceMeters! + 100));
  }
});

test('everyday Italian requests resolve to the existing category and keep unknown hours explicit', () => {
  for (const [query, category] of [
    ['dove posso mangiare vicino a me?', 'mangiare'], ['un posto dove mangiare', 'mangiare'],
    ['dove si può mangiare nei paraggi', 'mangiare'], ['dove posso mangiare una pizza', 'pizza'],
    ['dove posso fare la spesa', 'spesa'], ['trovami un ristorante', 'ristoranti'],
    ['dov’è la farmacia più vicina?', 'farmacie'], ['dove posso bere un caffè', 'caffè'],
    ['stazione di ricarica', 'colonnine'], ['stazioni di ricarica auto', 'colonnine'],
    ['toilette pubbliche', 'bagni pubblici'], ['wc pubblico', 'bagni pubblici'],
    ['posta', 'ufficio postale'], ['sportello postale', 'ufficio postale'],
    ['dove posso bere acqua', 'fontanelle'], ['toret', 'fontanelle'],
    ['bancomat vicino alla mia posizione', 'bancomat'],
  ]) {
    const { local, online } = preparePlaceSearch(query!, center, 'local-and-online');
    assert.equal(online, undefined, query);
    assert.ok(local.places.length, query);
    assert.deepEqual(local.places.map(place => place.id), searchLocalPlaces(category!, center).map(place => place.id), query);
  }
  for (const query of ['Grom aperto ora vicino a me', 'Grom in zona aperto adesso', 'dove mangiare stasera', 'Q8 24 ore vicino a me']) {
    const { local, online } = preparePlaceSearch(query, center, 'local-and-online');
    assert.ok(local.places.length);
    assert.equal(online, undefined);
    assert.match(local.warnings.join(' '), /Nessun filtro per orario/);
    const retarget = planQuery(query).areaQuery;
    if (retarget) assert.ok(planQuery(retarget).hoursUnavailable);
  }
  assert.equal(normalize(searchLocalPlaces('Trattoria della Posta', center)[0]!.name), 'trattoria della posta');
  assert.equal(planQuery('parcheggio gratuito').categoryTerms.length, 0);
});
