import test from 'node:test';
import assert from 'node:assert/strict';
import type { Stop } from '../domain/types';
import { searchMapStops, searchRows, searchRowCount, showsSearch } from '../features/search/search-rows';
import { catalogStops } from '../transit-data/stop-catalog';
import { distanceMeters } from './geo';
import { preparePlaceSearch, shouldSearchOnline } from './search';
import { endpointStops, isTransitQuery, nearbyNamedStops, prepareTransitSearch, searchTransit, stopTitle } from './transit-search';

const centre = { latitude: 45.0703, longitude: 7.6869 };

test('a typed stop code surfaces that stop, with or without the word fermata', () => {
  for (const query of ['472', 'fermata 472', 'Fermata 472', 'Fermata 472 - CASTELLO', 'fermata Castello 472',
    'fermata n. 472', 'fermata n°472', 'fermata nº 472', 'fermata numero 472', 'fermata num. 472',
    '472 - Castello', '472 Castello']) {
    assert.equal(isTransitQuery(query), true, query);
    const result = searchTransit(query, centre);
    assert.equal(result.code?.code, '472', query);
    assert.equal(result.code?.name, 'Fermata 472 - CASTELLO');
  }
  const short = searchTransit('47', centre).code;
  assert.ok(!short || short.code === '47', 'codes match whole, never as a prefix');
  assert.equal(searchTransit('fermata 472', centre).explicit, true);
  assert.equal(searchTransit('linea 472', centre).code, null, 'a line query is not a stop code');
  assert.equal(searchTransit('fermata 472 Lingotto', centre).code, null, 'a conflicting name cannot be ignored');
});

test('a stop code never matches part of a building number, but numbers can belong to a real stop name', () => {
  for (const query of ['fermata n. 15', 'fermata 472 Casale', 'fermata 472 Lingotto', 'fermata Casale N.47']) {
    assert.deepEqual(endpointStops(searchTransit(query, centre)), [], query);
  }
  assert.deepEqual(searchTransit('fermata Casale N.472', centre).named.map(stop => stop.code), ['1792']);
  assert.deepEqual(searchTransit('fermata 66 Martiri', centre).named.map(stop => stop.code).sort(), ['985', '986']);
  for (const code of ['132699', '133688']) {
    assert.equal(searchTransit(code, centre).code?.code, code);
    assert.equal(searchTransit('fermata numero ' + code, centre).code?.code, code);
  }
});

test('a line name offers that line’s nearest stops, nearest first', () => {
  for (const [query, name] of [['15', '15'], ['M1', 'M1'], ['m1', 'M1'], ['linea 4', '4']] as const) {
    const line = searchTransit(query, centre).line;
    assert.equal(line?.name, name, query);
    assert.ok(line!.stops.length > 0 && line!.stops.length <= 3);
    assert.ok(line!.stops.every((stop) => stop.lines.includes(name)));
  }
  assert.equal(searchTransit('Eataly', centre).line, null);
});

test('stop names match whole typed words; numbers never match inside names', () => {
  const named = searchTransit('lingotto', centre).named;
  assert.ok(named.length > 0 && named.every((stop) => /lingotto/i.test(stop.name)));
  assert.deepEqual(searchTransit('230', centre).named, []);
  assert.deepEqual(searchTransit('li', centre).named, []);
});

const stop = (id: string, code: string, lines: string[] = ['15']): Stop => ({ id, code, name: `Fermata ${code} - PROVA`, coordinate: centre, lines });
const place = { id: 'p', name: 'Luogo', coordinate: centre, source: 'Fixture', attributions: [] };

