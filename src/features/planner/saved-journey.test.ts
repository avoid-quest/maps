import test from 'node:test';
import assert from 'node:assert/strict';
import { journey, routedRoad } from '../../services/saved-travel.test-support';
import { journeyDescription, journeyTitle } from './saved-journey';

test('a saved trip and its removal prompt distinguish the requested time and known cancellation', () => {
  const transit = { ...journey(), savedAt: Date.now() };
  const time = { date: '2026-10-12', time: '08:55', kind: 'depart-at' } as const;
  transit.query.transitTime = time;
  assert.match(journeyDescription(transit), /Corsa cancellata.*09:00–09:40.*Partenza dalle 08:55/);
  const title = journeyTitle(transit);
  transit.query.transitTime = { ...time, kind: 'arrive-by', time: '09:45' };
  assert.equal(journeyTitle(transit), title);
  assert.match(journeyDescription(transit), /Arrivo entro le 09:45/);
  transit.query.transitTime = { ...time, kind: 'arrive-by', date: '2026-10-13' };
  assert.match(journeyDescription(transit), /Arrivo entro le 08:55 del 13\/10\/2026/);
  transit.plan.arrivalAt = Date.parse('2026-10-12T22:40:00Z');
  assert.match(journeyDescription(transit), /00:40 del 13 ott 2026/);
});

test('a saved walk-only result is never described as a bus ride', () => {
  const transit = { ...journey(), savedAt: Date.now() };
  transit.plan.legs = routedRoad(20, 'walk').plan.legs;
  assert.match(journeyDescription(transit), /^Solo a piedi/);
  assert.doesNotMatch(journeyDescription(transit), /Mezzi|Corsa cancellata/);
  const road = { ...routedRoad(20, 'walk'), savedAt: Date.now() };
  assert.match(journeyDescription(road), /^A piedi · 128 m/);
});
