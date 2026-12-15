import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNavigationController } from './navigation-controller';
import { idleNavigation, navigationLocationForReplan, type NavigationPlatform, type NavigationSnapshot } from '../../domain/navigation';
import type { RoutePlan } from '../../domain/types';
import { prepareNavigation } from '../../domain/navigation-permissions';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const options = { destination: { latitude: 45, longitude: 7 }, mode: 'walk' as const };
const snapshot = (revision: number, status: NavigationSnapshot['status'] = 'navigating'): NavigationSnapshot => ({
  ...idleNavigation, revision, status, sessionId: 'session', mode: 'walk', canRetry: status === 'interrupted',
});
function fixture(overrides: Partial<NavigationPlatform> = {}, record?: Parameters<typeof createNavigationController>[1], now?: () => number,
  wallClock?: () => number) {
  const calls: string[] = [];
  let listener: (value: NavigationSnapshot) => void = () => {};
  const platform: NavigationPlatform = {
    supported: true,
    prepareStart: async () => { calls.push('permission'); },
    startNavigation: async () => { calls.push('start'); return snapshot(2, 'waiting-for-fix'); },
    startTransitNavigation: async () => { calls.push('transit-start'); return { ...snapshot(2, 'waiting-for-fix'), mode: 'transit' }; },
    confirmTransitStep: async (_sessionId, action) => { calls.push(action); return snapshot(3); },
    stopNavigation: async () => { calls.push('stop'); return snapshot(4, 'stopped'); },
    retryNavigation: async () => { calls.push('retry'); return snapshot(3, 'waiting-for-fix'); },
    setMuted: async () => snapshot(3),
    getSnapshot: async () => { calls.push('read'); return idleNavigation; },
    subscribe: callback => { listener = callback; return () => { calls.push('unsubscribe'); }; },
    ...overrides,
  };
  const controller = createNavigationController(platform, record, now, wallClock);
  const disconnect = controller.connect();
  return { controller, calls, disconnect, emit: (value: NavigationSnapshot) => listener(value) };
}

test('reattaching restores an interrupted session without permission, positioning or routing commands', async () => {
  const { controller, calls } = fixture({ getSnapshot: async () => snapshot(1, 'interrupted') });
  await Promise.resolve();
  assert.equal(controller.getSnapshot().snapshot.status, 'interrupted');
  assert.deepEqual(calls, []);
  await controller.retry();
  assert.deepEqual(calls, ['permission', 'retry']);
});

test('a delayed initial read cannot replace a more recent native event', async () => {
  const read = deferred<NavigationSnapshot>();
  const { controller, emit } = fixture({ getSnapshot: () => read.promise });
  emit(snapshot(10));
  read.resolve(snapshot(1, 'interrupted'));
  await Promise.resolve();
  assert.equal(controller.getSnapshot().snapshot.revision, 10);
});

test('a recovered turn cancels a pending recalculation before it contacts the route provider', async () => {
  const ready = deferred<void>();
  const { controller, calls, emit } = fixture({ prepareStart: () => ready.promise });
  emit({ ...snapshot(1), canRetry: true, projectionUncertain: true });
  const attempt = controller.retry();
  emit(snapshot(2));
  ready.resolve();
  await attempt;
  assert.deepEqual(calls, ['read']);
  emit({ ...snapshot(3), canRetry: true, projectionUncertain: true });
  await controller.retry();
  assert.deepEqual(calls, ['read', 'retry']);
});

test('Start waits for known native session state and a failed read never assumes the service is idle', async () => {
  const read = deferred<NavigationSnapshot>();
  const { controller, calls } = fixture({ getSnapshot: () => read.promise });
  await controller.start(options);
  assert.deepEqual(calls, []);
  read.reject(new Error('unavailable'));
  await Promise.resolve();
  await controller.start(options);
  assert.deepEqual(calls, []);
  assert.equal(controller.getSnapshot().ready, false);
});