test('a direct stop code, line or nearby request can resolve before unrelated stop titles are read', () => {
  let titleReads = 0;
  const first = stop('a', '472');
  const other = { ...stop('b', '471'), get name() { titleReads++; return 'Fermata 471 - CENTRO'; } };
  const stops = [first, other];
  assert.equal(searchTransit('472', centre, stops).code, first);
  assert.equal(searchTransit('linea 15', centre, stops).line?.stops[1], other);
  assert.equal(searchTransit('fermate qui', centre, stops).named[1], other);
  assert.equal(titleReads, 0);
  assert.equal(searchTransit('fermata Centro', centre, stops).named[0], other);
  assert.equal(titleReads, 1);
  assert.equal(searchTransit('cent', centre, stops).named[0], other);
  assert.equal(titleReads, 1);
});

test('a repeated prefix and a shared title keep distinct platforms nearest first with stable ties', () => {
  const platform = (id: string, code: string, delta: number, title = 'PALAZZO PÀLAZZINA 12') => ({
    ...stop(id, code), name: `Fermata ${code} - ${title}`, coordinate: { ...centre, latitude: centre.latitude + delta },
  });
  const stops = [platform('d', '101', 0.003), platform('c', '102', 0.002), platform('b', '103', 0.001),
    platform('a', '104', 0.001), platform('e', '105', 0, 'PALAZZO PALAZZINA 120'), platform('f', '106', 0, 'P A')];
  const lookup = (query: string, center = centre) => searchTransit(query, center, stops).named.map(item => item.id);
  assert.deepEqual(lookup('fermata palazzin palazzo 12'), ['a', 'b', 'c']);
  assert.deepEqual(lookup('fermata palazzo 12', stops[0]!.coordinate), ['d', 'c', 'a']);
  assert.deepEqual(lookup('fermata palazzo 1'), []);
  assert.deepEqual(lookup('fermata P A'), ['f']);
});

test('rows lead with a typed code and line, then places; named stops follow unless asked for', () => {
  const code = stop('a', '472');
  const rows = searchRows([place], { code, line: { name: '15', stops: [stop('b', '471')] }, named: [stop('c', '9')], explicit: false });
  assert.deepEqual(rows.map((row) => row.kind === 'section' ? `#${row.title}` : row.kind), ['#Fermata', 'stop', '#Linea 15 · fermate vicine', 'stop', '#Luoghi e indirizzi', 'place', '#Fermate', 'stop']);
  assert.equal(searchRowCount(rows), 4);
  const asked = searchRows([place], { code: null, line: null, named: [stop('c', '9')], explicit: true });
  assert.deepEqual(asked.map((row) => row.kind === 'section' ? `#${row.title}` : row.kind), ['#Fermate', 'stop', '#Luoghi e indirizzi', 'place']);
  assert.deepEqual(searchRows([place], { code: null, line: null, named: [], explicit: false }).map((row) => row.kind), ['place'], 'one kind needs no heading');
});

test('one-character stop codes and lines open results; other single characters do not', () => {
  const four = searchTransit('4', centre);
  assert.ok(four.line, 'line 4 exists');
  assert.equal(showsSearch('4', four), true);
  assert.equal(showsSearch('x', searchTransit('x', centre)), false);
  assert.equal(showsSearch('ba', searchTransit('ba', centre)), true);
});

test('endpoint editors offer a line’s nearest stops, deduplicated with code and name matches', () => {
  for (const query of ['M1', 'linea 4']) {
    const stops = endpointStops(searchTransit(query, centre));
    assert.ok(stops.length > 0 && stops.length <= 3, query);
  }
  const a = stop('a', '1'); const b = stop('b', '2');
  assert.deepEqual(endpointStops({ code: a, line: { name: '15', stops: [a, b] }, named: [b], explicit: false }).map((item) => item.id), ['a', 'b']);
});

test('every recognised transit prefix and code-shaped token is a device-only query', () => {
  for (const query of ['472', 'fermata 472', 'stop 472', 'bus 15', 'tram 4', 'metro M1', 'linea 4', 'M1', '10N', 'Fermate Castello']) assert.equal(isTransitQuery(query), true, query);
  for (const query of ['Eataly', 'via nizza 230', 'porta nuova', 'bar 24']) assert.equal(isTransitQuery(query), false, query);
});

