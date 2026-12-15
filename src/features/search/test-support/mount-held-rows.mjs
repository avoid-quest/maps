/** Rows held between keystrokes, on React's client renderer. No layout or touch is inferred. */
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { useHeldRows } from '../held-rows';

const root = createEmptyRoot();
let shown;
function Harness({ rows, pending }) {
  shown = useHeldRows(rows, pending);
  return null;
}
const render = (rows, pending) => act(async () => { root.render(createElement(Harness, { rows, pending })); });
const first = ['Via Po 1', 'Fravshop'];
await render(first, false);
assert.deepEqual(shown, { rows: first, stale: false });
await render([], true);
assert.deepEqual(shown, { rows: first, stale: true }, 'an edit keeps the previous rows, marked stale');
const next = ['Via Po 10'];
await render(next, true);
assert.deepEqual(shown, { rows: next, stale: false }, 'new local rows replace them at once');
await render([], true);
assert.deepEqual(shown, { rows: next, stale: true });
await render([], false);
assert.deepEqual(shown, { rows: [], stale: false }, 'a settled empty answer is shown as empty');
await render([], true);
assert.deepEqual(shown, { rows: [], stale: false }, 'nothing is held after an empty answer');
