import assert from 'node:assert/strict';
import test from 'node:test';
import { distanceMeters } from './geo';
import { planQuery, preparePlaceSearch, shouldSearchOnline } from './search';
import { getRailPilotStation, RAIL_PILOT_STATIONS } from './transitous-stations';

const away = { latitude: 45.46, longitude: 9.19 };

function around(query: string, key: string) {
  const station = getRailPilotStation(key)!;
  const plan = planQuery(query);
  assert.deepEqual(plan.locality?.locality.coordinate, station.coordinate, query);
  assert.equal(shouldSearchOnline(query), false, query);
  const search = preparePlaceSearch(query, away, 'local-and-online');
  assert.equal(search.online, undefined, query);
  const { places, source, coverage } = search.local;
  assert.match(source, /Transitous/, query);
  assert.doesNotMatch(source, /quartieri/, query);
  assert.equal(coverage.radiusMeters, 1000, query);
  for (const place of places) {
    assert.ok(distanceMeters(station.coordinate, place.coordinate) <= 1000, query);
    assert.equal(place.distanceMeters, distanceMeters(away, place.coordinate), query);
  }
  return search.local;
}

test('discovery around a named rail station uses its published position and keeps the category', () => {
  for (const station of RAIL_PILOT_STATIONS) {
    const query = 'farmacie vicino alla stazione di ' + station.name;
    const { places } = around(query, station.key);
    assert.ok(places.length > 0, query);
    assert.ok(places.every(place => place.amenity?.dispensing === 'yes'), query);
    assert.equal(planQuery(query).areaQuery, 'farmacie', query);
  }
  const terms = ['ristoranti Porta Nuova', 'Porta Nuova ristoranti', 'ristoranti in zona Torino Porta Nuova',
    'ristoranti nei pressi della stazione Porta Nuova', 'ristoranti vicino a Porta Nuova', 'ristoranti stazione Porta Nuova Torino'];
  const ids = (query: string) => around(query, 'torino-porta-nuova').places.map(place => place.id);
  const found = ids(terms[0]!);
  assert.equal(found.length, 60);
  for (const term of terms) {
    assert.deepEqual(ids(term), found, term);
    assert.equal(planQuery(term).areaQuery, 'ristoranti', term);
  }
});

test('station search preserves duty and opening-hours warnings, including on retargeting', () => {
  for (const query of ['farmacia di turno vicino a Porta Susa', 'farmacia aperta ora nei dintorni di Porta Susa',
    'farmacie presso la stazione di Torino Porta Susa aperte adesso', 'farmacie di turno stazione ferroviaria di Porta Susa',
    'farmacie di turno intorno a Porta Susa', 'farmacia aperta intorno alla stazione di Porta Susa']) {
    const result = around(query, 'torino-porta-susa');
    assert.ok(result.places.length, query);
    assert.match(result.warnings.join(' '), /Nessun filtro per orario.*Turni/, query);
    const nearby = planQuery(planQuery(query).areaQuery!);
    assert.equal(nearby.locality, null, query);
    assert.equal(nearby.hoursUnavailable, true, query);
  }
});

test('a shared name needs an explicit station request to override a district or municipality', () => {
  assert.equal(planQuery('bar Lingotto').locality?.locality.kind, 'suburb');
  assert.equal(planQuery('bar Torino Lingotto').locality?.locality.kind, 'suburb');
  assert.equal(planQuery('bar a Collegno').locality?.locality.kind, 'town');
  assert.ok(around('bar stazione Lingotto', 'torino-lingotto').places.length);
  assert.ok(around('bar in stazione a Collegno', 'collegno').places.length);
  assert.equal(preparePlaceSearch('Porta Nuova', away, 'local-only').local.places[0]?.id, 'rail:torino-porta-nuova');
  assert.ok(shouldSearchOnline('Starbucks Porta Nuova'));
  assert.ok(shouldSearchOnline('parcheggi vicino a Milano Centrale'));
  assert.equal(planQuery('stazione di servizio').categoryTerms[0], 'fuel');
  assert.equal(planQuery('ristoranti via Stazione Lingotto').categoryTerms.length, 0);
});

test('the station itself precedes its tenants with the city or station label on either side', () => {
  for (const [query, key] of [
    ['stazione Porta Nuova Torino', 'torino-porta-nuova'], ['Porta Nuova stazione', 'torino-porta-nuova'],
    ['Porta Susa Torino', 'torino-porta-susa'], ['stazione Lingotto Torino', 'torino-lingotto'],
    ['Lingotto FS', 'torino-lingotto'], ['Torino Porta Nuova FS', 'torino-porta-nuova'],
  ] as const) {
    const search = preparePlaceSearch(query, away, 'local-and-online');
    assert.equal(search.local.places[0]?.id, 'rail:' + key, query);
    if (/stazione|FS/.test(query)) assert.equal(search.online, undefined, query);
  }
  assert.ok(around('bancomat Porta Nuova FS', 'torino-porta-nuova').places.length);
  assert.equal(around('Farmacia Porta Nuova', 'torino-porta-nuova').places[0]?.name, 'Farmacia Porta Nuova');
  assert.equal(around('farmacie vicino a Porta Nuova', 'torino-porta-nuova').places[0]?.name, 'Farmacia i Portici');
  assert.ok(shouldSearchOnline('Porta Nuova Milano'));
});

