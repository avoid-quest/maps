import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareNavigation } from './navigation-permissions';

const transit = { transit: true, newSession: true, manualTransit: false };
const road = { ...transit, transit: false };
function fixture(hasFine: boolean, grantsFine: boolean, positioning: boolean) {
  const calls: string[] = [];
  const permissions = {
    precise: async () => { calls.push('check'); return hasFine; },
    requestPrecise: async () => { calls.push('location'); return grantsFine; },
    positioningAvailable: async () => { calls.push('providers'); return positioning; },
    requestNotifications: async () => { calls.push('notifications'); },
  };
  return { calls, permissions };
}

test('manual, denied or disabled transit never prompts, and an assisted journey requests notifications only', async () => {
  for (const [manualTransit, hasFine, enabled, expected] of [
    [true, true, true, []],
    [false, false, true, ['check']],
    [false, true, false, ['check', 'providers']],
    [false, true, true, ['check', 'providers', 'notifications']],
  ] as const) {
    const { calls, permissions } = fixture(hasFine, false, enabled);
    await prepareNavigation({ ...transit, manualTransit }, () => true, permissions);
    assert.deepEqual(calls, expected);
  }
});

test('road guidance requires precise permission, retrying positioning skips notification prompts', async () => {
  const denied = fixture(false, false, true);
  await assert.rejects(prepareNavigation(road, () => true, denied.permissions), /location-permission/);
  assert.deepEqual(denied.calls, ['check', 'location']);
  const granted = fixture(false, true, true);
  await prepareNavigation(road, () => true, granted.permissions);
  assert.deepEqual(granted.calls, ['check', 'location', 'notifications']);
  const retry = fixture(true, true, true);
  await prepareNavigation({ ...road, newSession: false }, () => true, retry.permissions);
  assert.deepEqual(retry.calls, ['check']);
});

test('cancellation during the provider check cannot open the next system dialog', async () => {
  let current = true;
  const { calls, permissions } = fixture(true, true, true);
  permissions.positioningAvailable = async () => { current = false; return true; };
  await prepareNavigation(transit, () => current, permissions);
  assert.deepEqual(calls, ['check']);
});