test('the map pins every listed stop and frames name matches when they lead or nothing else matched', () => {
  const a = stop('a', '1'); const b = stop('b', '2');
  assert.deepEqual(searchMapStops({ code: null, line: null, named: [a, b], explicit: true }, 5), { pinned: [a, b], framed: [a, b] });
  assert.deepEqual(searchMapStops({ code: null, line: null, named: [a], explicit: false }, 0), { pinned: [a], framed: [a] });
  assert.deepEqual(searchMapStops({ code: null, line: null, named: [a], explicit: false }, 3), { pinned: [a], framed: [] }, 'places lead, so they are framed');
  assert.deepEqual(searchMapStops({ code: a, line: { name: '15', stops: [a, b] }, named: [], explicit: false }, 3), { pinned: [a, b], framed: [a, b] });
  const castello = searchTransit('fermata castello', centre);
  assert.ok(castello.named.length > 0);
  assert.equal(searchMapStops(castello, 0).framed.length, castello.named.length);
});

test('metro stations, generic nearby requests and punctuated lines stay on device and return relevant stops', () => {
  for (const [q, name] of [['metro', 'M1'], ['metro 1', 'M1'], ['metropolitana', 'M1'], ['13+', '13+'], ['58/', '58/'], ['16 CS', '16 CS'], ['STAR2', 'STAR 2']] as const) {
    assert.equal(isTransitQuery(q), true, q);
    const answer = searchTransit(q, centre);
    assert.equal(answer.line?.name, name, q);
    assert.ok(answer.line!.stops.every(stop => stop.lines.includes(name)));
    assert.equal(answer.code, null, q);
  }
  for (const q of ['metro Porta Susa', 'metropolitana porta susa', 'metro M1 porta susa', 'M1 Porta Susa']) {
    assert.equal(isTransitQuery(q), true);
    assert.deepEqual(searchTransit(q, centre).named.map(stop => stop.name), ['METRO PORTA SUSA']);
  }
  for (const q of ['fermate', 'fermate vicino a me', 'fermate qui', 'fermate qui vicino', 'fermate qui intorno',
    'fermate in zona', 'fermate nei dintorni', 'fermate nelle vicinanze', 'mezzi vicino a me',
    'mezzi pubblici vicino a me', 'bus', 'bus near me', 'tram', 'tram intorno a me', 'fermate GTT',
    'vicino a me, fermate', 'fermate bus vicino a me', 'fermata del tram', 'fermate autobus',
    "fermata dell'autobus", 'fermate in questa zona', 'fermate nei pressi']) {
    assert.equal(isTransitQuery(q), true, q);
    const nearby = searchTransit(q, centre).named;
    assert.ok(nearby.length > 0 && nearby.every(stop => distanceMeters(centre, stop.coordinate) <= 1800), q);
    assert.deepEqual(searchTransit(q, { latitude: 45.46, longitude: 9.19 }).named, [], q);
  }
  assert.deepEqual(searchTransit('fermate GTT', centre), searchTransit('fermate', centre));
  assert.deepEqual(searchTransit('fermate bus vicino a me', centre), searchTransit('bus', centre));
  assert.equal(searchTransit('fermata GTT 472', centre).code?.code, '472');
});

