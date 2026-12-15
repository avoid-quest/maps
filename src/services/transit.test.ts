import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { Root } from 'protobufjs/light';
import schema from '../data/gtfs-realtime-schema.json';
import { getScheduledBoard, getStopBoard, getTransitAlerts, RealtimeUnavailableError } from './transit';
import { ServiceError } from './network';
import { timetableService } from '../transit-data/runtime';
import { scheduledEvents } from '../transit-data/scheduled-board';
import { serviceTime } from '../transit-data/calendar';
import { bundledManifest } from '../transit-data/bundled';
import { catalogStop } from '../transit-data/stop-catalog';

const Feed = Root.fromJSON(schema).lookupType('transit_realtime.FeedMessage');
const response = (feed: unknown) => new Response(Feed.encode(Feed.fromObject(feed as object)).finish() as unknown as BodyInit);
/** Castello (public code 472) in the bundled package. */
const CASTELLO = '3019';
const day = bundledManifest.valid_from < '20261102' && bundledManifest.valid_to >= '20261102' ? '20261102' : bundledManifest.valid_from;

test('bundled package: Castello shows scheduled rows offline and joins delay-only GTT updates', { timeout: 30_000 }, async () => {
  const originalFetch = global.fetch; const originalNow = Date.now;
  let now = serviceTime(day, 8 * 3600); const requested: string[] = [];
  Date.now = () => now;
  try {
    global.fetch = async () => { throw new Error('scheduled rows must not need the network'); };
    const offline = await getScheduledBoard(CASTELLO);
    assert.ok(offline.rows.length >= 10, 'scheduled departures render without any request');
    assert.ok(offline.rows.every(row => row.provider === 'gtt' && row.realtimeState === 'scheduled' || row.mode === 'metro'));
    assert.equal(offline.stop.name, 'Fermata 472 - CASTELLO');

    const { reader } = await timetableService.current();
    const { events } = await scheduledEvents(reader, CASTELLO, now, { lookbackMs: 0, horizonMs: 30 * 60_000 });
    const target = events.find(event => event.position > 0)!;
    const sequence = target.pattern.sequences[target.position]!;
    const start = target.trip.start;
    const clock = [Math.floor(start / 3600), Math.floor(start / 60) % 60, start % 60].map(part => String(part).padStart(2, '0')).join(':');
    // Delay-only arrival at an earlier stop: GTT's prevalent shape (no time, no stop_id).
    const upstream = target.pattern.sequences[target.position - 1]!;
    const feed = { header: { gtfsRealtimeVersion: '2.0', timestamp: now / 1000 }, entity: [
      { id: 'match', tripUpdate: { timestamp: (now - 20_000) / 1000, trip: { tripId: target.trip.tripId, startDate: day, startTime: clock }, stopTimeUpdate: [{ stopSequence: upstream, arrival: { delay: 150 } }] } },
      { id: 'foreign', tripUpdate: { timestamp: (now - 20_000) / 1000, trip: { tripId: 'not-in-package' }, stopTimeUpdate: [{ stopSequence: 1, arrival: { delay: 0 } }] } },
    ] };
    global.fetch = async input => { requested.push(String(input)); return response(feed); };
    const board = await getStopBoard(CASTELLO);
    const row = board.rows.find(candidate => candidate.gtt.tripId === target.trip.tripId && candidate.scheduledAt === target.scheduledAt)!;
    assert.equal(row.realtimeState, 'realtime-with-source-time');
    assert.equal(row.timeBasis, 'propagated'); assert.equal(row.event, 'arrival');
    assert.equal(row.predictedAt, target.origin + (target.start + target.vector.arrivals[target.position]! + 150) * 1000);
    assert.equal(board.realtime.state, 'ok'); assert.equal(board.realtime.unmatchedTrips, 1);
    assert.ok(!board.notices.some(notice => notice.code === 'realtime-unmatched'), 'partial mismatches stay in diagnostics');
    assert.equal(sequence, target.pattern.sequences[target.position]);

    // A second stop reuses the same citywide retrieval; the selected stop is never sent.
    await getStopBoard('6');
    assert.deepEqual(requested, ['https://percorsieorari.gtt.to.it/das_gtfsrt/trip_update.aspx']);

    // Realtime failure keeps scheduled rows and backs off through the refresh controller.
    now += 60_000;
    global.fetch = async () => new Response('', { status: 503 });
    await assert.rejects(getStopBoard(CASTELLO), (error: unknown) => error instanceof RealtimeUnavailableError && error.board.rows.length > 0 && error.board.realtime.state === 'unavailable');
    await assert.rejects(getStopBoard('not-a-stop'), (error: unknown) => error instanceof ServiceError && error.kind === 'invalid');
  } finally { global.fetch = originalFetch; Date.now = originalNow; }
});

