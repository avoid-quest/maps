import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('useNow schedules no timer while disabled and re-syncs immediately when enabled', { timeout: 15_000 }, () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-now.mjs')], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
