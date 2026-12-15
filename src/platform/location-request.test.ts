import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocationLookup, LocationError, waitForLocation, type LocationSample } from './location-request';

const sample = (): LocationSample => ({ timestamp: Date.now() - 1, coords: { longitude: 7, latitude: 45, accuracy: 25 } });

test('authorized startup and manual locate share a foreground fix without a permission prompt', async () => {
  const permissionRequests: boolean[] = [];
  let acquisitions = 0;
  let complete!: (value: { coordinate: [number, number]; accuracy: number; timestamp: number }) => void;
  const lookup = createLocationLookup(async request => { permissionRequests.push(request); return true; }, () => {
    acquisitions++;
    return new Promise(resolve => { complete = resolve; });
  });
  const startup = lookup.getAuthorizedLocation();
  const manual = lookup.getCurrentLocation();
  await Promise.resolve();
  assert.equal(acquisitions, 1);
  assert.deepEqual(permissionRequests, [false, true]);
  complete({ coordinate: [7, 45], accuracy: 25, timestamp: Date.now() });
  assert.deepEqual(await startup, await manual);
});

test('quiet launch without authorization does not acquire or block a later explicit request', async () => {
  const requested: boolean[] = [];
  let acquisitions = 0;
  const lookup = createLocationLookup(async request => { requested.push(request); return request; }, async () => {
    acquisitions++; return { coordinate: [7, 45], accuracy: null, timestamp: Date.now() };
  });
  assert.equal(await lookup.getAuthorizedLocation(), null);
  assert.equal(acquisitions, 0);
  assert.deepEqual((await lookup.getCurrentLocation()).coordinate, [7, 45]);
  assert.deepEqual(requested, [false, true]);
});

function sourceFixture() {
  let listener: ((sample: LocationSample) => void) | undefined;
  let inactive: (() => void) | undefined;
  let removals = 0;
  let activityRemovals = 0;
  const source = {
    addListener(callback: (sample: LocationSample) => void) { listener = callback; },
    removeListener() { listener = undefined; removals++; },
    getCurrentPosition: async (): Promise<LocationSample | undefined> => undefined,
  };
  return { source, emit: (value: LocationSample) => listener?.(value), deactivate: () => inactive?.(),
    onInactive(callback: () => void) { inactive = callback; return () => { inactive = undefined; activityRemovals++; }; },
    counts: () => [removals, activityRemovals],
  };
}

test('a missing cached fix keeps acquisition alive; stale, future and invalid fixes cannot settle it', async () => {
  const fixture = sourceFixture();
  let settled = false;
  const pending = waitForLocation(fixture.source, fixture.onInactive).then(value => { settled = true; return value; });
  fixture.emit({ ...sample(), timestamp: Date.now() - 120_000 });
  fixture.emit({ ...sample(), timestamp: Date.now() + 120_000 });
  fixture.emit({ ...sample(), coords: { longitude: 200, latitude: 45 } });
  await Promise.resolve();
  assert.equal(settled, false);
  const received = sample();
  fixture.emit(received);
  assert.deepEqual(await pending, { coordinate: [7, 45], accuracy: 25, timestamp: received.timestamp });
  assert.deepEqual(fixture.counts(), [1, 1]);
});

test('a fresh native fix beats the synchronous MapLibre replay, even when that replay was precise', async () => {
  for (const accuracy of [25, 2500, undefined]) {
    const fixture = sourceFixture();
    const cached = { timestamp: Date.now() - 52_000, coords: { longitude: 7, latitude: 45.003, accuracy } };
    const current = sample();
    fixture.source.addListener = listener => listener(cached);
    fixture.source.getCurrentPosition = async () => current;
    const result = await waitForLocation(fixture.source, fixture.onInactive);
    assert.deepEqual(result, { coordinate: [7, 45], accuracy: 25, timestamp: current.timestamp });
    assert.deepEqual(fixture.counts(), [1, 1]);
  }
});

