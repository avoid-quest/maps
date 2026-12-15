import test from 'node:test';
import assert from 'node:assert/strict';
import areaCastello from '../../../tests/fixtures/mato/area-castello.json';
import { parseAreaStops } from '../../services/mato-transit';
import { stopAsPlace } from '../../services/transit-search';
import { nearestRailPilotStations } from '../../services/transitous-stations';
import { nearbyRows, nearbyStopSubtitle, stopDescription, stopTitle } from './stop-labels';

const center = { latitude: 45.0709, longitude: 7.6858 };
const stops = parseAreaStops(areaCastello.data as never).slice(0, 15);

test('nearby transport puts the closest MATO stops first and keeps a nearby railway station reachable', () => {
  const rail = nearestRailPilotStations(center, { radiusMeters: 3000 });
  const rows = nearbyRows(stops, rail, { kind: 'map', coordinate: center });
  assert.equal(rows.length, stops.length + rail.length);
  assert.deepEqual(rows.slice(0, 3).map(row => 'stop' in row && row.stop.code), ['471', '472', '409']);
  assert.ok(rows.every((row, i) => row.distance.meters >= (rows[i - 1]?.distance.meters ?? 0)));
  assert.ok(rows.every(row => row.distance.note === 'dal centro mappa'));
  const reOrdered = nearbyRows(stops, rail, { kind: 'device', accuracy: 12, coordinate: rail[0]!.coordinate });
  assert.equal(reOrdered[0]?.distance.meters, 0);
  assert.ok('station' in reOrdered[0]!);
  assert.ok(reOrdered.every(row => row.distance.note === null));
});

test('both sides of a street keep their own codes, lines and endpoint names', () => {
  const [a, b] = stops.filter(stop => stopTitle(stop) === 'CASTELLO');
  assert.deepEqual([a!.code, b!.code], ['471', '472']);
  assert.equal(stopDescription(a!).subtitle, 'Fermata 471 · 13, 13+, 15, 55, 56, 3990 +7');
  assert.equal(stopDescription(a!, '15').subtitle, 'Fermata 471 · linea 15');
  assert.equal(stopDescription(a!).mode, 'tram');
  assert.equal(stopAsPlace(a!).name, '471 · CASTELLO');
  assert.equal(stopAsPlace(b!, '15').address, 'Linea 15');
  assert.match(stopAsPlace(b!, 'non presente').address!, /^Linee 13, 13\+/);
  assert.equal(nearbyStopSubtitle({ code: '', lines: ['M1'] }), 'Fermata · M1');
  assert.equal(nearbyStopSubtitle({ code: '1', lines: 'ABCDEFGH'.split('') }), 'Fermata 1 · A, B, C, D, E, F +2');
  assert.equal(stopTitle({ code: '472', name: 'Fermata 472 - CASTELLO' }), 'CASTELLO', 'saves from earlier versions');
  assert.equal(stopTitle({ code: '73', name: 'Fermata 123 - ALTRO' }), 'Fermata 123 - ALTRO');
});