test('protobuf-backed alerts retain retrieval time and filter periods at evaluation time', { timeout: 15_000 }, async () => {
  const originalFetch = global.fetch; const originalNow = Date.now;
  const base = serviceTime(day, 9 * 3600); let now = base; let calls = 0;
  const header = { gtfsRealtimeVersion: '2.0', timestamp: (base - 600_000) / 1000 };
  let nextResponse = () => Promise.resolve(new Response(''));
  Date.now = () => now;
  global.fetch = async () => { calls++; return nextResponse(); };
  try {
    const alert = (title: string, url?: string) => ({
      headerText: { translation: [{ text: title, language: 'it' }] }, informedEntity: [{ stopId: CASTELLO }],
      url: url ? { translation: [{ text: url, language: 'it' }] } : undefined,
    });
    nextResponse = () => Promise.resolve(response({ header, entity: [
      { id: 'agency', alert: { ...alert('Linea 13 nel testo'), informedEntity: [{ agencyId: 'U' }] } },
      { id: 'two-lines', alert: { ...alert('Deviazione'), informedEntity: [{ routeId: '13BU' }, { routeId: 'ST2U' }, { routeId: '13BU' }] } },
      { id: 'stop-and-line', alert: { ...alert('Fermata'), informedEntity: [{ stopId: CASTELLO }, { routeId: '13U' }, { routeId: '13BU', stopId: '6' }] } },
      { id: 'elsewhere', alert: { ...alert('Altrove'), informedEntity: [{ routeId: '13U', stopId: '6' }] } },
      { id: 'unknown-route', alert: { ...alert('Locale'), informedEntity: [{ stopId: CASTELLO, routeId: '13?' }] } },
      { id: 'expired-later', alert: { ...alert('Finisce', 'tel:+390111234567'), activePeriod: [{ end: (base + 10_000) / 1000 }] } },
      { id: 'starts-later', alert: { ...alert('Inizia', 'https://www.gtt.to.it/cms/?id=42&utm_source=feed'), activePeriod: [{ start: (base + 15_000) / 1000 }] } },
      { id: 'other-stop', alert: { ...alert('Altrove'), informedEntity: [{ stopId: '6' }] } },
      ...Array.from({ length: 31 }, (_, index) => ({
        id: 'extra' + index, alert: { ...alert('Altro avviso'), informedEntity: [{ agencyId: 'U' }], activePeriod: [{ start: (base + 60_000) / 1000 }] },
      })),
      { id: 'last-route', alert: { ...alert('Avviso sulla linea'), informedEntity: [{ routeId: '15U' }], activePeriod: [{ start: (base + 60_000) / 1000 }] } },
    ] }));
    const initial = await getTransitAlerts(CASTELLO);
    const first = new Map(initial.alerts.map(entry => [entry.id, entry]));
    assert.equal(first.size, 5);
    assert.equal(first.get('expired-later')!.title, 'Finisce');
    assert.equal(first.get('expired-later')!.url, undefined, 'an alert remains visible but its details cannot open a dial action');
    assert.deepEqual(first.get('agency')!.target, { scope: 'general', lines: [] }, 'a title alone cannot connect an alert to a line');
    assert.deepEqual(first.get('two-lines')!.target, { scope: 'route', lines: ['13+', 'STAR 2'] }, 'public names come from GTFS, not suffix stripping');
    assert.deepEqual(first.get('stop-and-line')!.target, { scope: 'stop', lines: ['13'] });
    assert.deepEqual(first.get('unknown-route')!.target, { scope: 'stop', lines: [] });
    assert.ok(!first.has('elsewhere') && !first.has('other-stop'));
    assert.equal(initial.fetchedAt, base); assert.equal(initial.sourceUpdatedAt, base - 600_000);
    assert.ok(initial.warnings.some(warning => warning.includes('non è aggiornato')));
    now = base + 20_000;
    const cached = await getTransitAlerts(CASTELLO);
    assert.equal(calls, 1); assert.equal(cached.fetchedAt, initial.fetchedAt);
    assert.equal(cached.alerts.length, 5);
    assert.ok(!cached.alerts.some(entry => entry.id === 'expired-later'), 'cached alert periods are evaluated now');
    assert.equal(cached.alerts.find(entry => entry.id === 'starts-later')!.url, 'https://www.gtt.to.it/cms/?id=42');
    now = base + 60_000;
    const crowded = await getTransitAlerts(CASTELLO);
    assert.equal(crowded.alerts.length, 37, 'the display limit must not discard matching bulletins before grouping');
    assert.deepEqual(crowded.alerts.at(-1)?.target?.lines, ['15']);
    for (const invalidStop of ['not-installed', '']) {
      await assert.rejects(getTransitAlerts(invalidStop), (error: unknown) => error instanceof ServiceError && error.kind === 'invalid');
    }
    assert.equal(calls, 1, 'invalid stops cannot trigger any transport');
  } finally { global.fetch = originalFetch; Date.now = originalNow; }
});

