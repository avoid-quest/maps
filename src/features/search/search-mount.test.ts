import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('search and route editor keep user intent through preparation, Back, area changes, errors and opt-out', { timeout: 20_000 }, () => {
  // Native bindings and mocked network are process-local. The hooks run on React's actual client renderer.
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-search.mjs')], {
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