test('successful native reads and events clear the recovered read error without hiding command failures', async () => {
  let readable = false;
  const { controller, emit } = fixture({
    getSnapshot: async () => { if (!readable) throw new Error('bridge unavailable'); return idleNavigation; },
    prepareStart: async () => { throw new Error('location-permission'); },
  });
  await Promise.resolve();
  assert.equal(controller.getSnapshot().ready, false);
  assert.match(controller.getSnapshot().error!, /Stato della navigazione/);
  readable = true;
  await controller.refresh();
  assert.equal(controller.getSnapshot().ready, true);
  assert.equal(controller.getSnapshot().error, null);
  await controller.start(options);
  const denied = controller.getSnapshot().error;
  assert.match(denied!, /posizione precisa/);
  await controller.refresh();
  assert.equal(controller.getSnapshot().error, denied);
  readable = false;
  await controller.refresh();
  emit(snapshot(10));
  assert.equal(controller.getSnapshot().ready, true);
  assert.equal(controller.getSnapshot().error, null);
});

test('Stop while permission is pending prevents the late Start and remains idempotent', async () => {
  const permission = deferred<void>();
  const { controller, calls } = fixture({ prepareStart: () => permission.promise });
  await Promise.resolve();
  const start = controller.start(options);
  await controller.stop();
  permission.resolve();
  await start;
  await controller.stop();
  assert.deepEqual(calls, ['read']);
  assert.equal(controller.getSnapshot().snapshot.status, 'idle');
  assert.equal(controller.getSnapshot().busy, null);
});

test('cancelling permission for a new Start does not send Stop for the previous stopped session', async () => {
  const permission = deferred<void>();
  const { controller, calls } = fixture({ getSnapshot: async () => snapshot(1, 'stopped'), prepareStart: () => permission.promise });
  await Promise.resolve();
  const start = controller.start(options);
  await controller.stop();
  permission.resolve();
  await start;
  assert.deepEqual(calls, []);
  assert.equal(controller.getSnapshot().snapshot.status, 'stopped');
});

test('a delayed Stop from an obsolete controller cannot stop a replacement native session', async () => {
  const deliver = deferred<void>();
  let native = snapshot(10);
  const targets: (string | null)[] = [];
  const { controller, disconnect } = fixture({
    getSnapshot: async () => native,
    stopNavigation: async id => {
      targets.push(id);
      await deliver.promise;
      if (id === null || id === native.sessionId) native = { ...native, revision: 12, status: 'stopped' };
      return native;
    },
  });
  await Promise.resolve();
  const stopping = controller.stop();
  disconnect();
  native = { ...snapshot(11), sessionId: 'replacement' };
  deliver.resolve();
  assert.equal(await stopping, false);
  assert.deepEqual(targets, ['session']);
  assert.equal(native.status, 'navigating');
});

test('Stop targets a new session event while Start is pending, otherwise cancels only a submitted Start', async () => {
  for (const reported of [false, true]) {
    const started = deferred<NavigationSnapshot>();
    const targets: (string | null)[] = [];
    const { controller, emit } = fixture({
      getSnapshot: async () => snapshot(1, 'stopped'),
      startNavigation: () => started.promise,
      stopNavigation: async id => { targets.push(id); return snapshot(4, 'stopped'); },
    });
    await Promise.resolve();
    const start = controller.start(options);
    await Promise.resolve();
    if (reported) emit({ ...snapshot(3, 'waiting-for-fix'), sessionId: 'new-start' });
    await controller.stop();
    started.resolve({ ...snapshot(2, 'waiting-for-fix'), sessionId: 'new-start' });
    await start;
    assert.deepEqual(targets, [reported ? 'new-start' : null]);
    assert.equal(controller.getSnapshot().snapshot.status, 'stopped');
  }
});

