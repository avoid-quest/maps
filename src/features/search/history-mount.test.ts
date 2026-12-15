import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

test('history rows reopen what they were, follow the switch and can be deleted one by one or all together', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-history.mjs')], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
