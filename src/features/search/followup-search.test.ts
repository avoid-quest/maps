import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('local place and stop lookups return to their source without sending hidden queries', { timeout: 15_000 }, () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-followup-search.mjs')], {
    encoding: 'utf8', timeout: 12_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