test('Stop cancels submitted interrupted Resume before its replacement session event arrives', async () => {
  const resumed = deferred<NavigationSnapshot>();
  let native = snapshot(1, 'interrupted');
  const targets: (string | null)[] = [];
  const { controller } = fixture({
    getSnapshot: async () => native,
    retryNavigation: async () => {
      native = { ...snapshot(2, 'waiting-for-fix'), sessionId: 'resumed' };
      return resumed.promise;
    },
    stopNavigation: async id => {
      targets.push(id);
      if (id === null || id === native.sessionId) native = { ...native, revision: 3, status: 'stopped' };
      return native;
    },
  });
  await Promise.resolve();
  const resume = controller.retry();
  await Promise.resolve();
  assert.equal(native.sessionId, 'resumed');
  assert.equal(await controller.stop(), true);
  assert.deepEqual(targets, [null]);
  resumed.resolve({ ...snapshot(2, 'waiting-for-fix'), sessionId: 'resumed' });
  await resume;
  assert.equal(controller.getSnapshot().snapshot.status, 'stopped');
});

test('Resume permission cancellation and known resumed or same-session retries stay fenced by ID', async () => {
  const permission = deferred<void>();
  const permissionTargets: (string | null)[] = [];
  const pending = fixture({ getSnapshot: async () => snapshot(1, 'interrupted'), prepareStart: () => permission.promise,
    stopNavigation: async id => { permissionTargets.push(id); return snapshot(4, 'stopped'); } });
  await Promise.resolve();
  const preparing = pending.controller.retry();
  await pending.controller.stop();
  permission.resolve();
  await preparing;
  assert.deepEqual(pending.calls, []);
  assert.deepEqual(permissionTargets, ['session']);
  assert.equal(pending.controller.getSnapshot().snapshot.status, 'stopped');

  for (const interrupted of [false, true]) {
    const response = deferred<NavigationSnapshot>();
    const targets: (string | null)[] = [];
    const { controller, emit } = fixture({
      getSnapshot: async () => ({ ...snapshot(1, interrupted ? 'interrupted' : 'error'), canRetry: true }),
      retryNavigation: () => response.promise,
      stopNavigation: async id => { targets.push(id); return snapshot(4, 'stopped'); },
    });
    await Promise.resolve();
    const retry = controller.retry();
    await Promise.resolve();
    if (interrupted) emit({ ...snapshot(2, 'waiting-for-fix'), sessionId: 'resumed' });
    await controller.stop();
    response.resolve(snapshot(3, 'waiting-for-fix'));
    await retry;
    assert.deepEqual(targets, [interrupted ? 'resumed' : 'session']);
  }
});

test('Back confirms active guidance and a late confirmation cannot stop a replacement session', async () => {
  const targets: (string | null)[] = [];
  const { controller, emit } = fixture({ stopNavigation: async id => { targets.push(id); return snapshot(20, 'stopped'); } });
  emit(snapshot(10));
  let confirmStop: (() => void) | undefined;
  assert.equal(controller.back(stop => { confirmStop = stop; }), true);
  assert.deepEqual(targets, []); // Continuing or dismissing the dialog leaves guidance running.
  emit({ ...snapshot(11), sessionId: 'replacement' });
  confirmStop!();
  await Promise.resolve();
  assert.deepEqual(targets, []);
  controller.back(stop => { confirmStop = stop; });
  confirmStop!();
  await Promise.resolve();
  assert.deepEqual(targets, ['replacement']);
});

test('Back cancels pending permission and closes terminal states without a guidance confirmation', async () => {
  const permission = deferred<void>();
  const pending = fixture({ prepareStart: () => permission.promise });
  await Promise.resolve();
  assert.equal(pending.controller.back(() => assert.fail('Idle has no confirmation')), false);
  const start = pending.controller.start(options);
  assert.equal(pending.controller.back(() => assert.fail('Pending Start cancels')), true);
  permission.resolve();
  await start;
  assert.deepEqual(pending.calls, ['read']);
  for (const status of ['arrived', 'error', 'interrupted'] as const) {
    const { controller, emit, calls } = fixture();
    emit(snapshot(1, status));
    assert.equal(controller.back(() => assert.fail('Terminal Back closes')), true);
    await Promise.resolve();
    assert.ok(calls.includes('stop'));
  }
});

