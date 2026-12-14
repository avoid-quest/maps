import test from 'node:test';
import assert from 'node:assert/strict';
import { getNearbyStops } from '../../services/transit';
import { nearbyNamedStops, searchTransit, stopAsPlace } from '../../services/transit-search';
import { nearestRailPilotStations } from '../../services/transitous-stations';
import { lineDestinations } from '../../transit-data/stop-catalog';
import { nearbyRows, stopDescription, stopTitle } from './stop-labels';

const center = { latitude: 45.0709, longitude: 7.6858 };

test('nearby transport puts the closest stops first and keeps a nearby railway station reachable', () => {
  const stops = getNearbyStops(center, { limit: 15 });
  const rail = nearestRailPilotStations(center, { radiusMeters: 3000 });
  const rows = nearbyRows(stops, rail, { kind: 'map', coordinate: center });
  assert.equal(rows.length, stops.length + rail.length);
  assert.deepEqual(rows.slice(0, 2).map(row => 'stop' in row && row.stop.code), ['471', '472']);
  assert.ok(rows.every((row, i) => row.distance.meters >= (rows[i - 1]?.distance.meters ?? 0)));
  assert.ok(rows.every(row => row.distance.note === 'dal centro mappa'));
  const reOrdered = nearbyRows(stops, rail, { kind: 'device', accuracy: 12, coordinate: rail[0]!.coordinate });
  assert.equal(reOrdered[0]?.distance.meters, 0);
  assert.ok('station' in reOrdered[0]!);
  assert.ok(reOrdered.every(row => row.distance.note === null));
});

test('the same label on opposite sides of a street preserves both boarding choices, codes and distinct directions', () => {
  const matches = nearbyNamedStops('Castello', center);
  assert.deepEqual(matches.map(stop => stop.code), ['471', '472']);
  assert.ok(matches.every(stop => stopTitle(stop) === 'CASTELLO'));
  const [a, b] = matches.map(stop => stopDescription(stop, '15'));
  assert.match(a!.subtitle, /Fermata 471 · verso SASSI/);
  assert.match(b!.subtitle, /Fermata 472 · verso BORGATA LESNA/);
  assert.equal(a!.mode, 'tram');
  assert.equal(stopAsPlace(matches[0]!).name, '471 · CASTELLO');
  assert.equal(stopAsPlace(matches[1]!).name, '472 · CASTELLO');
  assert.match(stopAsPlace(matches[0]!, '15').address!, /Linea 15 verso SASSI/);
  assert.match(stopAsPlace(matches[1]!, '15').address!, /Linea 15 verso BORGATA LESNA/);
  assert.match(stopAsPlace(matches[1]!, 'non presente').address!, /Linea 13 verso PARELLA/);
  assert.deepEqual(nearbyNamedStops('Castello', { latitude: 45.18, longitude: 7.6 }), [], 'a map label must be near the stop');
  assert.deepEqual(nearbyNamedStops('Cast', center), [], 'prefixes do not identify a map feature');
  assert.equal(stopTitle({ code: '73', name: 'Fermata 123 - ALTRO' }), 'Fermata 123 - ALTRO');
});

test('a line query can reach the opposite direction when the three closest stops all face one way', () => {
  const answer = searchTransit('tram 4', center);
  assert.equal(answer.line?.name, '4');
  const stops = answer.line!.stops;
  assert.equal(stops[0]?.code, '245');
  assert.equal(stops.length, 3);
  assert.ok(stops.every(stop => stop.lines.includes('4')));
  assert.ok(new Set(stops.flatMap(stop => lineDestinations(stop, '4'))).size > 1);
  assert.ok(stops.some(stop => stop.code === '246'));
});

test('variation in headsigns is not evidence that a return direction is already offered', () => {
  const stops = searchTransit('bus 11', center).line?.stops ?? [];
  const destinations = stops.flatMap(stop => lineDestinations(stop, '11'));
  assert.ok(destinations.some(name => name.includes('VENARIA')));
  assert.ok(destinations.some(name => name.includes('CROCETTA')), 'show the nearby return trip instead of a second Venaria terminus');
});
