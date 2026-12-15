import assert from 'node:assert/strict';
import test from 'node:test';
import areaCastello from '../../../tests/fixtures/mato/area-castello.json';
import areaPortaNuova from '../../../tests/fixtures/mato/area-porta-nuova.json';
import type { Stop } from '../../domain/types';
import { parseAreaStops } from '../../services/mato-transit';
import { initialTaskState, taskReducer, topTask } from '../app/task-model';
import { matchingStop, renderedPlace } from '../map/map-selection';
import { nearbyBoards, wantsNearbyBoards } from './nearby-boards';

// Public OpenFreeMap labels, replayed against recorded MATO stops around them.
function label(name: string, subclass: string, latitude: number, longitude: number) {
  const coordinates: [number, number] = [longitude, latitude];
  return renderedPlace([{ properties: { name, subclass }, geometry: { type: 'Point', coordinates } }], coordinates)!;
}
const castello = parseAreaStops(areaCastello.data as never);
const portaNuova = parseAreaStops(areaPortaNuova.data as never);

test('a stop label with two platforms keeps both, with distances from the tapped point', () => {
  const place = label('Castello', 'bus_stop', 45.07052, 7.68515);
  assert.equal(wantsNearbyBoards(place), true);
  assert.equal(matchingStop(place, castello), null, 'two same-name platforms are never silently chosen');
  const { stops } = nearbyBoards(place, castello)!;
  assert.deepEqual(stops.map(row => row.stop.code), ['472', '471'], 'nearest to the tapped point first');
  assert.ok(stops.every(row => row.distanceMeters < 30));
  assert.equal(stops[1]!.title, '471 · CASTELLO');
  assert.match(stops[1]!.subtitle, /^Fermata 471 · 13, 13\+/);
  const opened = taskReducer(initialTaskState, { type: 'openPlace', place });
  const board = taskReducer(opened, { type: 'openStop', stop: stops[1]!.stop, fromPlace: true });
  assert.deepEqual(topTask(taskReducer(board, { type: 'back' })), { kind: 'place', place });
});

test('a unique coincident label opens its stop; without known stops it lists nothing yet', () => {
  const place = label('Castello Cap', 'tram_stop', 45.07072, 7.68681);
  assert.equal(matchingStop(place, castello)?.code, '409');
  assert.equal(nearbyBoards(place, []), null, 'no answer yet, no invented board');
  assert.equal(nearbyBoards({ ...place, category: 'park' }, castello), null);
  assert.equal(nearbyBoards({ ...place, coordinate: { latitude: 45.46, longitude: 9.19 } }, castello), null);
});

test('a label beyond the exact match radius offers nearby boards without assuming a match', () => {
  const place = label('Porta Nuova', 'bus_stop', 45.0617, 7.6784);
  const rows = nearbyBoards(place, portaNuova)!.stops;
  assert.ok(rows.length >= 1 && rows.length <= 3);
  assert.ok(rows.every(row => row.distanceMeters <= 200));
  assert.ok(!rows.some(row => row.stop.id.startsWith('2:')), 'rail stays with its own board');
});

test('a metro label prefers metro platforms over closer surface stops', () => {
  const platform: Stop = { id: 'gtt:8221', code: '8221', name: 'METRO PORTA SUSA', coordinate: { latitude: 45.07258, longitude: 7.66555 }, lines: ['M1'], mode: 'metro' };
  const bus: Stop = { id: 'gtt:1', code: '1', name: 'PORTA SUSA', coordinate: { latitude: 45.07065, longitude: 7.66531 }, lines: ['10'], mode: 'bus' };
  const place = label('stazione di Porta Susa', 'subway', 45.070649, 7.665297);
  const boards = nearbyBoards(place, [bus, platform])!;
  assert.equal(boards.station, undefined, 'the metro label does not identify a rail station');
  assert.deepEqual(boards.stops.map(row => row.stop.code), ['8221', '1']);
  assert.ok(boards.stops[1]!.distanceMeters < boards.stops[0]!.distanceMeters);
});

test('rail board links require the right name, transport kind and a nearby verified station', () => {
  const place = label('stazione di Torino Porta Susa', 'station', 45.071577, 7.665855);
  const { station } = nearbyBoards(place, [])!;
  assert.equal(station?.key, 'torino-porta-susa');
  assert.equal(Math.round(station!.distanceMeters), 301);
  assert.equal(nearbyBoards({ ...place, name: 'Torino Porta Nuova' }, [])?.station, undefined);
  assert.equal(nearbyBoards({ ...place, category: 'bus_station' }, [])?.station, undefined);
  assert.equal(nearbyBoards({ ...place, id: 'rail:torino-porta-susa' }, []), null, 'a direct station already has a board link');
  assert.equal(wantsNearbyBoards({ ...place, id: 'rail:torino-porta-susa' }), false);
});