test('a dismissed controller or repeated Back confirmation cannot submit another Stop', async () => {
  const { controller, emit, disconnect, calls } = fixture();
  emit(snapshot(10));
  let confirmStop: (() => void) | undefined;
  controller.back(stop => { confirmStop = stop; });
  disconnect();
  confirmStop!();
  await Promise.resolve();
  assert.equal(calls.includes('stop'), false);
  controller.back(stop => { confirmStop = stop; });
  confirmStop!();
  confirmStop!();
  await Promise.resolve();
  assert.equal(calls.filter(call => call === 'stop').length, 1);
});

test('new native events beat delayed command results and duplicate Start is coalesced', async () => {
  const started = deferred<NavigationSnapshot>();
  let starts = 0;
  const { controller, emit } = fixture({ startNavigation: () => { starts += 1; return started.promise; } });
  await Promise.resolve();
  const first = controller.start(options);
  await controller.start(options);
  emit(snapshot(8));
  started.resolve(snapshot(2, 'waiting-for-fix'));
  await first;
  assert.equal(starts, 1);
  assert.equal(controller.getSnapshot().snapshot.status, 'navigating');
  assert.equal(controller.getSnapshot().snapshot.revision, 8);
});

test('Stop fences late errors and does not expose native raw errors', async () => {
  const started = deferred<NavigationSnapshot>();
  const { controller } = fixture({ startNavigation: () => started.promise });
  await Promise.resolve();
  const start = controller.start(options);
  await Promise.resolve();
  await controller.stop();
  started.reject(new Error('secret coordinates in provider URL'));
  await start;
  assert.equal(controller.getSnapshot().error, null);
  const failed = fixture({ prepareStart: async () => { throw new Error('secret coordinates in provider URL'); } });
  await Promise.resolve();
  await failed.controller.start(options);
  assert.equal(failed.controller.getSnapshot().error?.includes('secret'), false);
});

test('location events retain route identity; rerouting replaces geometry and disconnect rejects late events', () => {
  const { controller, emit, disconnect } = fixture();
  const route = { geometry: [options.destination, { latitude: 45.1, longitude: 7.1 }], source: 'FOSSGIS', fetchedAt: 100 };
  emit({ ...snapshot(5), routeRevision: 1, route });
  emit({ ...snapshot(6), routeRevision: 1 });
  assert.equal(controller.getSnapshot().snapshot.route, route);
  const replacement = { ...route, fetchedAt: 200 };
  emit({ ...snapshot(7), routeRevision: 2, route: replacement });
  assert.equal(controller.getSnapshot().snapshot.route, replacement);
  disconnect();
  emit(snapshot(8, 'stopped'));
  assert.equal(controller.getSnapshot().snapshot.revision, 7);
});

test('route deltas clear on explicit null or a new session and late full reads only fill matching missing geometry', async () => {
  const read = deferred<NavigationSnapshot>();
  const { controller, emit } = fixture({ getSnapshot: () => read.promise });
  const route = { geometry: [options.destination], source: 'FOSSGIS', fetchedAt: 100 };
  emit({ ...snapshot(5), routeRevision: 1 });
  read.resolve({ ...snapshot(4, 'waiting-for-fix'), routeRevision: 1, route });
  await Promise.resolve();
  assert.equal(controller.getSnapshot().snapshot.route, route);
  assert.equal(controller.getSnapshot().snapshot.status, 'navigating');
  emit({ ...snapshot(6), routeRevision: 1, route: null });
  assert.equal(controller.getSnapshot().snapshot.route, null);
  emit({ ...snapshot(7), routeRevision: 2, route });
  emit({ ...snapshot(8), sessionId: 'new-session', routeRevision: 2 });
  assert.equal(controller.getSnapshot().snapshot.route, undefined);
});

