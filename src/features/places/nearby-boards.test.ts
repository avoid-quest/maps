import assert from 'node:assert/strict';
import test from 'node:test';
import { getNearbyStops } from '../../services/transit';
import { initialTaskState, taskReducer, topTask } from '../app/task-model';
import { matchingStop, renderedPlace } from '../map/map-selection';
import { nearbyBoards } from './nearby-boards';

// Public OpenFreeMap labels around Turin, replayed against the local stop catalog.
function label(name: string, subclass: string, latitude: number, longitude: number) {
  const coordinates: [number, number] = [longitude, latitude];
  return renderedPlace([{ properties: { name, subclass }, geometry: { type: 'Point', coordinates } }], coordinates)!;
}

test('an ambiguous tram ring keeps both directions, with distances from the tapped point', () => {
  const place = label('Emilia', 'tram_stop', 45.081957, 7.68705);
  assert.equal(matchingStop(place, getNearbyStops(place.coordinate)), null);
  const { stops } = nearbyBoards(place)!;
  assert.deepEqual(stops.map(row => row.stop.code), ['236', '1217', '1216']);
  assert.deepEqual(stops.map(row => Math.round(row.distanceMeters)), [3, 14, 29]);
  assert.match(stops[0]!.subtitle, /4 → FALCHERA/);
  assert.match(stops[2]!.subtitle, /4 → LEPANTO/);
  assert.ok(stops[2]!.stop.lines.includes('11'), 'a tram hint never filters the actual stop');
  const opened = taskReducer(initialTaskState, { type: 'openPlace', place });
  const board = taskReducer(opened, { type: 'openStop', stop: stops[2]!.stop, fromPlace: true });
  assert.deepEqual(topTask(taskReducer(board, { type: 'back' })), { kind: 'place', place });
});

test('a point beyond the strict match radius offers a board without assuming an exact match', () => {
  const place = label('Giardini Reali', 'tram_stop', 45.072562, 7.689968);
  assert.equal(matchingStop(place, getNearbyStops(place.coordinate)), null);
  const rows = nearbyBoards(place)!.stops;
  assert.deepEqual(rows.map(row => row.stop.code), ['357']);
  assert.equal(Math.round(rows[0]!.distanceMeters), 29);
  assert.equal(nearbyBoards({ ...place, category: 'park' }), null);
  assert.equal(nearbyBoards({ ...place, coordinate: { latitude: 45.46, longitude: 9.19 } }), null);
});

test('a metro label prioritizes its platform over closer surface stops, preserving scheduled status', () => {
  const place = label('stazione di Porta Susa', 'subway', 45.070649, 7.665297);
  const boards = nearbyBoards(place)!;
  assert.equal(boards.station, undefined, 'the metro label does not identify a rail station');
  const [platform, bus] = boards.stops;
  assert.equal(platform!.stop.code, '8221');
  assert.match(platform!.subtitle, /M1 · Solo orari programmati/);
  assert.ok(bus!.distanceMeters < platform!.distanceMeters);
  const entrance = label('Porta Susa C', 'subway_entrance', 45.071952, 7.666365);
  // An entrance can be farther from its platform than the next station.
  assert.deepEqual(nearbyBoards(entrance)!.stops.slice(0, 2).map(row => row.stop.code), ['8221', '8220']);
});

test('rail board links require the right name, transport kind and a nearby verified station', () => {
  const place = label('stazione di Torino Porta Susa', 'station', 45.071577, 7.665855);
  const { station } = nearbyBoards(place)!;
  assert.equal(station?.key, 'torino-porta-susa');
  assert.equal(Math.round(station!.distanceMeters), 301);
  assert.equal(nearbyBoards({ ...place, name: 'Torino Porta Nuova' })?.station, undefined);
  assert.equal(nearbyBoards({ ...place, category: 'bus_station' })?.station, undefined);
  assert.equal(nearbyBoards({ ...place, id: 'rail:torino-porta-susa' }), null, 'a direct station already has a board link');
  assert.equal(nearbyBoards({ ...place, coordinate: { latitude: 45.06, longitude: 7.68 } })?.station, undefined);
});
