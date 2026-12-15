import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('map sources remain reachable before loading and after failure, and only the real sheet handle is adjustable', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-map-controls.mjs')], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