test('Android last-known location and rejected cache reads leave the live listener active', async () => {
  for (const rejection of [false, true]) {
    const fixture = sourceFixture();
    fixture.source.getCurrentPosition = async () => {
      if (rejection) throw new Error('Uncached');
      return { timestamp: Date.now() - 100, coords: { longitude: 8, latitude: 44, accuracy: 1500 } };
    };
    const pending = waitForLocation(fixture.source, fixture.onInactive, { timeoutMs: 50 });
    await Promise.resolve();
    assert.deepEqual(fixture.counts(), [0, 0]);
    fixture.emit(sample());
    assert.deepEqual((await pending).coordinate, [7, 45]);
    assert.deepEqual(fixture.counts(), [1, 1]);
  }
});

test('a recent cache can settle after a bounded grace period, with its original timestamp', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  try {
    const fixture = sourceFixture();
    const pending = waitForLocation(fixture.source, fixture.onInactive);
    const received = { ...sample(), timestamp: Date.now() - 5000 };
    fixture.emit({ ...received, coords: { ...received.coords, accuracy: 2000 } });
    fixture.emit(received);
    fixture.emit({ timestamp: received.timestamp - 1, coords: { longitude: 8, latitude: 44, accuracy: 5 } });
    context.mock.timers.tick(1000);
    assert.deepEqual(fixture.counts(), [0, 0], 'give the first native position update a chance');
    context.mock.timers.tick(500);
    assert.deepEqual(fixture.counts(), [1, 1]);
    assert.deepEqual(await pending, { coordinate: [7, 45], accuracy: 25, timestamp: received.timestamp });
    context.mock.timers.tick(30_000);
    assert.deepEqual(fixture.counts(), [1, 1]);
  } finally { context.mock.timers.reset(); }
});

test('cold GPS gets time to replace an old cache, a coarse cache, or one expiring during the grace period', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  try {
    for (const [age, accuracy] of [[30_000, 5], [200, 2000], [14_500, 5]] as const) {
      const fixture = sourceFixture();
      const pending = waitForLocation(fixture.source, fixture.onInactive);
      fixture.emit({ timestamp: Date.now() - age, coords: { longitude: 8, latitude: 44, accuracy } });
      context.mock.timers.tick(4500);
      assert.deepEqual(fixture.counts(), [0, 0], 'do not turn GPS off before the first fix');
      fixture.emit(sample());
      assert.deepEqual((await pending).coordinate, [7, 45]);
      assert.deepEqual(fixture.counts(), [1, 1]);
    }
  } finally { context.mock.timers.reset(); }
});

test('with approximate-only permission the first recent estimate is useful for browsing', async () => {
  const fixture = sourceFixture();
  const lookup = createLocationLookup(async () => 'approximate' as const, options =>
    waitForLocation(fixture.source, fixture.onInactive, options));
  const pending = lookup.getCurrentLocation();
  await Promise.resolve();
  fixture.emit({ timestamp: Date.now() - 50, coords: { longitude: 8, latitude: 44, accuracy: 2000 } });
  assert.deepEqual(fixture.counts(), [1, 1]);
  assert.equal((await pending).accuracy, 2000);
});

test('the final deadline can still give browsing a valid, dated fallback', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  try {
    const fixture = sourceFixture();
    const pending = waitForLocation(fixture.source, fixture.onInactive);
    const timestamp = Date.now() - 22_000;
    fixture.emit({ ...sample(), timestamp });
    context.mock.timers.tick(30_000);
    assert.equal((await pending).timestamp, timestamp);
    assert.deepEqual(fixture.counts(), [1, 1]);
  } finally { context.mock.timers.reset(); }
});

test('an expiring cache cannot satisfy the fallback or the final deadline', async context => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  try {
    const fixture = sourceFixture();
    const pending = waitForLocation(fixture.source, fixture.onInactive, { timeoutMs: 2000 });
    fixture.emit({ ...sample(), timestamp: Date.now() - 59_500 });
    context.mock.timers.tick(1500);
    assert.deepEqual(fixture.counts(), [0, 0]);
    context.mock.timers.tick(500);
    await assert.rejects(pending, (error: unknown) => error instanceof LocationError && error.code === 'timeout');
    assert.deepEqual(fixture.counts(), [1, 1]);
  } finally { context.mock.timers.reset(); }
});

