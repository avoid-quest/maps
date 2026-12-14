import assert from 'node:assert/strict';
import test from 'node:test';
import type { Place, Stop } from '../../domain/types';
import { catalogStops } from '../../transit-data/stop-catalog';
import { initialTaskState, mapEndpoint, ORIGIN_LABELS, plannerTask, taskReducer } from '../app/task-model';
import { savedEndpoints } from './saved-endpoints';
import { endpointText } from './saved-journey';

const place = (id: string, latitude: number): Place => ({
  id, name: id, coordinate: { latitude, longitude: 7.68 }, source: 'Test', attributions: [],
});
const destination = place('Museo', 45.07);
const restaurant = place('Ristorante', 45.08);
const picking = taskReducer(initialTaskState, {
  type: 'beginRoute', viewport: restaurant.coordinate, destination, locating: false, mode: 'walk',
});

test('one saved choice starts a manual route, even at the placeholder viewport, and cannot be replaced by a late fix', () => {
  const task = plannerTask(picking)!;
  assert.equal(mapEndpoint(picking), 'origin');
  const choices = savedEndpoints(task, [
    destination, place('Altro nome del museo', 45.070005), restaurant, place('Doppione', 45.080001),
  ], []);
  assert.deepEqual(choices, [restaurant]);
  const route = taskReducer(picking, { type: 'setOriginPlace', place: choices[0]! });
  assert.equal(mapEndpoint(route), null);
  assert.deepEqual(plannerTask(route)?.origin, {
    coordinate: restaurant.coordinate, label: restaurant.name, ready: true, place: restaurant,
  });
  assert.equal(taskReducer(route, { type: 'originLocated', coordinate: destination.coordinate }), route);
  const nearby = place('Altro ingresso', 45.070015);
  for (const endpoint of ['origin', 'destination'] as const) {
    const editing = taskReducer(route, { type: 'editEndpoint', endpoint });
    const saved = [destination, restaurant, place('Ingresso', 45.080002), nearby];
    assert.deepEqual(savedEndpoints(plannerTask(editing)!, saved, []), [nearby]);
  }
});

test('an explicit map choice can be cancelled without losing a manual planning session', () => {
  const map = taskReducer(picking, { type: 'pickEndpoint', endpoint: 'origin' });
  assert.equal(plannerTask(map)?.mapPick, 'origin');
  assert.deepEqual(taskReducer(map, { type: 'back' }), picking);
});

test('recent choices keep the other endpoint out and yield each shared saved choice once', () => {
  const task = plannerTask(picking)!;
  const recent = savedEndpoints(task, [destination, restaurant, place('Altra scheda', 45.080001)], []);
  const other = place('Secondo ingresso', 45.08002);
  assert.deepEqual(recent, [restaurant]);
  assert.deepEqual(savedEndpoints(task, [restaurant, place('Locale', 45.080002), other], [], 8, recent), [other]);
  assert.deepEqual(savedEndpoints(task, [restaurant, other], [], 8, []), [restaurant, other]);
});

test('saved stop shortcuts use current catalog positions, keep opposite platforms distinct and remain visible after six saved places', () => {
  const stop = (code: string, latitude: number): Stop => ({
    id: 's' + code, code, name: 'Fermata ' + code + ' - CASTELLO', coordinate: { latitude, longitude: 7.68 }, lines: [],
  });
  const places = [place('stop:s471', 45.02), ...Array.from({ length: 10 }, (_, n) => place(String(n), 45.1 + n / 1000))];
  const outgoing = stop('471', 45.06);
  const incoming = stop('472', 45.0601);
  const choices = savedEndpoints(plannerTask(picking)!, places, [
    { current: null }, { current: stop('473', 45.07) }, { current: outgoing }, { current: incoming },
  ]);
  assert.deepEqual(choices.slice(0, 6), places.slice(1, 7));
  assert.deepEqual(choices.slice(6).map(item => [item.name, item.coordinate]), [
    ['471 · CASTELLO', outgoing.coordinate], ['472 · CASTELLO', incoming.coordinate],
  ]);
  assert.ok(choices.slice(6).every(item => item.source === 'GTT' && item.attributions.length));
});

test('an old pin never represents a live device fix, and a disputed branch is not suggested', () => {
  const pin = { ...place('point:45.05,7.68', 45.05), name: ORIGIN_LABELS.device };
  const disputed = {
    ...place('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33', 45.0732536315918),
    name: 'Carrefour Express Via Bertola 15/B - TORINO (TO)', address: 'Via Bertola 15/B, TORINO',
    coordinate: { latitude: 45.0732536315918, longitude: 7.672067165374756 },
    website: 'https://www.carrefour.it/punti-vendita/carrefour-express-torino-via-bertola-15b-3994.html',
  };
  assert.deepEqual(savedEndpoints(plannerTask(picking)!, [pin, disputed], []), [{ ...pin, name: ORIGIN_LABELS.savedDevice }]);
  assert.equal(pin.name, ORIGIN_LABELS.device);
});

test('more saved choices keep the first screen stable and eventually include every valid platform and pin', () => {
  const task = plannerTask(picking)!;
  const pins = Array.from({ length: 19 }, (_, n) => place(`point:${n}`, 45.1 + n / 1000));
  const platform = catalogStops().find(stop => stop.code === '478' && stop.lines.includes('24'))!;
  const stops = [{ current: null }, { current: platform, line: '24' },
    ...Array.from({ length: 12 }, (_, n) => ({
      current: { id: `test-${n}`, code: '14', name: 'Fermata', lines: [], coordinate: { latitude: 45.21 + n / 1000, longitude: 7.68 } },
    }))];
  const all = savedEndpoints(task, [...pins, destination, pins[0]!], stops, 100);
  assert.equal(all.length, 32);
  assert.equal(new Set(all.map(item => item.id)).size, 32);
  assert.match(all[6]!.address!, /^Linea 24 verso CNH IVECO/);
  for (const limit of [1, 6, 8, 9, 15, 16, 17, 24, 25, 32, 33]) {
    assert.deepEqual(savedEndpoints(task, pins, stops, limit), all.slice(0, limit));
  }
  assert.deepEqual(savedEndpoints(task, pins, [], 40), pins);
  assert.equal(savedEndpoints(task, [], stops, 40).length, 13);
  assert.deepEqual(savedEndpoints(task, pins, [{ current: null }], 10), pins.slice(0, 10));
});

test('swapping a restored trip keeps a named endpoint even when the planner only stored its coordinates', () => {
  const state = taskReducer(initialTaskState, {
    type: 'restoreJourney', origin: { label: 'Via Nizza 224', coordinate: restaurant.coordinate },
    destination, travel: { mode: 'bicycle', transitTime: { kind: 'now' } },
  });
  const swapped = taskReducer(state, { type: 'swapEndpoints' });
  const end = plannerTask(swapped)!.destination;
  assert.ok(end.id.startsWith('point:'));
  assert.equal(endpointText(end.name, end.coordinate, true), 'Via Nizza 224');
  const previous = plannerTask(taskReducer(swapped, { type: 'swapEndpoints' }))!.origin;
  assert.equal(endpointText(previous.label, previous.coordinate, true), 'Via Nizza 224');
  assert.equal(endpointText(ORIGIN_LABELS.map, restaurant.coordinate), '45.080000, 7.680000');
  assert.equal(endpointText(ORIGIN_LABELS.device, restaurant.coordinate, true), ORIGIN_LABELS.initial);
  assert.equal(endpointText(ORIGIN_LABELS.device, restaurant.coordinate), ORIGIN_LABELS.device);
});