test('diagnostics retain only session transitions and fixed failures across position ticks', async () => {
  const recorded: string[] = [];
  const { controller, emit } = fixture({}, state => recorded.push(state));
  await Promise.resolve();
  await controller.start(options);
  for (let revision = 3; revision < 30; revision++) emit(snapshot(revision));
  emit({ ...snapshot(30, 'location-degraded'), problem: 'location-stale' });
  emit({ ...snapshot(31, 'error'), problem: 'engine-unavailable' });
  emit({ ...snapshot(32, 'error'), problem: 'engine-unavailable' });
  assert.deepEqual(recorded, ['start-requested', 'waiting-for-fix', 'active', 'degraded', 'location-stale', 'engine-unavailable']);
});

test('a settled start wait records one fixed start-timeout code without coordinates', async () => {
  const recorded: string[] = [];
  const { controller, emit } = fixture({}, state => recorded.push(state));
  await Promise.resolve();
  await controller.start(options);
  const waiting = { ...snapshot(3, 'waiting-for-fix'), lastFixAccuracyMeters: 38, requiredAccuracyMeters: 35, fixProvider: 'gps' as const };
  for (let revision = 3; revision < 10; revision++) emit({ ...waiting, revision, lastFixAccuracyMeters: 36 + revision });
  const settled = { ...waiting, revision: 10, status: 'location-degraded' as const, problem: 'location-inaccurate' as const, startTimedOut: true, bestRejectedAccuracyMeters: 38, canRetry: true };
  emit(settled);
  emit({ ...settled, revision: 11, lastFixAccuracyMeters: 41 });
  emit({ ...snapshot(12, 'routing') });
  assert.deepEqual(recorded, ['start-requested', 'waiting-for-fix', 'degraded', 'location-inaccurate', 'start-timeout', 'routing']);
  assert.ok(recorded.every(state => !/\d/.test(state)));
});

test('foreground-required and invalid command failures get specific messages and fixed diagnostics', async () => {
  const recorded: string[] = [];
  const failure = (code: string) => Object.assign(new Error('raw native text'), { code });
  const { controller } = fixture({ startNavigation: async () => { throw failure('foreground-required'); } }, state => recorded.push(state));
  await Promise.resolve();
  await controller.start(options);
  assert.match(controller.getSnapshot().error ?? '', /primo piano/);
  assert.ok(!(controller.getSnapshot().error ?? '').includes('raw native text'));
  assert.deepEqual(recorded, ['start-requested', 'foreground-required']);
});

test('invalid and unknown command codes get fixed diagnostics; unknown codes are shown only as safe identifiers', async () => {
  const recorded: string[] = [];
  const failure = (code: string) => Object.assign(new Error('raw native text with /private/path'), { code });
  let code = 'invalid';
  const { controller } = fixture({ startNavigation: async () => { throw failure(code); } }, state => recorded.push(state));
  await Promise.resolve();
  await controller.start(options);
  assert.match(controller.getSnapshot().error ?? '', /non validi/);
  code = 'ERR_ARGUMENT_CAST';
  await controller.start(options);
  assert.equal(controller.getSnapshot().error, 'Operazione non riuscita (codice ERR_ARGUMENT_CAST). Controlla lo stato della navigazione e riprova.');
  code = 'not a code: /secret';
  await controller.start(options);
  assert.ok(!(controller.getSnapshot().error ?? '').includes('secret'));
  assert.deepEqual(recorded, ['start-requested', 'invalid', 'start-requested', 'native-error', 'start-requested', 'native-error']);
});

test('a provider-disabled session records location-disabled', async () => {
  const recorded: string[] = [];
  const { emit } = fixture({}, state => recorded.push(state));
  await Promise.resolve();
  emit({ ...snapshot(5, 'location-degraded'), problem: 'location-disabled' });
  assert.deepEqual(recorded, ['degraded', 'location-disabled']);
});

