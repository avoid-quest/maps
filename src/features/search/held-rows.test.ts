import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

test('the result list keeps its previous rows, marked stale, only until the next local answer', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-held-rows.mjs')], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
