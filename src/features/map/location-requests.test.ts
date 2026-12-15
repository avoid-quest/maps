import test from 'node:test';
import assert from 'node:assert/strict';
import type { BrowsingFix } from './browsing-fix';
import { LocationError } from '../../platform/location-request';
import { createLocationRequests } from './location-requests';

const here: BrowsingFix = { coordinate: { longitude: 7.68, latitude: 45.07 }, accuracy: 32, fixedAt: 940 };

function harness() {
  const log: string[] = [];
  const pending: { resolve(value: BrowsingFix): void; reject(error: unknown): void }[] = [];
  const precision: boolean[] = [];
  let now = 1000;
  const requests = createLocationRequests({
    locate: options => { precision.push(!!options?.precise); return new Promise<BrowsingFix>((resolve, reject) => { pending.push({ resolve, reject }); }); },
    now: () => now,
    record: sample => log.push(sample ? 'record' : 'clear'),
    center: () => log.push('center'),
    adopt: () => log.push('adopt'),
    setLocating: () => {},
    cancelled: () => log.push('cancelled'),
  });
  // Settles every request still waiting for the platform, oldest first.
  const all = (settle: (entry: (typeof pending)[number]) => void) => { for (const entry of pending.splice(0)) settle(entry); };
  return { requests, log, pending, precision, advance: (ms: number) => { now += ms; },
    fix: () => all(entry => entry.resolve(here)), fail: (error: unknown) => all(entry => entry.reject(error)) };
}

test('a late callback during suspension cannot place a marker before foreground permission is checked', async () => {
  const { requests, log, fix } = harness();
  const outcome = requests.acquire({ recenter: true });
  requests.suspend();
  assert.deepEqual(log, [], 'the planner keeps locating while Locate waits for its fix');
  fix();
  await Promise.resolve();
  assert.deepEqual(log, []);
  const updated = { ...here, fixedAt: 999 };
  requests.foregroundFix(updated, requests.current());
  assert.deepEqual(await outcome, updated);
  assert.deepEqual(log, ['record', 'center']);
});

test('an interrupted Locate resolves with the fix the foreground acquisition brings on return', async () => {
  const { requests, log, fail } = harness();
  const outcome = requests.acquire({ recenter: true });
  requests.suspend();
  fail(new LocationError('unavailable', 'Richiesta posizione interrotta.'));
  await Promise.resolve();
  requests.foregroundFix(here, requests.current());
  assert.deepEqual(await outcome, here);
  assert.deepEqual(log, ['record', 'center']);
});

test('a denial in the dialog or a missing permission on return fails the suspended Locate', async () => {
  const denied = harness();
  const first = denied.requests.acquire({ recenter: true });
  denied.requests.suspend();
  denied.fail(new LocationError('denied', 'no'));
  const result = await first;
  assert.ok(result && 'error' in result);

  const missing = harness();
  const second = missing.requests.acquire({ recenter: true });
  missing.requests.suspend();
  missing.fail(new LocationError('unavailable', 'interrotta'));
  await Promise.resolve();
  missing.requests.foregroundFailed(missing.requests.current());
  const settled = await second;
  assert.ok(settled && 'error' in settled && settled.error instanceof LocationError && settled.error.code === 'denied');
});

test('only a user choice or a newer request resolves Locate with null', async () => {
  const cancelled = harness();
  const first = cancelled.requests.acquire({ recenter: true });
  cancelled.requests.cancel();
  cancelled.fix();
  assert.equal(await first, null);
  assert.deepEqual(cancelled.log, ['cancelled'], 'a late fix after a pan neither centres nor records');

  const superseded = harness();
  const older = superseded.requests.acquire({ recenter: true });
  void superseded.requests.acquire();
  assert.equal(await older, null);
  superseded.fix();
  await Promise.resolve();
  assert.deepEqual(superseded.log, ['record'], 'an origin lookup must not move the camera for an earlier Locate');

  const plain = harness();
  const route = plain.requests.acquire();
  plain.requests.suspend();
  plain.fix();
  assert.equal(await route, null, 'a suspended origin request without Locate stays superseded');
  assert.deepEqual(plain.log, ['cancelled']);
});

test('a passive launch fix after a pan or search can inform distances without touching the map', () => {
  const { requests, log } = harness();
  const launch = requests.current();
  requests.cancel();
  requests.cancel();
  requests.foregroundFix(here, launch);
  assert.deepEqual(log, ['cancelled', 'cancelled', 'record']);
});

test('a long suspension expires the origin request as well as its recenter', async () => {
  const { requests, log, advance } = harness();
  const pending = requests.acquire({ recenter: true });
  requests.suspend();
  advance(120_000);
  requests.foregroundFix({ ...here, fixedAt: 120_900 }, requests.current());
  assert.equal(await pending, null);
  assert.deepEqual(log, ['record', 'cancelled']);
});

test('suspension or a newer explicit request invalidates earlier passive replies', async () => {
  const { requests, log, fail } = harness();
  const launch = requests.current();
  requests.cancel();
  requests.suspend();
  requests.foregroundFix(here, launch);
  assert.deepEqual(log, ['cancelled', 'cancelled']);
  const resumed = requests.current();
  const outcome = requests.acquire({ recenter: true });
  fail(new LocationError('denied', 'denied'));
  await outcome;
  requests.foregroundFix(here, resumed);
  assert.deepEqual(log, ['cancelled', 'cancelled', 'clear']);
});

test('two quick Locate attempts cannot let an old fix consume the newer recenter', async () => {
  const { requests, log, pending } = harness();
  const first = requests.acquire({ recenter: true });
  const second = requests.acquire({ recenter: true });
  assert.equal(await first, null);
  pending[0]!.resolve(here);
  await Promise.resolve();
  assert.deepEqual(log, []);
  const newer = { ...here, fixedAt: 990 };
  pending[1]!.resolve(newer);
  assert.deepEqual(await second, newer);
  assert.deepEqual(log, ['record', 'center']);
});

test('only an origin request asks the platform for a precise position', async () => {
  const { requests, precision, fix } = harness();
  const browsing = requests.acquire({ recenter: true });
  fix();
  await browsing;
  const origin = requests.acquire({ recenter: true, precise: true });
  fix();
  await origin;
  const automatic = requests.acquire();
  fix();
  await automatic;
  assert.deepEqual(precision, [false, true, false]);
});

test('refusing precision in Android’s dialog answers the origin request at once and quiets the resumed browsing check', async () => {
  const { requests, pending } = harness();
  const outcome = requests.acquire({ recenter: true, precise: true });
  requests.suspend(); // Android's precise-location dialog pauses the app
  const resumed = requests.current(); // the browsing check that starts on return
  pending.shift()!.reject(new LocationError('imprecise', 'Posizione imprecisa. Scegli la partenza sulla mappa o cercala.'));
  const result = await outcome;
  assert.ok(result && 'error' in result && result.error instanceof LocationError && result.error.code === 'imprecise');
  assert.notEqual(requests.current(), resumed, 'a late timeout of the browsing check cannot replace the answer');
});
