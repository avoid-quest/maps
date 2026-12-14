import test from 'node:test';
import assert from 'node:assert/strict';
import { createMapCompass } from './map-compass';

test('north indicator rotates with the map, stays reachable when tilted and ignores ordinary pans', () => {
  const compass = createMapCompass();
  const angles: (number | null)[] = [];
  const off = compass.subscribe(() => angles.push(compass.read()));
  compass.update(0, 0);
  compass.update(360, 0);
  assert.deepEqual(angles, []);
  compass.update(91, 0);
  compass.update(91.1, 0);
  compass.update(-91, 0);
  compass.update(0, 42);
  assert.equal(compass.read(), 0, 'flat reset remains available at north');
  compass.update(0.1, 0.1);
  assert.deepEqual(angles, [269, 91, 0, null]);
  off();
  compass.update(45, 0);
  assert.equal(angles.length, 4);
});

test('the button acts on the mounted map and disconnects without issuing stray camera commands', () => {
  const compass = createMapCompass();
  const calls: string[] = [];
  const remove = compass.bind(() => calls.push('old'));
  compass.reset();
  const unbind = compass.bind(() => calls.push('new'));
  remove();
  compass.update(0, 42);
  compass.reset();
  unbind();
  compass.reset();
  assert.deepEqual(calls, ['new']);
});
