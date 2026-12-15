import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { mapWindowSize, usableHeightAboveKeyboard } from './keyboard-frame';

test('a cancelled Android keyboard opening releases the sheet without overriding actual keyboard events', { timeout: 20_000 }, () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-keyboard.mjs')], {
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});

test('a shorter window keeps route actions on screen and a transient IME preserves the map', () => {
  const start = { width: 390, height: 844 };
  const smaller = mapWindowSize(start, 390, 615, false);
  assert.equal(smaller.height, 615);
  assert.equal(mapWindowSize(smaller, 390, 350, true), smaller);
  assert.deepEqual(mapWindowSize(smaller, 720, 360, true), { width: 720, height: 360 });
  assert.equal(mapWindowSize(smaller, 390, 844, false).height, 844);
});

test('a keyboard on a 360 dp phone leaves the list above the keys, including on an edge-to-edge window', () => {
  const insets = { top: 68, bottom: 48 };
  const ime = { screenY: 410, height: 262 };
  assert.equal(usableHeightAboveKeyboard(720, insets, ime), 342);
  assert.equal(usableHeightAboveKeyboard(458, insets, ime), 342, 'the OS already resized the window');
  assert.equal(usableHeightAboveKeyboard(720, insets, undefined), 604);
  assert.equal(usableHeightAboveKeyboard(720, insets, { height: 0, screenY: 410 }), 604, 'hardware keyboard');
});
