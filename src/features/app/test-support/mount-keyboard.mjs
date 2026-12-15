/** Mount the hook with a controlled Android IME event stream and clock. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement } from 'react';
import { createEmptyRoot } from './empty-root.mjs';

const listeners = new Map();
let metrics;
const platform = { OS: 'android' };
mock.module('react-native', () => ({
  Platform: platform,
  Keyboard: {
    metrics: () => metrics, isVisible: () => !!metrics,
    addListener(event, callback) {
      listeners.set(event, callback);
      return { remove: () => listeners.delete(event) };
    },
  },
}));
const { useKeyboardFrame } = await import('../useKeyboardFrame');
const root = createEmptyRoot();
let frame;
function Harness() {
  frame = useKeyboardFrame(720, { top: 68, bottom: 48 });
  return null;
}
await act(async () => root.render(createElement(Harness)));
const timers = new Map();
globalThis.setTimeout = (callback, delay) => {
  timers.set(callback, delay);
  return callback;
};
globalThis.clearTimeout = callback => timers.delete(callback);
const expire = () => {
  for (const [callback, delay] of [...timers]) {
    assert.ok(delay > 0 && delay < 2000, 'only a brief opening hint');
    timers.delete(callback);
    callback();
  }
};
const begin = () => act(async () => { frame.begin(); });
const show = () => act(async () => {
  metrics = { height: 262, screenY: 410 };
  listeners.get('keyboardDidShow')({ endCoordinates: metrics });
});
const hide = () => act(async () => {
  metrics = undefined;
  listeners.get('keyboardDidHide')();
});

await begin();
assert.equal(frame.opening, true);
// Back during the IME animation and a hardware keyboard can both leave
// the field focused without ever delivering a show, hide or blur event.
await act(async () => { expire(); });
assert.equal(frame.opening || frame.visible, false, 'leave the map and draggable sheet available');
await show();
assert.equal(frame.height, 342, 'a late keyboard can still claim its space');
await begin();
assert.equal(frame.opening, false);
await hide();

await begin();
const [previous] = timers.keys();
await begin();
assert.equal(timers.size, 1, 'keep only the latest opening');
assert.equal(timers.has(previous), false);
await act(async () => { previous(); });
assert.equal(frame.opening, true, 'a superseded opening cannot end a newer one');
await show();
assert.equal(timers.size, 0);
await act(async () => { expire(); });
assert.equal(frame.visible, true, 'long editing sessions keep the real keyboard frame');
assert.equal(frame.opening, false);
await hide();
assert.equal(frame.height, 604);

await begin();
await act(async () => { frame.end(); });
assert.equal(timers.size, 0, 'submit or blur cancels the hint');
await begin();
await hide();
assert.equal(timers.size, 0);
platform.OS = 'web';
await begin();
assert.equal(frame.opening, false);
assert.equal(timers.size, 0);
platform.OS = 'android';
await begin();
await act(async () => root.unmount());
assert.equal(timers.size, 0);
assert.equal(listeners.size, 0);
