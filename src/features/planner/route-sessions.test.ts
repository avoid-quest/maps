import test from 'node:test';
import assert from 'node:assert/strict';
import type { RoutePlan } from '../../domain/types';
import { ServiceError } from '../../services/network';
import type { PlanRouteOptions } from '../../services/routing';
import { FakeClock, deferred, flush } from '../app/active-refresh.test-support';
import { initialTaskState, plannerInFront, plannerTask, taskReducer, type TaskAction } from '../app/task-model';
import { createRouteSessions, planningQuery } from './route-sessions';
import { routeFailureHint, routeQueryKey, selectedRoute } from './route-state';

const from = { latitude: 45.07, longitude: 7.68 };
const to = { latitude: 45.034, longitude: 7.667 };
const destination = { id: 'm', name: 'Museo', source: 'Test', attributions: [], coordinate: to };
const stop = { id: '472', code: '472', name: 'Castello', lines: ['15'], coordinate: { ...from, longitude: 7.685 } };
const walk = { type: 'beginRoute', viewport: from, locating: false, mode: 'walk',
  destination: { ...destination, name: stop.name, id: stop.id, coordinate: stop.coordinate } } as const;

function setup() {
  const clock = new FakeClock();
  const calls: { options: PlanRouteOptions; response: ReturnType<typeof deferred<RoutePlan[]>> }[] = [];
  const sessions = createRouteSessions(async options => {
    const response = deferred<RoutePlan[]>();
    calls.push({ options, response });
    return response.promise;
  }, clock);
  let state = initialTaskState;
  const show = () => sessions.show(plannerTask(state)?.session ?? 0, planningQuery(state), plannerInFront(state));
  const move = (...actions: TaskAction[]) => {
    for (const action of actions) {
      state = taskReducer(state, action);
      sessions.transition(state);
    }
    show();
  };
  const read = () => sessions.read(plannerTask(state)?.session ?? 0, routeQueryKey(planningQuery(state)!));
  const plan = (id: string, mode: RoutePlan['mode'] = 'transit'): RoutePlan => ({
    id, mode, fetchedAt: clock.wall, legs: [], geometry: [], source: 'Test', warnings: [], transferCount: 1,
    distanceMeters: 100, durationSeconds: 100, walkingDistanceMeters: 0, walkingDurationSeconds: 0, waitingDurationSeconds: 0,
  });
  const begin = () => move({ type: 'focusSearch' }, { type: 'openPlace', place: destination },
    { type: 'beginRoute', viewport: from, locating: false, mode: 'transit' }, { type: 'setOrigin', coordinate: from });
  return { calls, sessions, clock, move, show, read, plan, begin };
}

test('returning from directions to a platform restores the chosen alternative and its original refresh deadline', async () => {
  const h = setup();
  h.begin();
  const selected = h.plan('second');
  h.calls[0]!.response.resolve([h.plan('first'), selected]); await flush();
  h.sessions.select('second');
  h.clock.advance(15_000);
  h.move({ type: 'openJourneyStop', stop });
  assert.equal(h.clock.timerCount, 0);
  h.move(walk, { type: 'setOrigin', coordinate: from });
  assert.equal(h.calls[1]!.options.mode, 'walk');
  assert.equal(h.read().loading, true);
  h.move({ type: 'back' });
  assert.equal(h.calls[1]!.options.signal?.aborted, true);
  h.calls[1]!.response.resolve([h.plan('late', 'walk')]); await flush();
  assert.equal(selectedRoute(h.read()), selected);
  h.move({ type: 'back' });
  assert.equal(h.read().plans.length, 2);
  assert.equal(h.calls.length, 2);
  assert.equal(h.clock.nextDue, 120_000);
  h.clock.advance(105_000);
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls[2]!.options.mode, 'transit');
  h.move({ type: 'openTab', tab: 'browse' });
  assert.equal(h.calls[2]!.options.signal?.aborted, true);
  assert.deepEqual(h.sessions.read(1, routeQueryKey(h.calls[0]!.options)).plans, []);
});

