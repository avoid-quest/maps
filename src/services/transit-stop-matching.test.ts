import test from 'node:test';
import assert from 'node:assert/strict';
import type { RouteStop } from '../domain/types';
import { matchJourneyStop, samePlatform } from './transit-stop-matching';

const lingotto: RouteStop = { id: 'mato:gtt:2603', code: '2603', name: 'STAZIONE LINGOTTO', coordinate: { latitude: 45.0262, longitude: 7.6568 } };

test('a planner stop opens the board of its own MATO stop, of any feed', () => {
  assert.deepEqual(matchJourneyStop(lingotto, '18'), { id: 'gtt:2603', code: '2603', name: 'STAZIONE LINGOTTO', coordinate: lingotto.coordinate, lines: ['18'] });
  assert.equal(matchJourneyStop({ ...lingotto, id: 'mato:2:830000452', code: undefined })?.id, '2:830000452');
  assert.equal(matchJourneyStop({ ...lingotto, id: 'mato:2:830000452', code: undefined })?.code, '', 'no invented public code');
  assert.equal(matchJourneyStop({ ...lingotto, id: 'mato:gtt:8225', code: undefined })?.code, '8225', 'a GTT stop keeps its number');
  assert.deepEqual(matchJourneyStop(lingotto)?.lines, []);
});

test('matching rejects other namespaces, malformed identities and unusable positions; nothing is matched by proximity', () => {
  for (const patch of [
    { id: 'gtt:2603' }, { id: '2603' }, { id: 'mato:gtt:2603 ' }, { id: 'mato:gtt:2603\n' }, { id: 'mato:gtt:2603\r\n' },
    { id: 'mato:unmatched:["x"]' }, { id: 'mato:gtt:' }, { coordinate: undefined }, { coordinate: { latitude: NaN, longitude: 7 } },
    { coordinate: { latitude: 90.1, longitude: 7 } }, { name: ' ' },
  ]) assert.equal(matchJourneyStop({ ...lingotto, ...patch }), null, JSON.stringify(patch));
  assert.equal(matchJourneyStop(undefined), null);
});

test('the same platform needs the same ID, code and position', () => {
  const stop = { id: 'gtt:1', code: '1', coordinate: lingotto.coordinate! };
  assert.equal(samePlatform(stop, { ...stop }), true);
  assert.equal(samePlatform(stop, { ...stop, coordinate: { ...stop.coordinate, latitude: 45.03 } }), false);
});