test('a double tap cannot silently board and alight, and undo is available immediately', async () => {
  let time = 0;
  let revision = 1;
  const actions: string[] = [];
  const transit = () => ({ ...snapshot(++revision), mode: 'transit' as const });
  const { controller, emit } = fixture({
    confirmTransitStep: async (_id, action) => { actions.push(action); return transit(); },
  }, undefined, () => time);
  emit(transit());
  await controller.confirmTransit('board');
  time += 175;
  await controller.confirmTransit('alight');
  assert.deepEqual(actions, ['board']);
  await controller.confirmTransit('undo');
  await controller.confirmTransit('board');
  time += 500;
  await controller.confirmTransit('alight');
  assert.deepEqual(actions, ['board', 'undo', 'board', 'alight']);
});

test('explicit transit confirmations remain usable without GPS, and Stop rejects late confirmation responses', async () => {
  const confirmation = deferred<NavigationSnapshot>();
  const { controller, emit, calls } = fixture({ confirmTransitStep: async (_id, action) => { calls.push(action); return confirmation.promise; } });
  emit({ ...snapshot(2, 'location-degraded'), mode: 'transit', problem: 'location-stale' });
  const confirming = controller.confirmTransit('alight');
  await controller.stop();
  confirmation.resolve({ ...snapshot(3), mode: 'transit' });
  await confirming;
  assert.ok(calls.includes('alight'));
  assert.equal(controller.getSnapshot().snapshot.status, 'stopped');
});

test('mounted subscribers receive lost and recovered confidence while the transit admission error stays latched', async () => {
  const now = Date.UTC(2026, 9, 12, 12);
  const { controller, emit, calls } = fixture({}, undefined, undefined, () => now);
  await Promise.resolve();
  const rejected: NavigationSnapshot = { ...snapshot(10, 'error'), mode: 'transit', problem: 'transit-replan-needed',
    locationUsable: true, location: { ...options.destination, accuracyMeters: 8, timestamp: now } };
  const origins: ReturnType<typeof navigationLocationForReplan>[] = [];
  const problems: NavigationSnapshot['problem'][] = [];
  controller.subscribe(() => {
    const current = controller.getSnapshot().snapshot;
    origins.push(navigationLocationForReplan(current, now));
    problems.push(current.problem);
  });
  emit(rejected);
  emit({ ...rejected, revision: 11, locationUsable: false });
  emit({ ...rejected, revision: 12, locationUsable: true });
  assert.deepEqual(origins, [options.destination, null, options.destination]);
  assert.deepEqual(problems, Array(3).fill('transit-replan-needed'));
  assert.deepEqual(calls, ['read']); // Recovery events never retry admission or start a route request.
});

test('an ignored Start is recorded and a stale command error can be dismissed', async () => {
  const recorded: string[] = [];
  const { controller, emit } = fixture({ startNavigation: async () => { throw Object.assign(new Error('x'), { code: 'invalid' }); } }, state => recorded.push(state));
  await Promise.resolve();
  await controller.start(options);
  assert.ok(controller.getSnapshot().error);
  controller.dismissError();
  assert.equal(controller.getSnapshot().error, null);
  emit({ ...snapshot(9, 'navigating') });
  await controller.start(options);
  assert.deepEqual(recorded, ['start-requested', 'invalid', 'active', 'start-ignored']);
});

test('a transit Start keeps its plan for the follow screen and a Start while busy is recorded, not dropped silently', async () => {
  const recorded: string[] = [];
  const pending = deferred<NavigationSnapshot>();
  const { controller, calls } = fixture({ startTransitNavigation: () => { calls.push('transit-start'); return pending.promise; } }, state => recorded.push(state));
  await Promise.resolve();
  const plan = { id: 'p', fetchedAt: 1 } as unknown as RoutePlan;
  const started = controller.startTransit({ plan, origin: options.destination, destination: options.destination });
  assert.equal(controller.getSnapshot().startKind, 'transit');
  assert.equal(controller.getSnapshot().transitPlan, plan);
  await controller.start(options);
  assert.deepEqual(recorded, ['start-requested', 'start-ignored']);
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(calls, ['read', 'permission', 'transit-start']);
  pending.resolve({ ...snapshot(2, 'navigating'), mode: 'transit' });
  await started;
  assert.equal(controller.getSnapshot().busy, null);
  assert.equal(controller.getSnapshot().transitPlan, plan, 'the plan stays with the session');
});

