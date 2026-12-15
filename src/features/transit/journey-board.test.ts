import assert from 'node:assert/strict';
import test from 'node:test';
import type { RouteLeg, RoutePlan, Stop } from '../../domain/types';
import { journeyBoardEvent } from './journey-board';

const now = Date.parse('2026-12-14T10:37:00Z');
const depart = Date.parse('2026-12-14T12:49:00Z');
const arrive = Date.parse('2026-12-14T13:00:00Z');
const from: Stop = { id: 'gtt:52', code: '52', name: 'BIGLIERI', coordinate: { latitude: 45.0302, longitude: 7.6512 }, lines: ['18'] };
const to: Stop = { id: 'gtt:2604', code: '2604', name: 'STAZIONE LINGOTTO', coordinate: { latitude: 45.0265, longitude: 7.6575 }, lines: ['18'] };
const endpoint = (stop: Stop) => ({ ...stop, id: 'mato:' + stop.id });
const ride: RouteLeg = {
  id: 'outbound', line: '18', headsign: 'MIRAFIORI SUD', mode: 'bus',
  from: from.name, to: to.name, fromStop: endpoint(from), toStop: endpoint(to),
  transitLeg: true, interlineWithPreviousLeg: false, timingStatus: 'scheduled',
  departureAt: depart, arrivalAt: arrive, durationSeconds: 660, distanceMeters: 2000, realTime: false, geometry: [], steps: [],
};
const plan: RoutePlan = {
  id: 'afternoon', mode: 'transit', distanceMeters: 2000, durationSeconds: 660,
  walkingDurationSeconds: 0, walkingDistanceMeters: 0, waitingDurationSeconds: 0,
  transferCount: 0, geometry: [], legs: [ride], source: 'MATO', warnings: [], fetchedAt: now,
};

test('a scheduled board from the journey names the chosen boarding or alighting, independently of upcoming departures', () => {
  const boarding = journeyBoardEvent(plan, from, now);
  assert.equal(boarding?.title, 'Viaggio · Salita 13:49 · Linea 18');
  assert.equal(boarding.direction, 'Verso MIRAFIORI SUD');
  assert.equal(boarding.status, 'Orario programmato');
  assert.equal(boarding.tone, 'scheduled');
  assert.equal(journeyBoardEvent(plan, to, now)?.title, 'Viaggio · Discesa 14:00 · Linea 18');
  const earlier = { ...ride, departureAt: depart - 900_000 };
  assert.equal(journeyBoardEvent({ ...plan, legs: [earlier] }, from, now)?.title, 'Viaggio · Salita 13:34 · Linea 18');
});

test('only one actual stop visit may supply context, never a guess from the name, line, or map proximity', () => {
  const board = (...legs: RouteLeg[]) => journeyBoardEvent({ ...plan, legs }, from, now);
  assert.equal(board({ ...ride, fromStop: endpoint(to) }), undefined);
  assert.equal(board({ ...ride, fromStop: { ...endpoint(from), id: 'other:52' } }), undefined);
  assert.equal(board({ ...ride, fromStop: { ...endpoint(from), coordinate: to.coordinate } }), undefined);
  assert.equal(board({ ...ride, interlineWithPreviousLeg: true }), undefined);
  assert.equal(board({ ...ride, transitLeg: false, mode: 'walk' }), undefined);
  assert.equal(board(ride, { ...ride, id: 'return', fromStop: endpoint(to), toStop: endpoint(from) }), undefined);
  assert.equal(journeyBoardEvent(plan, { ...from, coordinate: to.coordinate }, now), undefined);
  assert.equal(journeyBoardEvent(null, from, now), undefined);
});

test('a trip plan keeps its own day, freshness, cancellation and timing uncertainty on the board', () => {
  const board = (fields: Partial<RouteLeg>, time = now, archived = false) =>
    journeyBoardEvent({ ...plan, legs: [{ ...ride, ...fields }] }, from, time, archived)!;
  assert.match(board({ departureAt: depart + 86_400_000 }).title, /Domani 13:49/);
  assert.match(board({ timingStatus: 'cancelled' }).title, /cancellata/);
  assert.doesNotMatch(board({ timingStatus: 'cancelled' }).title, /salita/i);
  assert.equal(board({ timingStatus: 'unknown' }).tone, 'caution');
  assert.equal(board({ timingStatus: 'prediction' }).status, 'Previsione MATO');
  assert.match(board({ timingStatus: 'prediction' }, now + 121_000).status, /da aggiornare/);
  assert.match(board({ timingStatus: 'prediction' }, now, true).status, /da aggiornare/);
  assert.match(board({}, depart + 90_000).status, /passato/);
  assert.match(board({}, now, true).status, /da aggiornare/);
  assert.doesNotMatch(board({ line: undefined, headsign: undefined }).title, /undefined|18/);
});