test('a line with an area or proximity qualifier never falls through to unrelated building numbers', () => {
  for (const query of ['bus 4 a Torino', 'bus 4 Torino', 'linea 4 di Torino', 'fermate tram 4', 'fermate linea 4']) {
    assert.deepEqual(searchTransit(query, centre), searchTransit('linea 4', centre), query);
  }
  for (const query of ['bus 4 vicino a me', '4 vicino a me', 'fermate tram 4 qui vicino', 'linea 4 in zona',
    'vicino a me, linea 4', '4 near me', 'fermate 4 vicino a me']) {
    assert.ok(isTransitQuery(query), query);
    assert.deepEqual(searchTransit(query, centre), searchTransit('linea 4', centre), query);
    assert.deepEqual(endpointStops(searchTransit(query, { latitude: 45.46, longitude: 9.19 })), [], query);
  }
  assert.deepEqual(endpointStops(searchTransit('bus 4 Spagna', centre)), []);
  assert.deepEqual(searchTransit('13+ vicino a me', centre).line, searchTransit('13+', centre).line);
  assert.deepEqual(searchTransit('16 CS vicino a me', centre).line, searchTransit('16 CS', centre).line);
});

test('a metro qualifier on either side of a published station selects its GTT endpoint locally', () => {
  const stations = catalogStops().filter(stop => stop.lines.includes('M1'));
  assert.ok(stations.length);
  for (const station of stations) {
    const name = stopTitle(station).replace(/^METRO /i, '');
    for (const query of ['stazione metro ' + name, 'stazione metropolitana ' + name, 'stazione della metro di ' + name,
      'stazione M1 ' + name, name + ' metro', name + ' metropolitana', name + ' M1']) {
      const transit = searchTransit(query, centre);
      assert.equal(transit.explicit, true, query);
      assert.deepEqual(endpointStops(transit).map(stop => stop.id), [station.id], query);
      assert.equal(isTransitQuery(query), true, query);
      const search = preparePlaceSearch(query, centre, 'local-and-online');
      assert.equal(search.online, undefined, query);
      assert.deepEqual(search.local.places, [], query);
    }
  }
  for (const query of ['bar Metro', 'negozio Metro Torino', 'via Nizza 12', 'Piazza 18 Dicembre 1', 'Viale Marconi 22']) {
    assert.equal(isTransitQuery(query), false, query);
    assert.equal(shouldSearchOnline(query), true, query);
  }
});

test('station names on street signs and generic Italian metro requests resolve to the published M1', () => {
  for (const [query, name] of [
    ['metro 18 dicembre', 'XVIII DICEMBRE'], ['18 dicembre M1', 'XVIII DICEMBRE'],
    ['stazione metro Italia 61', 'ITALIA61'], ['Italia 61 metro', 'ITALIA61'],
    ['Principi d’Acaja metro', 'PRINCIPI ACAJA'], ['metro Principi di Acaja', 'PRINCIPI ACAJA'],
  ] as const) {
    assert.equal(isTransitQuery(query), true, query);
    assert.deepEqual(endpointStops(searchTransit(query, centre)).map(stop => stopTitle(stop)), ['METRO ' + name], query);
  }
  for (const query of ['stazione metro', 'stazioni metropolitana', 'stazioni della metropolitana', 'linea metropolitana',
    'linea 1 metro', 'metropolitana Torino', 'metro di Torino', 'stazioni metro a Torino']) {
    assert.equal(isTransitQuery(query), true, query);
    assert.deepEqual(searchTransit(query, centre), searchTransit('M1', centre), query);
  }
  for (const query of ['metro più vicina', 'fermata metro più vicina a me', 'stazioni metro vicine', 'stazioni M1 qui vicino']) {
    assert.equal(isTransitQuery(query), true, query);
    const nearby = endpointStops(searchTransit(query, centre));
    assert.ok(nearby.length && nearby.every(stop => stop.lines.includes('M1') && distanceMeters(centre, stop.coordinate) <= 1800), query);
    assert.deepEqual(endpointStops(searchTransit(query, { latitude: 45.46, longitude: 9.19 })), [], query);
  }
});

