import test from 'node:test';
import assert from 'node:assert/strict';
import type { Stop } from '../domain/types';
import { searchMapStops, searchRows, searchRowCount, showsSearch } from '../features/search/search-rows';
import { distanceMeters } from './geo';
import { preparePlaceSearch, shouldSearchOnline } from './search';
import { endpointStops, isPublishedStopLabel, isTransitQuery, parseTransitQuery, stopAsPlace, transitLookups } from './transit-search';
import { centre, fixtureSearch, line4, stop4 } from './transit-search.test-support';

test('a typed stop code asks MATO for that stop, with or without the word fermata', () => {
  for (const query of ['472', 'fermata 472', 'Fermata 472', 'Fermata 472 - CASTELLO', 'fermata Castello 472',
    'fermata n. 472', 'fermata n°472', 'fermata nº 472', 'fermata numero 472', 'fermata num. 472', '472 - Castello', 'orari 472']) {
    assert.equal(isTransitQuery(query), true, query);
    assert.equal(transitLookups(parseTransitQuery(query)).code, '472', query);
    assert.equal(fixtureSearch(query).code?.name, 'CASTELLO', query);
  }
  assert.equal(transitLookups(parseTransitQuery('472 Castello')).code, '472', 'an unpunctuated label is also looked up');
  assert.equal(isTransitQuery('472 Castello'), false, '…but it may be an address, so the geocoder can still answer');
  assert.equal(fixtureSearch('fermata 472').explicit, true);
  assert.equal(fixtureSearch('linea 472').code, null, 'a line query is not a stop code');
  assert.equal(fixtureSearch('fermata 472 Lingotto').code, null, 'a conflicting name cannot be ignored');
  assert.equal(fixtureSearch('fermata Casale N.472').code, null, 'a number inside a name is part of it');
  assert.equal(parseTransitQuery('132699'), null, 'a lone six-digit number is more often a postcode');
  assert.equal(transitLookups(parseTransitQuery('fermata numero 132699')).code, '132699');
  assert.equal(isPublishedStopLabel('Fermata 472 - CASTELLO'), true);
  assert.equal(isPublishedStopLabel('45 - 7'), false);
});

test('the typed words never leave the device: MATO receives a code, a line name or nothing', () => {
  for (const [query, code, line, area] of [
    ['fermata castello', undefined, undefined, true], ['Porta Nuova', undefined, undefined, true],
    ['linea 15 Castello', undefined, '15', false], ['tram 4 verso Lepanto', undefined, '4', false],
    ['metro Marconi', undefined, 'M1', false], ['4', '4', '4', false], ['M1', undefined, 'M1', false], ['10N', undefined, '10n', false],
  ] as const) {
    assert.deepEqual(transitLookups(parseTransitQuery(query)), { code, line, area }, query);
  }
});

test('a line name offers its nearest stops, reserving one for the other direction', () => {
  for (const query of ['linea 4', 'tram 4', 'bus 4 a Torino', 'linea 4 di Torino', 'fermate tram 4', 'GTT 4 orari']) {
    const line = fixtureSearch(query).line;
    assert.equal(line?.name, '4', query);
    assert.equal(line!.stops.length, 3, query);
    assert.ok(line!.stops.every(stop => stop.lines.includes('4')));
  }
  const offered = fixtureSearch('linea 4').line!.stops;
  assert.equal(offered[0]?.code, '245', 'nearest first');
  const directions = new Set(offered.flatMap(stop => line4.stops.find(item => item.stop.id === stop.id)!.directions.map(item => item.direction)));
  assert.deepEqual([...directions].sort(), [0, 1], 'both directions are offered');
  assert.equal(fixtureSearch('linea 4 verso Lepanto').line?.stops[0]?.code, '246');
  assert.equal(fixtureSearch('linea 4 direzione Falchera').line?.stops[0]?.code, '245');
  assert.equal(fixtureSearch('4 -> Falchera').line?.stops[0]?.code, '245');
  assert.ok(fixtureSearch('linea 4 Porta Nuova').line!.stops.every(stop => stop.name.includes('PORTA NUOVA')));
  assert.equal(fixtureSearch('linea 4 verso Milano').line, null, 'an unknown direction offers nothing');
  assert.equal(fixtureSearch('Eataly').line, null);
});

