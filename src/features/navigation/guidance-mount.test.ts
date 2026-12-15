import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

test('mounted navigation honors gestures through transfers, provider failure, recovery and Stop', { timeout: 20_000 }, () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-guidance.mjs')], {
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
