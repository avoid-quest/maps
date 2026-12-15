import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

function mount(script: string) {
  // Isolate the React host and platform stubs from the real service fixtures in this process.
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support', script)], {
    encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
}

test('browse, resume, nearby, rail consent, filtered offline departures and closing a pending board',
  { timeout: 20_000 }, () => mount('mount-transit.mjs'));
test('board warnings, actions and departures switch together on timetable activation and rollback',
  { timeout: 20_000 }, () => mount('mount-stop-coverage.mjs'));
test('a saved stop reopens the chosen line from both list and map, validating new timetables and typed searches',
  { timeout: 20_000 }, () => mount('mount-saved-stop.mjs'));