test('nearby qualifiers keep a line or stop within walking reach of the map', () => {
  const away = { latitude: 45.46, longitude: 9.19 };
  for (const query of ['bus 4 vicino a me', '4 vicino a me', 'linea 4 in zona', 'vicino a me, linea 4', '4 near me']) {
    assert.ok(isTransitQuery(query), query);
    assert.deepEqual(fixtureSearch(query).line?.stops, fixtureSearch('linea 4').line?.stops.filter(stop => distanceMeters(centre, stop.coordinate) <= 1800), query);
    assert.deepEqual(endpointStops(fixtureSearch(query, away)), [], query);
  }
  for (const query of ['fermate', 'fermate vicino a me', 'fermate qui', 'fermate in zona', 'mezzi vicino a me', 'mezzi pubblici', 'bus', 'tram intorno a me', 'fermate GTT']) {
    assert.equal(isTransitQuery(query), true, query);
    const nearby = fixtureSearch(query).named;
    assert.ok(nearby.length > 0 && nearby.length <= 3 && nearby.every(stop => distanceMeters(centre, stop.coordinate) <= 1800), query);
    assert.deepEqual(fixtureSearch(query, away).named, [], query);
  }
  assert.ok(fixtureSearch('tram').named.every(stop => stop.mode === 'tram'));
});

test('stop names match whole typed words nearest first; numbers never match inside names', () => {
  assert.deepEqual(fixtureSearch('fermata castello').named.map(stop => stop.code), ['409', '471', '472']);
  assert.deepEqual(fixtureSearch('Porta Nuova').named.map(stop => stop.code), ['40', '39', '253']);
  assert.equal(fixtureSearch('Porta Nuova').explicit, false);
  assert.deepEqual(fixtureSearch('230').named, []);
  assert.deepEqual(fixtureSearch('li').named, []);
});

test('metro stations come from the line itself; a business called Metro still reaches the geocoder', () => {
  for (const query of ['metro Marconi', 'metropolitana Marconi', 'stazione metro Marconi', 'Marconi M1', 'stazione Marconi metro', 'orari metro Marconi']) {
    assert.equal(isTransitQuery(query), true, query);
    assert.deepEqual(endpointStops(fixtureSearch(query)).map(stop => stop.code), ['8225'], query);
  }
  assert.deepEqual(fixtureSearch('metro 18 dicembre').named.map(stop => stop.code), ['8220']);
  assert.deepEqual(fixtureSearch('Marconi metro').named.map(stop => stop.code), ['8225']);
  for (const query of ['bar Metro', 'Marconi metro', 'via Nizza 12', 'Viale Marconi 22']) {
    assert.equal(isTransitQuery(query), false, query);
    assert.equal(shouldSearchOnline(query), true, query);
  }
  for (const query of ['metro', 'metropolitana', 'stazione metro', 'linea metropolitana', 'metro Torino', 'M1 verso Fermi']) {
    assert.equal(fixtureSearch(query).line?.name, 'M1', query);
  }
  assert.equal(fixtureSearch('metro', { latitude: 45.46, longitude: 9.19 }).line, null, 'generic metro respects the map');
  assert.equal(fixtureSearch('metro Torino', { latitude: 45.46, longitude: 9.19 }).line?.name, 'M1');
});

test('every recognised transit prefix and code-shaped token stays away from the geocoder', () => {
  for (const query of ['472', 'fermata 472', 'stop 472', 'bus 15', 'tram 4', 'metro M1', 'linea 4', 'M1', '10N', '13+', '58/', '16 CS', 'STAR 2',
    'Fermate Castello', '15 verso Brissogne', '13+ fermata Castello', 'orari 15', '15 orari']) {
    assert.equal(isTransitQuery(query), true, query);
    const search = preparePlaceSearch(query, centre, 'local-and-online');
    assert.equal(search.online, undefined, query);
  }
  for (const query of ['Eataly', 'via nizza 230', 'porta nuova', 'bar 24', '15 Via Brissogne', '4 Torri', 'Bar 15', '15 marzo', 'orari Bar Metro', 'orari farmacia Lingotto']) {
    assert.equal(isTransitQuery(query), false, query);
  }
  assert.equal(parseTransitQuery('13+')?.line?.name, '13+');
  assert.equal(parseTransitQuery('58/ vicino a me')?.line?.name, '58/');
  assert.equal(parseTransitQuery('16 CS per Porta Palazzo')?.line?.name, '16 cs');
  assert.equal(parseTransitQuery('STAR 2')?.line?.name, 'star 2');
});