test('a call the native bridge rejects (ERR_UNEXPECTED) gets its own message and diagnostic', async () => {
  const recorded: string[] = [];
  const { controller } = fixture({ startTransitNavigation: async () => { throw Object.assign(new Error('Value is undefined, expected an Object'), { code: 'ERR_UNEXPECTED' }); } }, state => recorded.push(state));
  await Promise.resolve();
  await controller.startTransit({ plan: { fetchedAt: 1 } as unknown as RoutePlan, origin: options.destination, destination: options.destination });
  assert.match(controller.getSnapshot().error ?? '', /^Il viaggio non è stato passato al modulo di navigazione/);
  assert.deepEqual(recorded, ['start-requested', 'bridge-error']);
});

test('mute applies to a transit session as to road guidance', async () => {
  const muted: [string, boolean][] = [];
  const { controller, emit } = fixture({ setMuted: async (sessionId, value) => { muted.push([sessionId, value]); return { ...snapshot(6), mode: 'transit', voice: value ? 'muted' : 'ready' }; } });
  await Promise.resolve();
  emit({ ...snapshot(5), mode: 'transit', voice: 'ready' });
  await controller.toggleMuted();
  assert.deepEqual(muted, [['session', true]]);
  assert.equal(controller.getSnapshot().snapshot.voice, 'muted');
  await controller.toggleMuted();
  assert.deepEqual(muted, [['session', true], ['session', false]]);
});

test('a late read failure cannot disable an attached session or leak after disconnect', async () => {
  for (const disconnectFirst of [true, false]) {
    const read = deferred<NavigationSnapshot>();
    const { controller, emit, disconnect } = fixture({ getSnapshot: () => read.promise });
    emit(snapshot(9));
    if (disconnectFirst) disconnect();
    read.reject(new Error('late'));
    await Promise.resolve();
    assert.equal(controller.getSnapshot().ready, true);
    assert.equal(controller.getSnapshot().error, null);
  }
});

test('recoverable provider error deltas keep the last route available for inspection', () => {
  const { controller, emit } = fixture();
  const route = { geometry: [options.destination], source: 'FOSSGIS', fetchedAt: 100 };
  emit({ ...snapshot(5), routeRevision: 1, route });
  emit({ ...snapshot(6, 'error'), routeRevision: 1, canRetry: true, problem: 'route-network' });
  assert.equal(controller.getSnapshot().snapshot.route, route);
  emit({ ...snapshot(7, 'error'), routeRevision: 1, canRetry: false });
  assert.equal(controller.getSnapshot().snapshot.route, undefined);
});

test('permission preparation distinguishes a manual transit resume from road positioning retries', async () => {
  const prepared: Parameters<NavigationPlatform['prepareStart']>[0][] = [];
  const { controller, emit } = fixture({ prepareStart: async options => { prepared.push(options); } });
  emit({ ...snapshot(1, 'interrupted'), mode: 'transit', manualTransit: true });
  await controller.retry();
  emit({ ...snapshot(4, 'location-degraded'), mode: 'walk', canRetry: true });
  await controller.retry();
  assert.deepEqual(prepared, [
    { transit: true, manualTransit: true, newSession: true },
    { transit: false, manualTransit: false, newSession: false },
  ]);
});

