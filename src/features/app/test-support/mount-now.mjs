import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createEmptyRoot } from './empty-root.mjs';
import { useNow } from '../useNow';

const root = createEmptyRoot();
const intervals = new Map();
let nextId = 1;
let wall = 1_700_000_000_000;
Date.now = () => wall;
globalThis.setInterval = (fn, ms) => {
  const id = nextId++;
  intervals.set(id, { fn, ms });
  return id;
};
globalThis.clearInterval = id => {
  intervals.delete(id);
};

const seen = [];
function Probe({ enabled, intervalMs = 30_000 }) {
  const now = useNow(intervalMs, enabled);
  seen.push(now);
  return null;
}

await act(async () => root.render(createElement(Probe, { enabled: false })));
assert.deepEqual(seen, [wall]);
assert.equal(intervals.size, 0, 'disabled clock schedules no interval');

// Two minutes pass while disabled: nothing renders and no timer exists.
wall += 120_000;
assert.equal(seen.length, 1);

// Enabling re-syncs immediately on the committed render (no stale timestamp leaked to children).
const resumed = wall;
await act(async () => root.render(createElement(Probe, { enabled: true })));
assert.equal(seen.at(-1), resumed);
assert.equal(intervals.size, 1);

// Timer tick advances the clock.
wall += 30_000;
const [{ fn }] = [...intervals.values()];
await act(async () => fn());
assert.equal(seen.at(-1), wall);

// Disabling cancels the interval cleanly.
await act(async () => root.render(createElement(Probe, { enabled: false })));
assert.equal(intervals.size, 0);

await act(async () => root.unmount());