test('backgrounding cancels the request and releases position and activity listeners', async () => {
  const fixture = sourceFixture();
  const pending = waitForLocation(fixture.source, fixture.onInactive);
  fixture.emit({ ...sample(), timestamp: Date.now() - 52_000 });
  fixture.deactivate();
  await assert.rejects(pending, (error: unknown) => error instanceof LocationError && error.code === 'unavailable');
  assert.deepEqual(fixture.counts(), [1, 1]);
});

test('no fix gives an actionable timeout and a subsequent request can succeed', async () => {
  const fixture = sourceFixture();
  await assert.rejects(waitForLocation(fixture.source, fixture.onInactive, { timeoutMs: 1 }), (error: unknown) => error instanceof LocationError && error.code === 'timeout');
  assert.deepEqual(fixture.counts(), [1, 1]);
  const next = waitForLocation(fixture.source, fixture.onInactive);
  fixture.emit(sample());
  assert.deepEqual((await next).coordinate, [7, 45]);
});

test('a synchronous cached fix settles and releases acquisition without restarting it', async () => {
  const fixture = sourceFixture();
  let cacheReads = 0;
  fixture.source.addListener = listener => listener(sample());
  fixture.source.getCurrentPosition = async () => { cacheReads++; return undefined; };
  assert.deepEqual((await waitForLocation(fixture.source, fixture.onInactive)).coordinate, [7, 45]);
  assert.equal(cacheReads, 0);
  assert.deepEqual(fixture.counts(), [1, 1]);
});

test('a request that is already inactive never starts the position source', async () => {
  const fixture = sourceFixture();
  let starts = 0;
  let activityRemovals = 0;
  fixture.source.addListener = () => { starts++; };
  await assert.rejects(waitForLocation(fixture.source, listener => {
    listener();
    return () => { activityRemovals++; };
  }), (error: unknown) => error instanceof LocationError && error.code === 'unavailable');
  assert.equal(starts, 0);
  assert.equal(activityRemovals, 1);
});

test('only a precise grant lets the planner request an origin without asking', async () => {
  const never = () => Promise.reject(new Error('no request'));
  assert.equal(await createLocationLookup(async () => true, never).isAuthorized(), true);
  assert.equal(await createLocationLookup(async () => 'approximate', never).isAuthorized(), false);
  assert.equal(await createLocationLookup(async () => false, never).isAuthorized(), false);
});

test('a task that needs precision asks Android to upgrade an approximate grant and never waits for an imprecise fix', async () => {
  const asked: [boolean, boolean][] = [];
  let acquisitions = 0;
  const acquire = () => { acquisitions++; return new Promise<never>(() => {}); };
  // Refused or dismissed upgrade: Android keeps the approximate grant.
  const refused = createLocationLookup(async (request, precise) => { asked.push([request, precise]); return 'approximate'; }, acquire);
  await assert.rejects(refused.getCurrentLocation({ precise: true }),
    (error: unknown) => error instanceof LocationError && error.code === 'imprecise' && /Posizione imprecisa/.test(error.message));
  assert.deepEqual(asked, [[true, true]], 'the explicit origin request asks for precise location');
  assert.equal(acquisitions, 0, 'no 30-second wait for a fix that cannot be precise enough');
  // Accepted upgrade: a normal precise acquisition follows.
  let accepted: Promise<unknown> | undefined;
  const upgraded = createLocationLookup(async (_request, precise) => precise ? true : 'approximate', () => {
    acquisitions++;
    return Promise.resolve({ coordinate: [7, 45] as [number, number], accuracy: 8, timestamp: Date.now() });
  });
  accepted = upgraded.getCurrentLocation({ precise: true });
  assert.deepEqual(await accepted, { coordinate: [7, 45], accuracy: 8, timestamp: (await accepted as { timestamp: number }).timestamp });
  assert.equal(acquisitions, 1);
  // Browsing Locate keeps the approximate estimate and never asks for more.
  asked.length = 0;
  const browsing = createLocationLookup(async (request, precise) => { asked.push([request, precise]); return 'approximate'; },
    options => { assert.equal(options.approximateOnly, true); return Promise.resolve({ coordinate: [7, 45], accuracy: 2000, timestamp: Date.now() }); });
  await browsing.getCurrentLocation();
  assert.deepEqual(asked, [[true, false]]);
});