test('generic metro searches respect the map and explicit Turin or station requests can reach further', () => {
  const away = { latitude: 45.46, longitude: 9.19 };
  for (const query of ['metro', 'stazione metro', 'stazioni della metropolitana']) {
    assert.deepEqual(endpointStops(searchTransit(query, away)), [], query);
  }
  assert.equal(searchTransit('metro Torino', away).line?.name, 'M1');
  for (const query of ['Marconi metro Torino', 'Torino Marconi M1', 'stazione Marconi metro', 'Marconi stazione metro']) {
    assert.equal(shouldSearchOnline(query), false, query);
    assert.deepEqual(endpointStops(searchTransit(query, away)).map(stop => stop.code), ['8225'], query);
  }
  for (const query of ['Marconi M1 vicino a me', 'vicino a me Marconi metro']) {
    assert.equal(shouldSearchOnline(query), false, query);
    assert.deepEqual(endpointStops(searchTransit(query, centre)).map(stop => stop.code), ['8225'], query);
    assert.deepEqual(endpointStops(searchTransit(query, away)), [], query);
  }
});

test('timetable words keep the requested stop, direction or line variant and retain conflicting names', () => {
  for (const name of new Set(catalogStops().flatMap(stop => stop.lines))) {
    for (const query of ['orari ' + name, name + ' orari']) {
      assert.equal(shouldSearchOnline(query), false, query);
      assert.equal(searchTransit(query, centre).line?.name, name, query);
    }
  }
  for (const [query, expected] of [
    ['orari metro Marconi', 'metro Marconi'], ['orari della metropolitana di Torino', 'metro Torino'],
    ['orari Marconi M1', 'Marconi M1'], ['M1 verso Fermi orari', 'M1 verso Fermi'],
    ['orari fermata 472', 'fermata 472'], ['fermata 472 arrivi', 'fermata 472'], ['orari 472', '472'],
    ['orari linea 13+', 'linea 13+'], ['orari del tram 4 verso Lepanto', 'tram 4 verso Lepanto'],
  ] as const) {
    assert.equal(shouldSearchOnline(query), false, query);
    const result = searchTransit(query, centre);
    assert.ok(endpointStops(result).length, query);
    assert.deepEqual(result, searchTransit(expected, centre), query);
  }
  for (const query of ['orari fermata 472 Lingotto', 'orari metro Marconi Nizza', 'orari metro Marconi Milano']) {
    assert.deepEqual(endpointStops(searchTransit(query, centre)), [], query);
  }
  for (const query of ['orari Bar Metro', 'orari U2', 'orari via Marconi 22', 'orari farmacia Lingotto']) {
    assert.equal(isTransitQuery(query), false, query);
  }
});

test('explicit line searches support a boarding stop or an example destination without sending text online', () => {
  for (const [q, name] of [
    ['tram 4 verso Lepanto', '4'], ['linea 4 direzione Falchera', '4'], ['linea 15 Castello', '15'],
    ['linea 16 CS verso Porta Palazzo', '16 CS'], ['linea STAR 2 verso Porta Susa', 'STAR 2'],
    ['metro 1 direzione Bengasi', 'M1'], ['metro in direzione Bengasi', 'M1'], ['M1 verso Fermi', 'M1'],
    ['bus 4 a Torino', '4'], ['tram 4 in direzione Falchera', '4'],
  ] as const) {
    assert.equal(isTransitQuery(q), true, q);
    const line = searchTransit(q, centre).line;
    assert.equal(line?.name, name);
    assert.ok(line!.stops.length > 0 && line!.stops.every(stop => stop.lines.includes(name)));
    if (name === '15') assert.ok(line!.stops.every(stop => stop.name.includes('CASTELLO')));
  }
  assert.equal(searchTransit('linea 4 verso Lepanto', centre).line?.stops[0]?.code, '246');
  assert.equal(searchTransit('linea 4 verso Falchera', centre).line?.stops[0]?.code, '245');
  assert.equal(searchTransit('linea 13+ Castello', centre).line?.name, '13+');
  assert.equal(searchTransit('metro vicino a me', { latitude: 45.46, longitude: 9.19 }).line, null);
});

