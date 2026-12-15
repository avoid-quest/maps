/** Mount the exact layout hook Metro imports, with a counted RN event source.
 * We need React effects, not a simulator of native gestures or rendering. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement } from 'react';
import { createEmptyRoot } from '../../features/app/test-support/empty-root.mjs';

const listeners = new Set();
const initial = { width: 360, height: 720 };
mock.module('react-native', () => ({
  Dimensions: {
    get: () => initial,
    addEventListener(event, callback) {
      assert.equal(event, 'change');
      listeners.add(callback);
      return { remove: () => listeners.delete(callback) };
    },
  },
}));
let updates = 0;
mock.module('react-native-reanimated', () => ({
  makeMutable(value) {
    return { modify(change) { value = change(value); updates++; } };
  },
  useAnimatedReaction() {},
}));
mock.module('@gorhom/bottom-sheet/src/constants', () => ({
  INITIAL_LAYOUT_VALUE: -999,
  INITIAL_CONTAINER_LAYOUT: { offset: { top: 0, bottom: 0, left: 0, right: 0 } },
}));
const { useAnimatedLayout } = await import('@gorhom/bottom-sheet/src/hooks/useAnimatedLayout');
function Sheet() {
  useAnimatedLayout(undefined, 0, 8);
  return null;
}
const root = createEmptyRoot();
for (let key = 0; key < 50; key++) {
  await act(async () => root.render(createElement(Sheet, { key })));
}
for (const listener of listeners) listener({ window: { width: 720, height: 360 } });
await act(async () => root.unmount());
assert.deepEqual({ updates, retained: listeners.size }, { updates: 1, retained: 0 });
