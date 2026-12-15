import test from 'node:test';
import assert from 'node:assert/strict';
import { canFrameLocalResult, initialSearchFrame, searchFrameReducer, type SearchFrameAction } from './search-frame';
import { OSM_SOURCE } from '../../services/osm-source';

const run = (...actions: SearchFrameAction[]) => actions.reduce(searchFrameReducer, initialSearchFrame);

test('only an exact local and nearby address, street or locality can settle the camera early', () => {
  const place = { id: 'osm:N:1', name: 'Corso Francia 17', source: OSM_SOURCE, attributions: [],
    coordinate: { latitude: 45.07, longitude: 7.67 }, kind: 'address' as const, distanceMeters: 1360 };
  assert.ok(canFrameLocalResult('C.so Francia, 17', place));
  assert.ok(canFrameLocalResult('Corso Francia', { ...place, name: 'Corso Francia', kind: 'street' }));
  assert.ok(canFrameLocalResult('Torino', { ...place, name: 'Torino', kind: 'area' }));
  assert.ok(!canFrameLocalResult('Corso Francia 1', place));
  assert.ok(!canFrameLocalResult(place.name, { ...place, kind: 'place' }));
  assert.ok(!canFrameLocalResult(place.name, { ...place, distanceMeters: 17000 }));
  assert.ok(!canFrameLocalResult(place.name, { ...place, source: 'Saved' }));
  assert.ok(!canFrameLocalResult(place.name));
});

test('a submitted search frames only after its own request settles', () => {
  const requested = run({ type: 'request' });
  assert.deepEqual(requested.pending, { revision: 1, settled: false }, 'local results present at submit time are not yet a frame');
  assert.equal(searchFrameReducer(requested, { type: 'settled', revision: 0 }), requested, 'an earlier run cannot settle it');
  assert.deepEqual(searchFrameReducer(requested, { type: 'settled', revision: 1 }).pending, { revision: 1, settled: true });
});

test('editing, clearing or closing withdraws the frame; a later submit gets a new revision', () => {
  const cancelled = run({ type: 'request' }, { type: 'settled', revision: 1 }, { type: 'cancel' });
  assert.equal(cancelled.pending, null, 'typing after reopening search never moves the map');
  const again = searchFrameReducer(cancelled, { type: 'request' });
  assert.equal(again.pending?.revision, 2, 'a consumed revision is never replayed');
  assert.equal(searchFrameReducer(again, { type: 'settled', revision: 1 }).pending?.settled, false);
});