test('Stop, a detached screen or replacement session cancels pending permissions and native launch', async () => {
  for (const cancellation of ['stop', 'disconnect', 'replace']) {
    const precise = deferred<boolean>();
    const prompts: string[] = [];
    const { controller, calls, emit, disconnect } = fixture({
      prepareStart: (options, current) => prepareNavigation(options, current, {
        precise: async () => false,
        requestPrecise: () => { prompts.push('location'); return precise.promise; },
        positioningAvailable: async () => true,
        requestNotifications: async () => { prompts.push('notifications'); },
      }),
    });
    await Promise.resolve();
    const start = controller.start(options);
    await Promise.resolve();
    assert.deepEqual(prompts, ['location']);
    if (cancellation === 'stop') await controller.stop();
    else if (cancellation === 'disconnect') disconnect();
    else emit({ ...snapshot(6), sessionId: 'replacement' });
    precise.resolve(true);
    await start;
    assert.deepEqual(prompts, ['location']);
    assert.equal(calls.includes('start'), false);
  }
});

test('early transfer event retrieves its boarding from a late full read and keeps it until Stop', async () => {
  const read = deferred<NavigationSnapshot>();
  const { controller, emit } = fixture({ getSnapshot: () => read.promise });
  const transfer: NavigationSnapshot = {
    ...snapshot(2), mode: 'transit', manualTransit: true, routeRevision: 7,
    transit: { phase: 'transfer', legCount: 2, legIndex: 0, fetchedAt: 100, timingStatus: 'unknown',
      canConfirmWalking: true, canConfirmAlighting: false, canConfirmBoarding: false },
  };
  emit(transfer);
  const base = { interlineWithPreviousLeg: false, geometry: [], distanceMeters: 120, durationSeconds: 100 };
  read.resolve({ ...transfer, revision: 1, route: {
    source: 'MATO / 5T', fetchedAt: 100, geometry: [], transitLegs: [
      { ...base, from: 'A', to: 'B', departureAt: 100, arrivalAt: 100_100, mode: 'walk', transitLeg: false, timingStatus: 'unknown' },
      { ...base, from: 'B', to: 'C', departureAt: 200_100, arrivalAt: 300_100, mode: 'bus', transitLeg: true, timingStatus: 'scheduled',
        fromStop: { id: 'mato:gtt:470', code: '470', name: 'CARDUCCI' }, line: '4' },
    ],
  } });
  await Promise.resolve();
  const recovered = controller.getSnapshot();
  assert.equal(recovered.snapshot.revision, 2);
  assert.equal(recovered.transitPlan?.legs[1]?.fromStop?.code, '470');
  emit({ ...transfer, revision: 3, transit: { ...transfer.transit!, phase: 'board', legIndex: 1, canConfirmBoarding: true } });
  assert.equal(controller.getSnapshot().transitPlan, recovered.transitPlan);
  await controller.stop();
  assert.equal(controller.getSnapshot().transitPlan, null);
});

test('each new fix is dated by the device clock on arrival; a resume read of the same fix keeps that date', async () => {
  let wall = Date.UTC(2026, 11, 14, 10);
  const fix = { latitude: 45, longitude: 7, accuracyMeters: 6, timestamp: wall + 18_000, elapsedMs: 1_000 };
  const walking = (revision: number, location = fix): NavigationSnapshot => ({ ...snapshot(revision), locationUsable: true, location });
  let read = walking(5);
  const { controller, emit } = fixture({ getSnapshot: async () => read }, undefined, undefined, () => wall);
  await Promise.resolve();
  const first = controller.getSnapshot().snapshot.location;
  assert.equal(first?.receivedAt, wall, 'GNSS time 18 s ahead is not the receipt time');
  wall += 1_000;
  emit(walking(6));
  assert.equal(controller.getSnapshot().snapshot.location?.receivedAt, wall - 1_000, 'a repeated event keeps the first receipt');
  wall += 60_000;
  read = walking(7);
  await controller.refresh();
  assert.equal(controller.getSnapshot().snapshot.location?.receivedAt, wall - 61_000, 'a resume read cannot make the old fix current');
  emit(walking(8, { ...fix, elapsedMs: 62_000, timestamp: wall - 20_000 }));
  assert.equal(controller.getSnapshot().snapshot.location?.receivedAt, wall, 'a new sample is current on arrival');
});
