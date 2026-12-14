import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { idleNavigation, type NavigationSnapshot } from '../../domain/navigation';
import type { Coordinate, RouteLeg, RoutePlan } from '../../domain/types';
import { createJourneyStopMatcher } from '../../services/transit-stop-matching';
import { boardingMarkers, transitLegBounds, transitMapGeometry, transitTarget } from './transit-map';

const origin = { latitude: 45.07, longitude: 7.68 };
const board = { latitude: 45.065, longitude: 7.678 };
const alight = { latitude: 45.06, longitude: 7.663 };
const change = { latitude: 45.059, longitude: 7.662 };
const next = { latitude: 45.05, longitude: 7.65 };
const destination = { latitude: 45.047, longitude: 7.649 };
const stop = (name: string, coordinate: Coordinate) => ({ id: name, name, coordinate });
function leg(index: number, from: string, to: string, geometry: Coordinate[], transitLeg: boolean): RouteLeg {
  return {
    id: String(index), mode: transitLeg ? 'bus' : 'walk', from, to, transitLeg, geometry, steps: [],
    timingStatus: 'scheduled', distanceMeters: 100, durationSeconds: 100, realTime: false, interlineWithPreviousLeg: false,
  };
}
const plan: RoutePlan = {
  id: 'public-transfer', mode: 'transit', distanceMeters: 500, durationSeconds: 500,
  walkingDurationSeconds: 300, walkingDistanceMeters: 300, waitingDurationSeconds: 0, transferCount: 1,
  geometry: [origin, board, alight, change, next], source: 'MATO / 5T', fetchedAt: 100, warnings: [],
  legs: [
    { ...leg(0, 'Partenza', 'A', [origin, board], false), toStop: stop('A', board) },
    { ...leg(1, 'A', 'B', [board, alight], true), fromStop: stop('A', board), toStop: stop('B', alight) },
    { ...leg(2, 'B', 'C', [], false), fromStop: stop('B', alight), toStop: stop('C', change) },
    { ...leg(3, 'C', 'D', [change, next], true), fromStop: stop('C', change), toStop: stop('D', next) },
    leg(4, 'D', 'Destinazione', [], false),
  ],
};
function session(phase: NonNullable<NavigationSnapshot['transit']>['phase'], index: number, indices = [index]): NavigationSnapshot {
  return {
    ...idleNavigation, revision: 1, sessionId: 'trip', mode: 'transit', manualTransit: true, status: 'navigating', destination,
    transit: { phase, legCount: 5, legIndex: index, sourceLegIndices: indices, timingStatus: 'scheduled', fetchedAt: plan.fetchedAt,
      canConfirmWalking: false, canConfirmBoarding: false, canConfirmAlighting: false },
  };
}

test('disjoint MATO legs stay separate and missing walks never become straight routes', () => {
  const traces = transitMapGeometry(plan.legs);
  assert.equal(traces?.type, 'MultiLineString');
  assert.deepEqual(traces?.walking, [true, false, false], 'omitted transfers do not shift subsequent trace styles');
  assert.deepEqual(traces?.coordinates, [
    [[7.68, 45.07], [7.678, 45.065]],
    [[7.678, 45.065], [7.663, 45.06]],
    [[7.662, 45.059], [7.65, 45.05]],
  ]);
  assert.equal(transitMapGeometry([plan.legs[2]!, leg(0, 'D', 'E', [origin], false)]), null);
  assert.equal(transitMapGeometry([leg(0, 'A', 'B', [board, { ...origin, latitude: NaN }, alight], true)]), null);
});

test('only validated, distinct boardings have pins, even without walking geometry', () => {
  const first = { id: 'mato:gtt:100', code: '100', name: 'A', coordinate: board };
  const second = { id: 'mato:gtt:200', code: '200', name: 'C', coordinate: change };
  const match = createJourneyStopMatcher([
    { ...first, id: 'stop-a', lines: ['18', 'S18'] },
    { ...second, id: 'stop-b', lines: ['58', '58/'] },
  ]);
  const a = { ...plan.legs[1]!, fromStop: first, line: ' s18 ' };
  const b = { ...plan.legs[3]!, fromStop: second, line: '58/' };
  const pins = (...legs: RouteLeg[]) => boardingMarkers({ ...plan, legs }, match);
  assert.deepEqual(pins(a, plan.legs[2]!, b, a).map(pin => [pin.stop?.id, pin.label]), [['stop-a', 'S18'], ['stop-b', '58/']]);
  assert.deepEqual(pins({ ...a, interlineWithPreviousLeg: true }, { ...b, timingStatus: 'cancelled' }), []);
  assert.deepEqual(pins({ ...a, fromStop: { ...first, id: 'mato:rail:100' } }, { ...b, fromStop: { ...second, coordinate: board } }), []);
  for (const line of ['58+', undefined, ''] as const) {
    const [pin] = pins({ ...b, line });
    assert.equal(pin?.label, 'GTT');
    assert.equal(pin?.line, undefined, 'an unmatched line opens the full board');
  }
});