test('a withdrawn journey cannot be recovered as a startable departure', async () => {
  const h = setup();
  h.begin();
  const query = h.calls[0]!.options;
  const selected = h.plan('chosen');
  h.calls[0]!.response.resolve([h.plan('first'), selected]); await flush();
  h.sessions.select('chosen');
  assert.deepEqual(h.sessions.preview(1, query), { plan: selected, savedSourceKey: null });
  h.sessions.refresh();
  const replacement = h.plan('replacement');
  h.calls[1]!.response.resolve([replacement]); await flush();
  assert.equal(h.read().retainedSelection, selected, 'available for comparison only');
  assert.equal(h.sessions.preview(1, query), null, 'recover endpoints only');
  h.sessions.select('replacement');
  assert.deepEqual(h.sessions.preview(1, query), { plan: replacement, savedSourceKey: null });
  h.sessions.dispose();
});

test('saved itinerary stays local after a walk, Back and a long pause', async () => {
  const h = setup();
  const query = { from, to, mode: 'transit', transitTime: { kind: 'now' } } as const;
  const journey = { query, plan: h.plan('saved'), originLabel: 'A', destinationLabel: 'B' };
  h.sessions.restore(1, journey);
  h.move({ type: 'restoreJourney', origin: { coordinate: from, label: 'A' }, destination, travel: query });
  assert.equal(h.calls.length, 0);
  h.move({ type: 'openJourneyStop', stop }, walk, { type: 'setOrigin', coordinate: from });
  assert.equal(h.calls[0]!.options.mode, 'walk');
  h.calls[0]!.response.resolve([h.plan('walk', 'walk')]); await flush();
  h.move({ type: 'back' }, { type: 'back' });
  h.clock.jump(600_000);
  assert.equal(h.read().saved, true);
  assert.equal(selectedRoute(h.read()), journey.plan);
  assert.equal(h.calls.length, 1, 'no disclosure on return');
  h.sessions.refresh();
  assert.equal(h.calls.length, 2);
  h.sessions.dispose();
});

test('a changed stop lookup covers a saved journey without resending the route or reusing its session', () => {
  const h = setup();
  const query = { from, to, mode: 'transit', transitTime: { kind: 'now' } } as const;
  const journey = { query, plan: h.plan('saved'), originLabel: 'A', destinationLabel: 'B' };
  h.sessions.restore(1, journey);
  h.move({ type: 'restoreJourney', origin: { coordinate: from, label: 'A' }, destination, travel: query });
  h.move({ type: 'openJourneyStop', stop }, { type: 'followUpSearch' });
  h.clock.jump(600_000);
  assert.equal(h.calls.length, 0);
  h.move({ type: 'openStop', stop }, walk, { type: 'setOrigin', coordinate: from });
  assert.deepEqual(h.calls.map(call => call.options.mode), ['walk']);
  h.move({ type: 'back' }, { type: 'back' }, { type: 'back' }, { type: 'back' });
  assert.equal(h.calls[0]?.options.signal?.aborted, true);
  assert.equal(selectedRoute(h.read()), journey.plan);
  assert.equal(h.read().saved, true);
  assert.equal(h.calls.length, 1, 'Back is not a request for a new trip');
  h.move({ type: 'openJourneyStop', stop }, { type: 'followUpSearch' }, { type: 'openTab', tab: 'browse' });
  assert.equal(h.sessions.preview(1, query), null, 'Close releases the suspended planner too');
  h.sessions.dispose();
});

test('interrupting the first road request retries once on return, but never refreshes an existing preview', async () => {
  const h = setup();
  h.move({ type: 'openStop', stop }, walk, { type: 'setOrigin', coordinate: from });
  h.sessions.suspend();
  assert.equal(h.calls[0]!.options.signal?.aborted, true);
  h.show(); h.show();
  assert.equal(h.calls.length, 1, 'wait for the old slot to settle');
  h.calls[0]!.response.reject(new Error('interrupted')); await flush();
  assert.equal(h.calls.length, 2);
  const road = h.plan('road', 'walk');
  h.calls[1]!.response.resolve([road]); await flush();
  h.sessions.suspend(); h.clock.jump(600_000); h.show();
  assert.equal(h.calls.length, 2);
  assert.equal(selectedRoute(h.read()), road);
});