test('aborted and invalid protobuf retrievals never become cached success', { timeout: 15_000 }, async () => {
  const originalFetch = global.fetch; const originalNow = Date.now;
  let now = serviceTime(day, 10 * 3600); let calls = 0;
  let release!: () => void; let begin!: () => void;
  const started = new Promise<void>(resolve => { begin = resolve; });
  const transport = new AbortController();
  let nextResponse = () => new Promise<Response>(resolve => { release = () => resolve(response({ header: { gtfsRealtimeVersion: '2.0' } })); });
  Date.now = () => now;
  global.fetch = async () => { calls++; begin(); return nextResponse(); };
  try {
    const first = getStopBoard(CASTELLO, { signal: transport.signal });
    const cancelled = assert.rejects(first, { name: 'AbortError' });
    await started; transport.abort(); await cancelled;
    release(); await setImmediate();
    now += 1_000;
    nextResponse = () => Promise.resolve(new Response(new Uint8Array([255])));
    await assert.rejects(getStopBoard(CASTELLO), (error: unknown) => error instanceof RealtimeUnavailableError && error.kind === 'invalid');
    nextResponse = () => Promise.resolve(response({ header: { gtfsRealtimeVersion: '2.0', incrementality: 'DIFFERENTIAL' } }));
    await assert.rejects(getStopBoard(CASTELLO), (error: unknown) => error instanceof RealtimeUnavailableError && error.kind === 'invalid');
    const callsBefore = calls;
    nextResponse = () => Promise.resolve(response({ header: { gtfsRealtimeVersion: '2.0', timestamp: now / 1000 } }));
    const empty = await getStopBoard(CASTELLO);
    assert.equal(calls, callsBefore + 1, 'failures were not cached');
    assert.equal(empty.realtime.state, 'ok', 'an empty FULL_DATASET is valid, not a mismatch');
    assert.ok(empty.rows.length > 0 && empty.rows.every(row => row.realtimeState === 'scheduled'));
  } finally { transport.abort(); release?.(); global.fetch = originalFetch; Date.now = originalNow; }
});

test('a stale platform cannot load a different boarding point or start any GTT transport, even with per-stop updates enabled', async () => {
  const originalFetch = global.fetch;
  const requests: string[] = [];
  global.fetch = async input => { requests.push(String(input)); throw new Error('unexpected board request'); };
  try {
    await timetableService.setStopLive(true);
    const stop = catalogStop(CASTELLO)!;
    const rejected = (error: unknown) => error instanceof ServiceError && error.kind === 'invalid';
    for (const stale of [
      { ...stop, code: '471' },
      { ...stop, coordinate: { ...stop.coordinate, longitude: stop.coordinate.longitude + 0.00001 } },
    ]) {
      await assert.rejects(getScheduledBoard(stale), rejected);
      await assert.rejects(getStopBoard(stale, { includeStopLive: true }), rejected);
      await assert.rejects(getTransitAlerts(stale), rejected);
    }
    assert.deepEqual(requests, []);
  } finally { await timetableService.setStopLive(false); global.fetch = originalFetch; }
});