test('ordinary rail queries offer the nearest verified stations and keep proximity searches local', () => {
  const centre = getRailPilotStation('torino-porta-nuova')!.coordinate;
  const expected = preparePlaceSearch('stazione ferroviaria', centre, 'local-only').local.places;
  assert.equal(expected[0]?.id, 'rail:torino-porta-nuova');
  for (const query of ['stazione FS', 'staz. F.S.', 'stazioni FS', 'stazione del treno', 'stazione dei treni',
    'fermata treno', 'stazione treni', 'stazioni treni', 'treni', 'FS', 'stazioni FS più vicine', 'stazione FS vicino a me']) {
    const search = preparePlaceSearch(query, centre, 'local-and-online');
    assert.deepEqual(search.local.places.map(place => place.id), expected.map(place => place.id), query);
    assert.equal(search.online, undefined, query);
    assert.equal(preparePlaceSearch(query, away, 'local-and-online').local.places.length, 0, query);
  }
  const near = planQuery('stazione FS più vicina a me');
  assert.equal(near.nearMe, true);
  assert.equal(near.areaQuery, 'stazione fs');
  assert.equal(planQuery(near.areaQuery).onlyRail, true);
});

test('a rail qualifier identifies a published station even when the map is far away', () => {
  for (const { key, name } of RAIL_PILOT_STATIONS) {
    const short = name.replace(/^Torino /, '');
    for (const query of ['stazione FS ' + short, 'Stazione F.S. di ' + name, 'FS ' + short, 'treni ' + short,
      'stazione treni ' + short, 'stazione del treno ' + short, 'fermata treno ' + short, short + ' treni', name + ' stazione FS']) {
      const search = preparePlaceSearch(query, away, 'local-and-online');
      assert.deepEqual(search.local.places.map(place => place.id), ['rail:' + key], query);
      assert.equal(search.online, undefined, query);
    }
  }
  assert.ok(around('bar vicino alla stazione FS di Collegno', 'collegno').places.length);
  assert.ok(around('farmacia stazione dei treni Porta Susa', 'torino-porta-susa').places.length);
  for (const query of ['via Stazione Lingotto', 'stazione FS Milano Centrale', 'bar FS', 'Amar il treno', 'Starbucks Porta Nuova']) {
    assert.equal(planQuery(query).onlyRail, false, query);
    assert.equal(shouldSearchOnline(query), true, query);
  }
});

test('a complete Torino qualifier targets city stations and preserves distances to the actual map', () => {
  const centre = getRailPilotStation('torino-stura')!.coordinate;
  for (const query of ['stazione FS Torino', 'stazione F.S. di Torino', 'Torino stazione treni', 'stazioni ferroviarie a Torino']) {
    const here = preparePlaceSearch(query, centre, 'local-and-online');
    assert.equal(here.online, undefined, query);
    assert.equal(here.local.places[0]?.id, 'rail:torino-stura', query);
    const remote = preparePlaceSearch(query, away, 'local-and-online');
    assert.equal(remote.online, undefined, query);
    assert.equal(remote.local.places[0]?.id, 'rail:torino-porta-nuova', query);
    for (const station of remote.local.places) {
      assert.match(station.name, /^Torino /, query);
      assert.equal(station.distanceMeters, distanceMeters(away, station.coordinate), query);
    }
  }
  for (const query of ['stazione FS Torino vicino a me', 'stazione FS Stura vicino a me']) {
    assert.equal(planQuery(query).nearMe, true, query);
    assert.equal(preparePlaceSearch(query, centre, 'local-and-online').local.places[0]?.id, 'rail:torino-stura', query);
    assert.equal(preparePlaceSearch(query, away, 'local-and-online').local.places.length, 0, query);
  }
  assert.equal(shouldSearchOnline('stazione FS Milano'), true);
  assert.equal(shouldSearchOnline('stazione FS Tori'), true);
});

test('a timetable request finds a station with a departures action without inventing a journey or timetable', () => {
  for (const { key, name } of RAIL_PILOT_STATIONS) {
    for (const query of ['orari treni ' + name, 'arrivi stazione FS ' + name, name + ' FS partenze']) {
      const search = preparePlaceSearch(query, away, 'local-and-online');
      assert.equal(search.online, undefined, query);
      assert.deepEqual(search.local.places.map(place => place.id), ['rail:' + key], query);
      assert.equal(search.local.places[0]?.openingHours, undefined, query);
    }
  }
  for (const query of ['partenze Porta Susa', 'Torino Porta Susa arrivi', 'orari dei treni Porta Susa', 'binari Porta Susa',
    'tabellone partenze Torino Porta Susa', 'orari di partenza treni Torino Porta Susa']) {
    const search = preparePlaceSearch(query, away, 'local-and-online');
    assert.equal(search.online, undefined, query);
    assert.equal(search.local.places[0]?.id, 'rail:torino-porta-susa', query);
  }
  for (const query of ['orari treni Torino', 'orario treni', 'partenze stazione FS vicino a me']) {
    const centre = getRailPilotStation('torino-porta-nuova')!.coordinate;
    const search = preparePlaceSearch(query, centre, 'local-and-online');
    assert.equal(search.online, undefined, query);
    assert.equal(search.local.places[0]?.id, 'rail:torino-porta-nuova', query);
  }
  for (const query of ['orari Collegno', 'arrivi Aeroporto di Caselle', 'orari di apertura Porta Nuova',
    'treno per Milano', 'orari treni Porta Susa Milano', 'partenze Porta Nuova Porta Susa', 'orari stazione FS di Milano']) {
    assert.equal(planQuery(query).onlyRail, false, query);
    assert.equal(preparePlaceSearch(query, away, 'local-only').local.places.some(p => p.id.startsWith('rail:')), false, query);
  }
});