test('an offline road retry interrupted by Home resumes once, even across a second quick app switch', async () => {
  const h = setup();
  h.move({ type: 'openStop', stop }, walk, { type: 'setOrigin', coordinate: from });
  h.calls[0]!.response.reject(new ServiceError('offline', 'network')); await flush();
  assert.equal(h.read().error, 'offline');
  assert.equal(routeFailureHint(h.read().failureKind), 'Controlla la connessione');
  assert.equal(routeFailureHint('rate-limit'), 'Attendi prima di riprovare');
  assert.equal(routeFailureHint('unavailable'), 'Riprova o cambia percorso');
  assert.equal(routeFailureHint('network', true), 'Controlla la rete');
  assert.equal(routeFailureHint('rate-limit', true), 'Attendi e riprova');
  assert.equal(routeFailureHint('unavailable', true), 'Cambia percorso');
  h.sessions.refresh();
  assert.equal(h.read().failureKind, undefined);
  assert.equal(h.read().loading, true);
  h.sessions.suspend(); h.show();
  h.sessions.suspend(); h.show();
  assert.equal(h.calls[1]!.options.signal?.aborted, true);
  assert.equal(h.calls.length, 2, 'a superseded request still occupies the transport slot');
  h.calls[1]!.response.resolve([h.plan('obsolete', 'walk')]); await flush();
  assert.equal(h.calls.length, 3);
  assert.equal(h.read().loading, true);
  assert.equal(selectedRoute(h.read()), null);
  const road = h.plan('new', 'walk');
  h.calls[2]!.response.resolve([road]); await flush();
  assert.equal(selectedRoute(h.read()), road);
  assert.equal(h.read().error, '');
  h.sessions.suspend(); h.clock.jump(600_000); h.show();
  assert.equal(h.calls.length, 3);
  h.sessions.dispose();
});

test('changing mode and then the destination keeps late completions out of the new preview', async () => {
  const h = setup();
  h.begin();
  h.move({ type: 'setTravelMode', mode: 'bicycle' });
  h.move({ type: 'setDestination', place: walk.destination });
  assert.deepEqual(h.calls.map(call => call.options.signal?.aborted), [true, true, false]);
  assert.equal(h.calls[2]!.options.to, stop.coordinate);
  const current = h.plan('current', 'bicycle');
  h.calls[2]!.response.resolve([current]);
  h.calls[0]!.response.resolve([h.plan('late')]);
  h.calls[1]!.response.reject(new Error('late'));
  await flush();
  assert.equal(selectedRoute(h.read()), current);
  assert.equal(h.read().error, '');
});

test('choose the arrival time first, then tap a departure without issuing a default request or accepting late GPS', () => {
  for (const locating of [false, true]) {
    const h = setup();
    const transitTime = { kind: 'arrive-by', date: '2026-12-16', time: '10:30' } as const;
    h.move({ type: 'openPlace', place: destination }, { type: 'beginRoute', viewport: from, locating, mode: 'transit' });
    h.move({ type: 'setTransitTime', transitTime });
    assert.equal(h.calls.length, 0);
    h.move({ type: 'setOrigin', coordinate: from });
    h.move({ type: 'originLocated', coordinate: to });
    assert.equal(h.calls.length, 1);
    assert.deepEqual(h.calls[0]!.options.from, from);
    assert.deepEqual(h.calls[0]!.options.transitTime, transitTime);
    h.sessions.dispose();
  }
});

test('an action belongs to its planner session and query, and survives a refresh of that session', async () => {
  const h = setup();
  h.begin();
  const query = h.calls[0]!.options;
  const key = routeQueryKey(query);
  assert.equal(h.sessions.owns(1, key), true);
  h.calls[0]!.response.resolve([h.plan('first')]); await flush();
  h.sessions.refresh();
  h.calls[1]!.response.resolve([h.plan('replacement')]); await flush();
  assert.equal(h.sessions.owns(1, key), true, 'a background or explicit refresh keeps the session');
  h.move({ type: 'swapEndpoints' });
  assert.equal(h.sessions.owns(1, key), false, 'the swapped query is another plan');
  h.move({ type: 'swapEndpoints' });
  const saved = { from, to, mode: 'transit', transitTime: { kind: 'now' } } as const;
  assert.equal(routeQueryKey(saved), key);
  h.move({ type: 'restoreJourney', origin: { coordinate: from, label: 'A' }, destination, travel: saved });
  h.sessions.restore(2, { query: saved, plan: h.plan('saved'), originLabel: 'A', destinationLabel: 'B' });
  h.show();
  assert.equal(h.sessions.owns(1, key), false, 'another saved trip is another session, even for the same query');
  assert.equal(h.sessions.owns(2, key), true);
  h.sessions.dispose();
});