test('opt-in per-stop source: off by default; when on, one cookie-less request per 30 s for the open stop', { timeout: 30_000 }, async () => {
  const openBoard = () => getStopBoard(CASTELLO, { includeStopLive: true });
  const originalFetch = global.fetch; const originalNow = Date.now;
  let now = serviceTime(day, 21 * 3600 + 27 * 60) + 3_600_000 * 3; const calls: { url: string; credentials?: string }[] = [];
  Date.now = () => now;
  global.fetch = async (input, init) => {
    const url = String(input); calls.push({ url, credentials: init?.credentials });
    if (url.includes('trip_update')) return response({ header: { gtfsRealtimeVersion: '2.0', timestamp: now / 1000 }, entity: [] });
    const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(now + 8 * 60_000));
    return new Response(JSON.stringify([{ Linea: '15', LineaAlias: '15', PassaggiRT: [hhmm], Direzione: 'BORGATA LESNA', Bacino: 'U', PassaggiPR: [] }]), { headers: { 'Content-Type': 'text/html' } });
  };
  try {
    await openBoard();
    assert.ok(calls.every(call => !call.url.includes('gtt.to.it/cms')), 'off by default: the viewed stop is never sent');
    await timetableService.setStopLive(true);
    await getStopBoard(CASTELLO);
    assert.ok(calls.every(call => !call.url.includes('gtt.to.it/cms')), 'even with consent, journey following does not disclose the next stop');
    now += 31_000;
    const board = await openBoard();
    const stopCalls = calls.filter(call => call.url.includes('gtt.to.it/cms'));
    assert.equal(stopCalls.length, 1);
    assert.equal(stopCalls[0]!.url, 'https://www.gtt.to.it/cms/index.php?option=com_gtt&task=palina.getTransitiOld&palina=472&bacino=U&realtime=true&get_param=value');
    assert.equal(stopCalls[0]!.credentials, 'omit', 'cookies are neither sent nor stored');
    assert.ok(calls.every(call => call.credentials === 'omit'), 'every GTT request omits cookies');
    const row = board.rows.find(candidate => candidate.gtt.source === 'stop');
    assert.equal(row?.realtimeState, 'declared-realtime-no-source-time');
    assert.ok((await getStopBoard(CASTELLO)).rows.every(candidate => candidate.gtt.source !== 'stop'), 'a cached per-stop estimate cannot identify a planned service');
    now += 26_000;
    await openBoard();
    assert.equal(calls.filter(call => call.url.includes('gtt.to.it/cms')).length, 1, 'at most one per-stop request per 30 s');
    now += 5_000;
    await openBoard();
    assert.equal(calls.filter(call => call.url.includes('gtt.to.it/cms')).length, 2);
    // The citywide feed host is down: per-stop rows still arrive with the scheduled board.
    now += 31_000;
    global.fetch = async (input, init) => {
      calls.push({ url: String(input), credentials: init?.credentials });
      if (String(input).includes('trip_update')) return new Response('', { status: 503 });
      const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(now + 9 * 60_000));
      return new Response(JSON.stringify([{ Linea: '15', PassaggiRT: [hhmm], Direzione: 'X', Bacino: 'U' }]));
    };
    await assert.rejects(openBoard(), (error: unknown) => error instanceof RealtimeUnavailableError && error.board.rows.some(candidate => candidate.gtt.source === 'stop'));
    now += 31_000;
    let started!: (signal: AbortSignal) => void;
    const sent = new Promise<AbortSignal>(resolve => { started = resolve; });
    global.fetch = async (input, init) => {
      if (String(input).includes('trip_update')) return response({ header: { gtfsRealtimeVersion: '2.0', timestamp: now / 1000 } });
      started(init!.signal!);
      return new Promise(() => {});
    };
    const pending = openBoard();
    const signal = await sent;
    await timetableService.setStopLive(false);
    assert.ok(signal.aborted, 'turning the option off cancels the pending per-stop request');
    const ordinary = await pending;
    assert.equal(ordinary.realtime.state, 'ok', 'the citywide board remains usable');
    assert.ok(ordinary.rows.every(candidate => candidate.gtt.source !== 'stop'));
  } finally { await timetableService.setStopLive(false); global.fetch = originalFetch; Date.now = originalNow; }
});