test('line 4 outranks stop 4 for a short bare number, keeping the code as a route endpoint', () => {
  const ambiguous = fixtureSearch('4');
  assert.equal(ambiguous.preferLine, true);
  assert.equal(ambiguous.code, stop4);
  const stops = endpointStops(ambiguous);
  assert.equal(stops[0], ambiguous.line!.stops[0]);
  assert.ok(stops.includes(stop4));
  const explicit = fixtureSearch('fermata 4');
  assert.deepEqual(endpointStops(explicit), [stop4]);
  assert.equal(explicit.line, null);
  assert.deepEqual(endpointStops(fixtureSearch('fermate 4')), stops);
  assert.equal(showsSearch('4', ambiguous), true);
  assert.equal(showsSearch('x', fixtureSearch('x')), false);
});

const stop = (id: string, code: string, lines: string[] = ['15']): Stop => ({ id, code, name: `Fermata ${code} - PROVA`, coordinate: centre, lines });
const place = { id: 'p', name: 'Luogo', coordinate: centre, source: 'Fixture', attributions: [] };

test('rows lead with a typed code and line, then places; named stops follow unless asked for', () => {
  const code = stop('a', '472');
  const rows = searchRows([place], { code, line: { name: '15', stops: [stop('b', '471')] }, named: [stop('c', '9')], explicit: false });
  assert.deepEqual(rows.map((row) => row.kind === 'section' ? `#${row.title}` : row.kind), ['#Fermata', 'stop', '#Linea 15 · fermate vicine', 'stop', '#Luoghi e indirizzi', 'place', '#Fermate', 'stop']);
  assert.equal(searchRowCount(rows), 4);
  const asked = searchRows([place], { code: null, line: null, named: [stop('c', '9')], explicit: true });
  assert.deepEqual(asked.map((row) => row.kind === 'section' ? `#${row.title}` : row.kind), ['#Fermate', 'stop', '#Luoghi e indirizzi', 'place']);
  assert.deepEqual(searchRows([place], { code: null, line: null, named: [], explicit: false }).map((row) => row.kind), ['place'], 'one kind needs no heading');
});

test('endpoint editors deduplicate code, line and name matches; a stop endpoint names its MATO source', () => {
  const a = stop('a', '1'); const b = stop('b', '2');
  assert.deepEqual(endpointStops({ code: a, line: { name: '15', stops: [a, b] }, named: [b], explicit: false }).map((item) => item.id), ['a', 'b']);
  const endpoint = stopAsPlace({ ...a, id: 'gtt:1', lines: ['15', '13'] }, '13');
  assert.deepEqual([endpoint.id, endpoint.name, endpoint.address, endpoint.category, endpoint.source], ['stop:gtt:1', '1 · PROVA', 'Linea 13', 'Fermata', 'MATO / 5T']);
});

test('the map pins every listed stop and frames name matches when they lead or nothing else matched', () => {
  const a = stop('a', '1'); const b = stop('b', '2');
  assert.deepEqual(searchMapStops({ code: null, line: null, named: [a, b], explicit: true }, 5), { pinned: [a, b], framed: [a, b] });
  assert.deepEqual(searchMapStops({ code: null, line: null, named: [a], explicit: false }, 0), { pinned: [a], framed: [a] });
  assert.deepEqual(searchMapStops({ code: null, line: null, named: [a], explicit: false }, 3), { pinned: [a], framed: [] }, 'places lead, so they are framed');
  assert.deepEqual(searchMapStops({ code: a, line: { name: '15', stops: [a, b] }, named: [], explicit: false }, 3), { pinned: [a, b], framed: [a, b] });
});