test('a direction after a bare line number returns the same stops as an explicit line request', () => {
  for (const [text, full] of [
    ['15 verso Brissogne', 'linea 15 verso Brissogne'], ['4 dir. Falchera', 'linea 4 direzione Falchera'],
    ['15 → Brissogne', 'linea 15 verso Brissogne'], ['4 -> Falchera', 'linea 4 verso Falchera'],
    ['4 bus verso Falchera', 'linea 4 verso Falchera'], ['4 in direzione Falchera', 'linea 4 verso Falchera'],
    ['16 CS per Porta Palazzo', 'linea 16 CS verso Porta Palazzo'],
    ['STAR 2 verso Porta Susa', 'linea STAR 2 verso Porta Susa'], ['13+ fermata Castello', 'linea 13+ Castello'],
    ['GTT 15 verso Brissogne', 'linea 15 verso Brissogne'],
  ] as const) {
    assert.equal(isTransitQuery(text), true, text);
    const result = searchTransit(text, centre);
    assert.equal(result.explicit, true, text);
    assert.ok(result.line, text);
    assert.deepEqual(result.line, searchTransit(full, centre).line, text);
  }
  for (const text of ['15 Via Brissogne', '4 Torri', 'Bar 15', '16 case', '15 marzo', '2 Via del Porto']) {
    assert.equal(isTransitQuery(text), false, text);
  }
});

test('line 4 outranks an unrelated stop 4 for a short bare number, keeping the code available as a route endpoint', () => {
  const ambiguous = searchTransit('4', centre);
  assert.equal(ambiguous.preferLine, true);
  assert.equal(ambiguous.code?.code, '4');
  const stops = endpointStops(ambiguous);
  assert.equal(stops[0], ambiguous.line!.stops[0]);
  assert.ok(stops.includes(ambiguous.code!));
  const explicit = searchTransit('fermata 4', centre);
  assert.deepEqual(endpointStops(explicit), [ambiguous.code!]);
  assert.equal(explicit.line, null);
  assert.deepEqual(endpointStops(searchTransit('fermate 4', centre)), stops);
  assert.deepEqual(endpointStops(searchTransit('fermate 4 vicino a me', ambiguous.code!.coordinate)), [ambiguous.code!],
    'near Brunelleschi the matching code is in range even though line 4 is not');
});

test('a synchronous search can overtake preparation, and a package switch cannot revive the old index', async () => {
  const { adoptCatalog } = await import('../transit-data/stop-catalog');
  const { fixtureReader } = await import('../transit-data/test-support/fixture');
  const { timetableService } = await import('../transit-data/runtime');
  const bundled = (await timetableService.current()).reader;
  try {
    await adoptCatalog(fixtureReader());
    const preparing = prepareTransitSearch();
    assert.equal(prepareTransitSearch(), preparing, 'the main field and endpoint editor share one preparation');
    assert.equal(searchTransit('fermata 101', centre).code?.id, 'A');
    assert.equal(searchTransit('metro paradiso', centre).named[0]?.id, 'M2');
    assert.equal(searchTransit('Paradiso M1', centre).named[0]?.id, 'M2');
    assert.equal(isTransitQuery('Marconi M1'), false);
    const paradiso = { latitude: 45.076, longitude: 7.61 };
    assert.deepEqual(nearbyNamedStops('Metro Paradiso', paradiso).map(item => item.id), ['M2']);
    await adoptCatalog(bundled);
    await Promise.all([preparing, prepareTransitSearch()]);
    assert.equal(searchTransit('fermata 472', centre).code?.id, '3019');
    assert.notEqual(searchTransit('metro paradiso', centre).named[0]?.id, 'M2');
    assert.equal(isTransitQuery('Marconi M1'), true);
    assert.ok(!nearbyNamedStops('Metro Paradiso', paradiso).some(item => item.id === 'M2'));
    assert.equal(searchTransit('tram 4 verso Lepanto', centre).line?.stops[0]?.code, '246');
  } finally { await adoptCatalog(bundled); }
});
