import test from 'node:test';
import assert from 'node:assert/strict';
import type { Place, SearchResult } from '../../domain/types';
import { searchLocalResult } from '../../services/search';
import { searchTransit, stopTitle } from '../../services/transit-search';
import { lineType } from '../../transit-data/stop-catalog';
import { railBoardShortcut, searchMapStops, searchRowCount, searchRows, stopsAfter, withBoardingPoints } from './search-rows';

const center = { latitude: 45.0703, longitude: 7.6869 };

test('only an explicit rail timetable result offers the corresponding board', () => {
  for (const [query, event] of [
    ['Arrivi treni Porta Nuova', 'arrival'], ['Porta Susa arrivi', 'arrival'],
    ['orari treni', 'departure'], ['partenze Porta Susa', 'departure'],
  ] as const) {
    const place = searchLocalResult(query, center).places[0]!;
    const action = railBoardShortcut(place, query);
    assert.equal(action?.event, event);
    assert.equal(action?.station.name, place.name);
    assert.equal(action?.label, event === 'arrival' ? 'Arrivi · Transitous' : 'Partenze · Transitous');
    assert.equal(railBoardShortcut(place, place.name), undefined);
    assert.equal(railBoardShortcut({ ...place, id: 'rail:unknown' }, query), undefined);
    assert.equal(railBoardShortcut({ ...place, id: 'osm:N:1' }, query), undefined);
  }
});

test('a short number shared with a line frames its boarding points and keeps the separate stop code reachable', () => {
  const transit = searchTransit('4', center);
  assert.ok(transit.code && transit.line);
  const rows = searchRows([], transit, '4');
  const stops = rows.filter(row => row.kind === 'stop');
  assert.equal(stops[0]?.line, '4');
  assert.equal(stops.at(-1)?.stop.code, '4');
  assert.equal(stops.at(-1)?.line, undefined);
  const map = searchMapStops(transit, 0);
  assert.deepEqual(map.framed, transit.line.stops);
  assert.ok(map.pinned.includes(transit.code));
  const explicit = searchTransit('fermata 4', center);
  assert.deepEqual(searchMapStops(explicit, 0).framed, [transit.code]);
});

test('nearby, exactly named stops stay reachable in long search lists and endpoint suggestions', () => {
  for (const term of ['Porta Nuova', 'Porta Susa', 'Torino Porta Susa', 'Castello', 'Castello Torino', 'Mole']) {
    const { places } = searchLocalResult(term, center);
    const transit = searchTransit(term, center);
    const rows = searchRows(places, transit, term);
    const actionable = rows.filter(row => row.kind !== 'section');
    const split = term.startsWith('Castello') ? 1 : 2;
    assert.equal(stopsAfter(places, transit, term), split, term);
    assert.equal(actionable[0]?.kind, 'place', term);
    assert.equal(actionable[split]?.kind, 'stop', term);
    assert.equal(searchRowCount(rows), places.length + transit.named.length);
    assert.equal(new Set(rows.map(row => row.key)).size, rows.length);
    assert.deepEqual(rows.flatMap(row => row.kind === 'place' ? [row.place.id] : []), places.map(place => place.id));
  }
  const { places } = searchLocalResult('Porta Nuova', center);
  const transit = searchTransit('Porta Nuova', center);
  assert.equal(stopsAfter(places, transit, 'Porta Nu'), places.length);
  assert.equal(stopsAfter(places.map(item => ({ ...item, coordinate: { latitude: 45.46, longitude: 9.19 } })), transit, 'Porta Nuova'), places.length);
});

test('only an actionable boarding point of the same type at the same stop replaces a geocoder duplicate', () => {
  const transit = searchTransit('Porta Nuova', center);
  const stop = transit.named.find(item => item.lines.some(line => lineType(line) === 3))!;
  const pin: Place = {
    id: 'osm:N:1', name: stopTitle(stop), category: 'bus_stop', coordinate: stop.coordinate,
    source: 'Photon / OpenStreetMap', attributions: ['© OpenStreetMap contributors · ODbL'],
  };
  const keep = [
    { ...pin, id: 'osm:N:2', category: 'pharmacy' }, { ...pin, id: 'osm:N:3', category: 'station' },
    { ...pin, id: 'osm:N:4', coordinate: center }, { ...pin, id: 'osm:N:5', name: 'Altra fermata' },
  ];
  const result: SearchResult = { ...searchLocalResult('', center), places: [pin, ...keep] };
  assert.deepEqual(withBoardingPoints(result, transit).places, keep);
  assert.equal(withBoardingPoints(result, { ...transit, named: [{ ...stop, lines: ['M1'] }] }), result);
});

test('only a closely coincident street platform gives way to a stop with departures', () => {
  const transit = searchTransit('Castello', center);
  const stop = transit.named[0]!;
  const pin: Place = {
    id: 'osm:N:1', name: stopTitle(stop), category: 'platform', coordinate: stop.coordinate,
    source: 'Photon / OpenStreetMap', attributions: ['© OpenStreetMap contributors · ODbL'],
  };
  const nearby = { ...pin, id: 'osm:N:2', coordinate: { ...pin.coordinate, latitude: pin.coordinate.latitude + 0.0004 } };
  const result = { ...searchLocalResult('', center), places: [pin, nearby] };
  assert.deepEqual(withBoardingPoints(result, { ...transit, named: [stop] }).places, [nearby]);
  assert.equal(withBoardingPoints(result, { ...transit, named: [{ ...stop, lines: ['M1'] }] }), result);
});
