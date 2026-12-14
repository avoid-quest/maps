import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

test('recent shortcuts follow the privacy switch, selected rows, successful route edits and removal', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-recents.mjs')], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