test('a provider-only transfer links to its actual boarding row, never to a nearby board', () => {
  const station = { id: 'mato:2:830000452', name: 'TORINO LINGOTTO', coordinate: change };
  const train = { ...plan.legs[3]!, mode: 'rail', fromStop: station, line: 'SFM', tripId: 'mato:2:72-26409' };
  const match = createJourneyStopMatcher([{ ...station, id: 'gtt-station', code: '2603', lines: ['18'] }]);
  const pins = (leg: RouteLeg) => boardingMarkers({ ...plan, legs: [...plan.legs.slice(0, 3), leg, leg] }, match);
  const boarding = pins(train);
  assert.deepEqual(boarding.map(pin => [pin.label, pin.coordinate, pin.legIndex, pin.stop]), [['SFM', [7.662, 45.059], 3, null]]);
  for (const change of [
    { tripId: 'mato:3:72' }, { tripId: 'mato:2:' }, { tripId: undefined }, { geometry: [] }, { geometry: [origin, next] },
    { fromStop: { ...station, coordinate: undefined } }, { fromStop: { ...station, coordinate: { ...origin, latitude: NaN } } },
    { line: 'Regionale' }, { line: 'SFM\n' }, { interlineWithPreviousLeg: true }, { timingStatus: 'cancelled' },
    { tripId: 'mato:gtt:72', fromStop: { ...station, id: 'mato:gtt:2603', code: '999' } },
    { tripId: 'mato:unmatched:72', fromStop: { ...station, id: 'mato:unmatched:2603' } },
  ] satisfies Partial<RouteLeg>[]) assert.deepEqual(pins({ ...train, ...change }), []);
});

test('a map boarding tap and the timeline open the same departures and Back restores the planner', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'transit-map.mount.mjs')], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});

test('the boarding stop stays at street scale until the rider confirms boarding', () => {
  const waiting = session('board', 1);
  const marker = transitTarget(waiting, plan)!;
  assert.equal(marker.label, 'Sali a A');
  assert.equal(marker.kind, 'stop');
  assert.deepEqual(marker.coordinate, [board.longitude, board.latitude]);
  const [west, south, east, north] = transitLegBounds(waiting, plan)!;
  assert.ok(west < board.longitude && east > board.longitude && south < board.latitude && north > board.latitude);
  assert.ok(west > alight.longitude && south > alight.latitude);
  const ride = session('ride', 1);
  assert.equal(transitTarget(ride, plan)?.label, 'Discesa · B');
  const bounds = transitLegBounds(ride, plan)!;
  assert.ok(bounds[0] < alight.longitude && bounds[3] > board.latitude);
  assert.deepEqual(transitLegBounds(session('alight', 1), plan), bounds);
  const unidentified = { ...plan, legs: [...plan.legs] };
  unidentified.legs[1] = { ...plan.legs[1]!, geometry: [], fromStop: undefined };
  assert.equal(transitLegBounds(waiting, unidentified), null, 'a distant exit is not the waiting stop');
});

test('an untraced transfer fits the supplied stops and the final walk uses the chosen destination', () => {
  const transfer = session('transfer', 2);
  assert.deepEqual(transitTarget(transfer, plan)?.coordinate, [change.longitude, change.latitude]);
  const bounds = transitLegBounds(transfer, plan)!;
  assert.ok(bounds[0] < change.longitude && bounds[2] > alight.longitude);
  const target = transitTarget(session('walk', 4), plan)!;
  assert.deepEqual(target.coordinate, [destination.longitude, destination.latitude]);
  assert.equal(target.kind, 'place');
  assert.equal(transitTarget({ ...session('walk', 4), destination: undefined }, plan), null);
});

test('one target per vehicle and no pins from an old or closed journey', () => {
  const through: RoutePlan = { ...plan, legs: [...plan.legs] };
  through.legs[2] = { ...leg(2, 'B', 'C', [alight, change], true), interlineWithPreviousLeg: true };
  const ride = session('ride', 1, [1, 2]);
  assert.equal(transitTarget(ride, through)?.label, 'Discesa · C');
  assert.equal(transitTarget({ ...ride, status: 'interrupted' }, through), null);
  assert.equal(transitLegBounds(ride, { ...through, fetchedAt: 101 }), null);
  assert.equal(transitTarget(session('complete', 4), plan), null);
});
