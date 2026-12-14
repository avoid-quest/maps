import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('after recreation, rail boards wait for a tap and removing a saved plan also clears the task', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-recovery.mjs')], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
