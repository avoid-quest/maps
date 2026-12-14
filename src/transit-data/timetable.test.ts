import test from 'node:test';
import assert from 'node:assert/strict';
import { activeServiceIds, addDays, romeDate, serviceDayOrigin, serviceTime, weekday } from './calendar';
import { composeBoard } from './board';
import { agedRow } from './board-model';
import * as boardModel from './board-model';
import { realtimeStateLabel } from '../domain/transit-board';
import { joinFeed } from './identity-join';
import { indexFeed, predictEvent, updateForEvent, type RTFeed, type TripUpdate } from './realtime';
import { INITIAL_REFRESH_STATE } from './refresh-policy';
import { scheduledEvents, type ScheduledEvent } from './scheduled-board';
import { fixturePackage, fixtureReader, rome } from './test-support/fixture';

const reader = fixtureReader();
const iso = (ms: number) => new Date(ms).toISOString();

test('service days use noon minus 12h in Europe/Rome across both DST changes', () => {
  assert.equal(iso(serviceTime('20261021', 8 * 3600)), '2026-10-21T06:00:00.000Z', 'CEST');
  assert.equal(iso(serviceTime('20261026', 8 * 3600)), '2026-10-26T07:00:00.000Z', 'CET');
  // On the 25-hour autumn day GTFS time 0 is local 01:00 CEST; 08:00 stays 08:00 CET.
  assert.equal(iso(serviceDayOrigin('20261025')), '2026-10-24T23:00:00.000Z');
  assert.equal(iso(serviceTime('20261025', 8 * 3600)), '2026-10-25T07:00:00.000Z');
  assert.equal(iso(serviceTime('20260329', 8 * 3600)), '2026-03-29T06:00:00.000Z', 'spring 23-hour day');
  assert.equal(romeDate(Date.parse('2026-10-20T22:30:00Z')), '20261021', 'after Rome midnight');
  assert.equal(addDays('20261231', 1), '20270101');
  assert.equal(weekday('20261102'), 0, 'Monday');
});

test('calendar exceptions override weekly patterns', () => {
  const pkg = fixturePackage();
  const rows = pkg.services.map(([serviceId, mask, start, end]) => ({ serviceId, mask, start, end }));
  const exceptions = pkg.services.flatMap(([serviceId, , , , added, removed]) => [
    ...added.map(date => ({ serviceId, date, added: true })), ...removed.map(date => ({ serviceId, date, added: false }))]);
  assert.deepEqual([...activeServiceIds(rows, exceptions, '20261021')].sort(), ['ALL', 'WK']);
  assert.deepEqual([...activeServiceIds(rows, exceptions, '20261102')].sort(), ['ALL', 'HOL'], 'holiday Monday');
  assert.deepEqual([...activeServiceIds(rows, exceptions, '20261025')].sort(), ['ALL'], 'Sunday');
  assert.deepEqual([...activeServiceIds(rows, exceptions, '20261201')], [], 'after the calendar');
});

const ids = (events: ScheduledEvent[]) => events.map(event => `${event.trip.tripId}@${event.serviceDate}#${event.position}`).sort();

test('scheduled events keep real stop_sequence, repeated visits and service exceptions', async () => {
  const at = rome('20261021', '07:55');
  const { events, coverage } = await scheduledEvents(reader, 'A', at, { lookbackMs: 0, horizonMs: 90 * 60_000 });
  assert.equal(coverage, 'covered');
  assert.deepEqual(ids(events), ['L1@20261021#0', 'L1@20261021#2', 'T1@20261021#0', 'T2@20261021#0']);
  const loop = events.filter(event => event.trip.tripId === 'L1').map(event => event.scheduledAt! - rome('20261021', '09:00'));
  assert.deepEqual(loop.sort((a, b) => a - b), [0, 120_000], 'the second visit to A has its own offset');
  const atB = await scheduledEvents(reader, 'C', at, { lookbackMs: 0, horizonMs: 90 * 60_000 });
  assert.equal(atB.events.find(event => event.trip.tripId === 'T1')?.pattern.sequences[atB.events.find(event => event.trip.tripId === 'T1')!.position], 7, 'real stop_sequence 7');
  const holiday = await scheduledEvents(reader, 'A', rome('20261102', '07:55'), { lookbackMs: 0, horizonMs: 40 * 60_000 });
  assert.deepEqual(ids(holiday.events), ['HOL1@20261102#0', 'T1@20261102#0'], 'WK removed, HOL added');
});

test('terminating and no-pickup visits are not departures', async () => {
  const atD = await scheduledEvents(reader, 'D', rome('20261021', '07:55'), { lookbackMs: 0, horizonMs: 60 * 60_000 });
  assert.deepEqual(atD.events, [], 'D is the terminus');
  const atB = await scheduledEvents(reader, 'B', rome('20261021', '09:55'), { lookbackMs: 0, horizonMs: 30 * 60_000 });
  assert.ok(!atB.events.some(event => event.trip.tripId === 'DROP1'), 'drop-off only');
});

test('times after 24:00 belong to the previous service day', async () => {
  // TLATE starts 25:30 on 20261021 = 01:30 on 22 October.
  const { events } = await scheduledEvents(reader, 'A', rome('20261022', '01:00'), { lookbackMs: 0, horizonMs: 60 * 60_000 });
  const late = events.find(event => event.trip.tripId === 'TLATE');
  assert.equal(late?.serviceDate, '20261021');
  assert.equal(late?.scheduledAt, rome('20261022', '01:30'));
  // Before midnight the same trip appears from today's service day, not tomorrow's.
  const evening = await scheduledEvents(reader, 'A', rome('20261021', '23:50'), { lookbackMs: 0, horizonMs: 2 * 3_600_000 });
  assert.deepEqual(evening.events.filter(event => event.trip.tripId === 'TLATE').map(event => event.serviceDate), ['20261021']);
});

test('DST fall-back day keeps scheduled civil times', async () => {
  const { events } = await scheduledEvents(reader, 'A', rome('20261025', '07:55'), { lookbackMs: 0, horizonMs: 10 * 60_000 });
  assert.equal(events.find(event => event.trip.tripId === 'T1')?.scheduledAt, rome('20261025', '08:00'));
});

test('frequencies: exact times expand, inexact headways never fabricate times', async () => {
  const exact = await scheduledEvents(reader, 'A', rome('20261021', '13:59'), { lookbackMs: 0, horizonMs: 40 * 60_000 });
  assert.deepEqual(exact.events.filter(event => event.trip.tripId === 'FQX').map(event => event.scheduledAt), [rome('20261021', '14:00'), rome('20261021', '14:10'), rome('20261021', '14:20')]);
  const inexact = await scheduledEvents(reader, 'B', rome('20261021', '12:20'), { lookbackMs: 0, horizonMs: 30 * 60_000 });
  const level = inexact.events.find(event => event.trip.tripId === 'FQ');
  assert.equal(level?.scheduledAt, undefined);
  assert.deepEqual(level?.frequency, { headwaySeconds: 600, from: rome('20261021', '12:02'), until: rome('20261021', '13:02'), startSeconds: 12 * 3600, endSeconds: 13 * 3600 });
});

test('the final service day keeps its overnight trips; coverage ends after its last event', async () => {
  // TLATE runs at 25:30 on the last service date 20261130, i.e. 01:30 on 1 December.
  const late = await scheduledEvents(reader, 'A', rome('20261201', '01:00'), { lookbackMs: 0, horizonMs: 60 * 60_000 });
  assert.equal(late.coverage, 'covered');
  assert.deepEqual(late.events.map(event => `${event.trip.tripId}@${event.serviceDate}`), ['TLATE@20261130']);
  assert.equal(late.events[0]?.scheduledAt, rome('20261201', '01:30'));
  assert.equal((await scheduledEvents(reader, 'A', rome('20261201', '02:00'))).coverage, 'outside', 'after the last overnight event');
  assert.equal((await scheduledEvents(reader, 'A', rome('20261019', '23:00'))).coverage, 'outside', 'before the first service day');
});

test('outside calendar coverage nothing is extrapolated', async () => {
  const result = await scheduledEvents(reader, 'A', rome('20261201', '08:00'));
  assert.deepEqual(result, { events: [], coverage: 'outside', serviceDates: [] });
  const board = await composeBoard(reader, 'A', rome('20261201', '08:00'), { refresh: INITIAL_REFRESH_STATE });
  assert.equal(board.rows.length, 0);
  assert.ok(board.notices.some(notice => notice.code === 'schedule-outside-coverage' && notice.action === 'update-schedules'));
});

// --- GTFS-RT join -------------------------------------------------------------------------
const NOW = rome('20261021', '08:02');
const sec = (ms: number) => ms / 1000;
async function eventAt(stopId: string, tripId: string, now = NOW): Promise<ScheduledEvent> {
  const { events } = await scheduledEvents(reader, stopId, now, { lookbackMs: 3 * 3_600_000, horizonMs: 3 * 3_600_000 });
  return events.find(event => event.trip.tripId === tripId)!;
}
const update = (stopTimeUpdate: TripUpdate['stopTimeUpdate'], extra: Partial<TripUpdate> = {}): TripUpdate => ({
  timestamp: sec(NOW - 30_000), trip: { tripId: 'T1', startDate: '20261021', startTime: '08:00:00', scheduleRelationship: 'SCHEDULED' }, stopTimeUpdate, ...extra,
});

test('delay-only, absolute, zero and negative predictions', async () => {
  const atC = await eventAt('C', 'T1'); // scheduled 08:05:00 (offset 300 s), sequence 7
  const feedAt = NOW - 10_000;
  const delayOnly = predictEvent(atC, update([{ stopSequence: 7, arrival: { delay: 95 } }]), feedAt, NOW);
  assert.deepEqual(delayOnly, { state: 'fresh', predictedAt: rome('20261021', '08:05') + 95_000, predictedEvent: 'arrival', delaySeconds: 95, updatedAt: NOW - 30_000 });
  const absolute = predictEvent(atC, update([{ stopSequence: 7, departure: { time: sec(rome('20261021', '08:07')) }, arrival: { delay: 1 } }]), feedAt, NOW);
  assert.equal(absolute.predictedEvent, 'departure', 'departure wins, explicit time wins');
  assert.equal(absolute.predictedAt, rome('20261021', '08:07')); assert.equal(absolute.delaySeconds, 120);
  assert.equal(predictEvent(atC, update([{ stopSequence: 7, arrival: { delay: 0 } }]), feedAt, NOW).delaySeconds, 0);
  assert.equal(predictEvent(atC, update([{ stopSequence: 7, arrival: { delay: -45 } }]), feedAt, NOW).predictedAt, rome('20261021', '08:05') - 45_000);
  assert.equal(predictEvent(atC, update([{ stopSequence: 7, arrival: {} }]), feedAt, NOW).state, 'unverifiable', 'missing delay is not zero');
  assert.equal(predictEvent(atC, update([{ stopSequence: 7, arrival: { time: 0, delay: 30 } }]), feedAt, NOW).delaySeconds, 30, 'invalid time falls back to delay');
});

test('delay propagates downstream across SKIPPED, never across NO_DATA or upstream', async () => {
  const atC = await eventAt('C', 'T1'); const feedAt = NOW;
  const propagated = predictEvent(atC, update([{ stopSequence: 3, arrival: { time: sec(rome('20261021', '08:02') + 60_000) } }]), feedAt, NOW);
  assert.equal(propagated.propagated, true); assert.equal(propagated.delaySeconds, 60, 'time-only delay computed against schedule');
  assert.equal(propagated.predictedAt, rome('20261021', '08:06'));
  const overSkip = predictEvent(atC, update([{ stopSequence: 1, arrival: { delay: 30 } }, { stopSequence: 3, scheduleRelationship: 'SKIPPED' }]), feedAt, NOW);
  assert.equal(overSkip.delaySeconds, 30);
  assert.equal(predictEvent(atC, update([{ stopSequence: 1, arrival: { delay: 30 } }, { stopSequence: 3, scheduleRelationship: 'NO_DATA' }]), feedAt, NOW).state, 'no-data');
  assert.equal(predictEvent(atC, update([{ stopSequence: 9, arrival: { delay: 30 } }]), feedAt, NOW).state, 'before-first-update', 'no upstream propagation');
  assert.equal(predictEvent(atC, update([{ stopSequence: 7, scheduleRelationship: 'NO_DATA' }]), feedAt, NOW).state, 'no-data');
});

test('cancelled trips and skipped stops are separate states', async () => {
  const atC = await eventAt('C', 'T1');
  assert.equal(predictEvent(atC, update([], { trip: { tripId: 'T1', startDate: '20261021', scheduleRelationship: 'CANCELED' } }), NOW, NOW).state, 'cancelled');
  assert.equal(predictEvent(atC, update([{ stopSequence: 7, scheduleRelationship: 'SKIPPED' }]), NOW, NOW).state, 'skipped');
});

test('freshness needs plausible feed and entity timestamps; stale keeps its age', async () => {
  const atC = await eventAt('C', 'T1'); const stu = [{ stopSequence: 7, arrival: { delay: 60 } }];
  assert.equal(predictEvent(atC, update(stu, { timestamp: undefined }), NOW, NOW).state, 'unverifiable');
  assert.equal(predictEvent(atC, update(stu), undefined, NOW).state, 'unverifiable');
  assert.equal(predictEvent(atC, update(stu, { timestamp: sec(NOW + 5 * 60_000) }), NOW, NOW).state, 'unverifiable', 'future entity');
  const stale = predictEvent(atC, update(stu, { timestamp: sec(NOW - 5 * 60_000) }), NOW, NOW);
  assert.equal(stale.state, 'stale'); assert.equal(stale.updatedAt, NOW - 5 * 60_000);
  assert.equal(predictEvent(atC, update(stu), NOW - 3 * 60_000, NOW).state, 'stale', 'old feed header');
  assert.equal(predictEvent(atC, update(stu, { timestamp: sec(NOW - 31 * 60_000) }), NOW, NOW).state, 'expired');
});

test('cancellations and skips age like predictions and keep their report with its age', async () => {
  const atC = await eventAt('C', 'T1');
  const cancelled = (age: number) => update([], { timestamp: sec(NOW - age), trip: { tripId: 'T1', startDate: '20261021', scheduleRelationship: 'CANCELED' } });
  assert.deepEqual(predictEvent(atC, cancelled(30_000), NOW, NOW), { state: 'cancelled', report: 'cancelled', updatedAt: NOW - 30_000 });
  assert.deepEqual(predictEvent(atC, cancelled(5 * 60_000), NOW, NOW), { state: 'stale', report: 'cancelled', updatedAt: NOW - 5 * 60_000 });
  assert.deepEqual(predictEvent(atC, cancelled(40 * 60_000), NOW, NOW), { state: 'expired', report: 'cancelled', updatedAt: NOW - 40 * 60_000 });
  const skipped = update([{ stopSequence: 7, scheduleRelationship: 'SKIPPED' }], { timestamp: sec(NOW - 3 * 60_000) });
  assert.deepEqual(predictEvent(atC, skipped, NOW, NOW), { state: 'stale', report: 'skipped', updatedAt: NOW - 3 * 60_000 });
  // A fresh cancellation on the board ages at render time without a new download.
  const board = await composeBoard(reader, 'C', NOW, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot: indexFeed(feed([cancelled(30_000)]), NOW) } });
  const row = board.rows.find(candidate => candidate.gtt.tripId === 'T1')!;
  assert.equal(row.realtimeState, 'cancelled'); assert.equal(row.tripCancelled, true);
  assert.deepEqual(row.gtt.report, { kind: 'cancelled', reportedAt: NOW - 30_000 });
  const stale = agedRow(row, NOW + 3 * 60_000);
  assert.equal(stale.realtimeState, 'unknown'); assert.equal(stale.tripCancelled, false); assert.equal(stale.gtt.realtime, 'stale');
  const expired = agedRow(row, NOW + 31 * 60_000);
  assert.equal(expired.gtt.realtime, 'expired'); assert.equal(expired.sourceUpdatedAt, NOW - 30_000, 'the report keeps its age');
  assert.deepEqual(expired.gtt.report, row.gtt.report);
});

test('StopTimeEvent uncertainty is kept on predictions and rows', async () => {
  const atC = await eventAt('C', 'T1');
  const uncertain = predictEvent(atC, update([{ stopSequence: 7, arrival: { delay: 60, uncertainty: 600 } }]), NOW, NOW);
  assert.equal(uncertain.uncertaintySeconds, 600);
  assert.equal(predictEvent(atC, update([{ stopSequence: 3, arrival: { delay: 60, uncertainty: 90 } }]), NOW, NOW).uncertaintySeconds, 90, 'propagated from the source event');
  assert.equal(predictEvent(atC, update([{ stopSequence: 7, arrival: { delay: 60 } }]), NOW, NOW).uncertaintySeconds, undefined);
  const board = await composeBoard(reader, 'C', NOW, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot: indexFeed(feed([update([{ stopSequence: 7, arrival: { delay: 60, uncertainty: 600 } }])]), NOW) } });
  assert.equal(board.rows.find(row => row.gtt.tripId === 'T1')?.gtt.uncertaintySeconds, 600);
});

test('a vehicle delayed beyond 30 minutes stays on the board until its predicted time', async () => {
  const later = rome('20261021', '08:35');
  const delayed = { ...update([{ stopSequence: 1, arrival: { delay: 40 * 60 } }]), timestamp: sec(later - 20_000) };
  const board = await composeBoard(reader, 'A', later, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot: indexFeed(feed([delayed], sec(later)), later) } });
  const row = board.rows.find(candidate => candidate.gtt.tripId === 'T1');
  assert.equal(row?.predictedAt, rome('20261021', '08:40'), '08:00 service, +40 min');
  assert.equal(predictEvent(await eventAt('A', 'T1', later), { ...delayed, stopTimeUpdate: [{ stopSequence: 1, arrival: { delay: 4 * 3600 } }] }, later, later).state, 'unverifiable', 'beyond the accepted shift');
});

test('inexact frequency instances join only by descriptor and absolute times', async () => {
  const at = rome('20261021', '12:21');
  const instance = (startTime: string, stu: TripUpdate['stopTimeUpdate']): TripUpdate => ({ timestamp: sec(at - 10_000), trip: { tripId: 'FQ', startDate: '20261021', startTime }, stopTimeUpdate: stu });
  const snapshot = indexFeed(feed([
    instance('12:20:00', [{ stopSequence: 3, arrival: { time: sec(rome('20261021', '12:24')) } }]),
    instance('12:30:00', [{ stopSequence: 3, arrival: { delay: 60 } }]),
    instance('13:30:00', [{ stopSequence: 3, arrival: { time: sec(rome('20261021', '13:33')) } }]),
  ], sec(at)), at);
  const board = await composeBoard(reader, 'B', at, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot }, window: { lookbackMs: 0, horizonMs: 30 * 60_000 } });
  const rows = board.rows.filter(row => row.gtt.tripId === 'FQ');
  const headway = rows.find(row => row.gtt.frequency);
  assert.ok(headway && headway.scheduledAt === undefined && headway.realtimeState === 'scheduled', 'the headway row stays as fallback');
  const live = rows.filter(row => !row.gtt.frequency);
  assert.equal(live.length, 1, 'delay-only and out-of-period instances are not shown');
  assert.equal(live[0]?.predictedAt, rome('20261021', '12:24')); assert.equal(live[0]?.scheduledAt, undefined, 'no fabricated schedule');
  assert.equal(live[0]?.gtt.delaySeconds, undefined, 'no delay against a template');
});

test('explicit stop_id is validated and repeated visits need stop_sequence', async () => {
  const atC = await eventAt('C', 'T1');
  assert.equal(predictEvent(atC, update([{ stopSequence: 7, stopId: 'B', arrival: { delay: 60 } }]), NOW, NOW).state, 'unverifiable', 'mismatched stop_id ignored');
  assert.equal(predictEvent(atC, update([{ stopId: 'C', arrival: { delay: 60 } }]), NOW, NOW).delaySeconds, 60, 'unique stop_id resolves');
  const loop = await eventAt('A', 'L1', rome('20261021', '08:59'));
  const loopUpdate = { ...update([{ stopId: 'A', arrival: { delay: 60 } }]), trip: { tripId: 'L1', startDate: '20261021' } };
  assert.equal(predictEvent(loop, loopUpdate, NOW, NOW).state, 'unverifiable', 'stop A is visited twice');
});

test('joins require exact trip_id, service date and start time', async () => {
  const atC = await eventAt('C', 'T1');
  const feed = (trip: TripUpdate['trip']): RTFeed => ({ header: { gtfsRealtimeVersion: '2.0', timestamp: sec(NOW) }, entity: [{ id: '1', tripUpdate: { ...update([]), trip } }] });
  const joined = async (trip: TripUpdate['trip']) => updateForEvent(await joinFeed(indexFeed(feed(trip), NOW), reader), atC);
  assert.ok(await joined({ tripId: 'T1', startDate: '20261021', startTime: '08:00:00' }));
  assert.equal(await joined({ tripId: 'T1', startDate: '20261020' }), undefined, 'other service day');
  assert.equal(await joined({ tripId: 'T1', startTime: '09:00:00' }), undefined, 'other start time');
  assert.equal(await joined({ tripId: 'T2' }), undefined);
  assert.ok(await joined({ tripId: 'T1' }), 'no start date: single candidate accepted');
});

// --- Composed board -----------------------------------------------------------------------
const feed = (entities: TripUpdate[], timestamp = sec(NOW)): RTFeed => ({ header: { gtfsRealtimeVersion: '2.0', timestamp }, entity: entities.map((tripUpdate, index) => ({ id: String(index), tripUpdate })) });

test('board rows use the provider-neutral model with GTT provenance', async () => {
  const snapshot = indexFeed(feed([update([{ stopSequence: 1, arrival: { delay: 120 } }])]), NOW + 1_000);
  const board = await composeBoard(reader, 'A', NOW, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot }, window: { lookbackMs: 30 * 60_000, horizonMs: 60 * 60_000 } });
  const t1 = board.rows.find(row => row.gtt.tripId === 'T1')!;
  assert.equal(t1.provider, 'gtt'); assert.equal(t1.realtimeState, 'realtime-with-source-time');
  assert.equal(t1.event, 'arrival', 'arrival-only prediction presented as an arrival');
  assert.equal(t1.predictedAt, rome('20261021', '08:02')); assert.equal(t1.scheduledAt, rome('20261021', '08:00'));
  assert.equal(t1.sourceUpdatedAt, NOW - 30_000); assert.equal(t1.retrievedAt, NOW + 1_000);
  assert.equal(realtimeStateLabel(t1), 'In tempo reale');
  for (const row of board.rows) if (row.realtimeState === 'realtime-with-source-time') assert.ok(Number.isFinite(row.sourceUpdatedAt), 'realtime state always carries its source time');
  assert.equal(t1.upstream.attribution, 'Data source: GTT S.p.A. – Gruppo Torinese Trasporti');
  assert.equal(t1.tripRef, 'gtt:T1:20261021');
  const t2 = board.rows.find(row => row.gtt.tripId === 'T2')!;
  assert.equal(t2.realtimeState, 'scheduled'); assert.equal(t2.timeBasis, 'scheduled'); assert.equal(t2.sourceUpdatedAt, undefined);
  assert.equal(board.realtime.state, 'ok');
  assert.ok(board.rows.indexOf(t1) < board.rows.indexOf(t2), 'sorted by effective time');
  // Two minutes later the same row is no longer live; after 30 minutes the prediction disappears.
  assert.equal(agedRow(t1, NOW + 2 * 60_000).realtimeState, 'unknown');
  assert.equal(agedRow(t1, NOW + 2 * 60_000).providerTimeAt, t1.predictedAt);
  assert.equal(agedRow(t1, NOW + 31 * 60_000).providerTimeAt, undefined);
});

test('metro is scheduled-only; a delayed vehicle stays until its predicted time', async () => {
  const metro = await composeBoard(reader, 'M1', NOW, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot: indexFeed(feed([]), NOW) } });
  const row = metro.rows.find(row => row.gtt.tripId === 'MET1')!;
  assert.equal(row.mode, 'metro'); assert.equal(row.realtimeState, 'scheduled'); assert.equal(row.gtt.note, 'Solo orari programmati — tempo reale non disponibile');
  const later = rome('20261021', '08:10');
  const late = indexFeed(feed([{ ...update([{ stopSequence: 1, arrival: { delay: 900 } }]), timestamp: sec(later - 20_000) }], sec(later)), later);
  const board = await composeBoard(reader, 'A', later, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot: late } });
  assert.equal(board.rows.find(row => row.gtt.tripId === 'T1')?.predictedAt, rome('20261021', '08:15'), 'scheduled 08:00, predicted 08:15');
});

test('zero joins on a nonempty feed keep scheduled rows and ask for a schedule update', async () => {
  const snapshot = indexFeed(feed([{ ...update([]), trip: { tripId: 'OTHER-PACKAGE-TRIP' } }]), NOW);
  const board = await composeBoard(reader, 'A', NOW, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot } });
  assert.equal(board.realtime.state, 'unmatched'); assert.equal(board.realtime.unmatchedTrips, 1);
  assert.ok(board.rows.length > 0 && board.rows.every(row => row.realtimeState === 'unknown' || row.mode === 'metro'));
  assert.deepEqual(board.notices.filter(notice => notice.code === 'realtime-unmatched'), [{ code: 'realtime-unmatched', text: 'Tempo reale non associabile agli orari disponibili', action: 'update-schedules' }]);
  assert.ok(!board.notices.some(notice => /\d+ corse/.test(notice.text)), 'counts stay in diagnostics');
  const offline = await composeBoard(reader, 'A', NOW, { refresh: INITIAL_REFRESH_STATE, realtime: { error: 'Rete assente.' } });
  assert.equal(offline.realtime.state, 'unavailable'); assert.ok(offline.rows.length > 0);
});

test('route types: GTFS basic and extended ranges', () => {
  const { modeForRouteType } = boardModel;
  assert.deepEqual([0, 1, 2, 3, 4, 7, 11, 12, 109, 300, 401, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 200].map(modeForRouteType),
    ['tram', 'metro', 'rail', 'bus', 'ferry', 'funicular', 'bus', 'rail', 'rail', 'rail', 'metro', 'bus', 'bus', 'tram', 'ferry', 'other', 'ferry', 'aerial-lift', 'funicular', 'coach']);
});

test('night boards find the first actual service beyond three hours, retaining the Rome date and respecting calendar coverage', async () => {
  const now = rome('20261021', '02:00');
  const board = await composeBoard(reader, 'A', now, { refresh: INITIAL_REFRESH_STATE });
  assert.equal(board.rows[0]?.scheduledAt, rome('20261021', '08:00'));
  assert.equal(board.rows[0]?.realtimeState, 'scheduled');
  assert.equal(board.rows[0]?.gtt.serviceDate, '20261021');
  const bounded = await composeBoard(reader, 'A', now, { refresh: INITIAL_REFRESH_STATE, window: { lookbackMs: 0, horizonMs: 3 * 3_600_000 } });
  assert.deepEqual(bounded.rows, [], 'an explicit lookup window is never widened');
  const tomorrow = await composeBoard(reader, 'M1', rome('20261021', '22:30'), { refresh: INITIAL_REFRESH_STATE });
  assert.equal(tomorrow.rows[0]?.scheduledAt, rome('20261022', '08:05'));
  assert.equal(tomorrow.rows[0]?.gtt.realtime, 'not-provided');
  const last = await composeBoard(reader, 'M1', rome('20261130', '22:30'), { refresh: INITIAL_REFRESH_STATE });
  assert.deepEqual(last.rows, [], 'nothing invented past the calendar');
});

test('a sparse line keeps its following departure when the first becomes less than three hours away', async () => {
  const boundary = rome('20261021', '22:32');
  const options = { refresh: INITIAL_REFRESH_STATE, line: '4' };
  for (const now of [boundary - 1, boundary, boundary + 1]) {
    for (const realtime of [undefined, { error: 'Rete assente.' }]) {
      const { rows } = await composeBoard(reader, 'B', now, { ...options, realtime });
      assert.deepEqual(rows.slice(0, 2).map(row => [row.scheduledAt, row.gtt.serviceDate]), [
        [rome('20261022', '01:32'), '20261021'],
        [rome('20261022', '08:02'), '20261022'],
      ]);
    }
  }
  const bounded = await composeBoard(reader, 'B', boundary, { ...options, window: { lookbackMs: 0, horizonMs: 3 * 3_600_000 } });
  assert.deepEqual(bounded.rows.map(row => row.gtt.tripId), ['TLATE']);
  const allLines = await composeBoard(reader, 'B', boundary, { refresh: INITIAL_REFRESH_STATE });
  assert.deepEqual(allLines.rows.map(row => row.gtt.tripId), ['TLATE'], 'all lines keep the shorter window');
  const last = await composeBoard(reader, 'B', rome('20261130', '22:32'), options);
  assert.deepEqual(last.rows.map(row => row.gtt.tripId), ['TLATE'], 'no extrapolation beyond the installed calendar');
});

test('a cancellation stays visible without counting as an available departure of a filtered line', async () => {
  const cancelled = update([], { trip: { tripId: 'T1', startDate: '20261021', scheduleRelationship: 'CANCELED' } });
  const snapshot = indexFeed(feed([cancelled]), NOW);
  const board = await composeBoard(reader, 'C', NOW, { refresh: INITIAL_REFRESH_STATE, line: '4', realtime: { snapshot } });
  assert.deepEqual(board.rows.slice(0, 2).map(row => row.gtt.tripId), ['T1', 'T2']);
  assert.deepEqual(board.rows[0]?.gtt.report, { kind: 'cancelled', reportedAt: NOW - 30_000 });
  assert.equal(board.rows[0]?.realtimeState, 'cancelled');
  assert.ok(board.rows.some(row => row.scheduledAt && row.scheduledAt > NOW + 3 * 3_600_000));
  assert.equal(board.realtime.matchedTrips, 1);
});

test('filter departures by exact line before limiting rows, and hide a departure as soon as its time passes', async () => {
  const now = rome('20261021', '08:00') + 1;
  const board = await composeBoard(reader, 'A', now, { refresh: INITIAL_REFRESH_STATE, limit: 1 });
  assert.equal(board.rows[0]?.gtt.tripId, 'T2', 'T1 has already left the list');
  const line = await composeBoard(reader, 'A', now, { refresh: INITIAL_REFRESH_STATE, line: '10', limit: 1 });
  assert.equal(line.rows.length, 1);
  assert.equal(line.rows[0]?.gtt.tripId, 'L1');
  assert.equal(line.rows[0]?.line, '10');
  const absent = await composeBoard(reader, 'A', now, { refresh: INITIAL_REFRESH_STATE, line: '1' });
  assert.deepEqual(absent.rows, [], 'a short prefix must not show departures for other lines');
});

test('a vehicle at its estimated time stays on the board for one minute; a timetable-only time does not', async () => {
  // T1 is scheduled at C at 08:05; GTT predicts it one minute late.
  const compose = (at: number) => {
    const late = { ...update([{ stopSequence: 7, arrival: { delay: 60 } }]), timestamp: sec(at - 20_000) };
    return composeBoard(reader, 'C', at, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot: indexFeed(feed([late], sec(at)), at) } });
  };
  const due = (await compose(rome('20261021', '08:06') + 30_000)).rows.find(row => row.gtt.tripId === 'T1');
  assert.equal(due?.predictedAt, rome('20261021', '08:06'));
  assert.equal(due?.realtimeState, 'realtime-with-source-time');
  const gone = await compose(rome('20261021', '08:07') + 1_000);
  assert.equal(gone.rows.find(row => row.gtt.tripId === 'T1'), undefined);
  const scheduled = await composeBoard(reader, 'C', rome('20261021', '08:05') + 1_000, { refresh: INITIAL_REFRESH_STATE });
  assert.equal(scheduled.rows.find(row => row.gtt.tripId === 'T1'), undefined, 'no estimate: gone as its time passes');
});

test('an estimate older than five minutes cannot hide a timetable departure still ahead', async () => {
  // T1 is scheduled at C at 08:05. A six-minute-old update said five minutes early (08:00).
  const early = update([{ stopSequence: 7, arrival: { delay: -300 } }], { timestamp: sec(NOW - 6 * 60_000) });
  const board = await composeBoard(reader, 'C', NOW, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot: indexFeed(feed([early]), NOW) } });
  const row = board.rows.find(candidate => candidate.gtt.tripId === 'T1');
  assert.equal(row?.gtt.realtime, 'stale');
  assert.equal(row?.providerTimeAt, rome('20261021', '08:00'));
  assert.equal(row?.scheduledAt, rome('20261021', '08:05'), 'kept: its timetable time is ahead');
  const recent = update([{ stopSequence: 7, arrival: { delay: -300 } }], { timestamp: sec(NOW - 3 * 60_000) });
  const dropped = await composeBoard(reader, 'C', NOW, { refresh: INITIAL_REFRESH_STATE, realtime: { snapshot: indexFeed(feed([recent]), NOW) } });
  assert.equal(dropped.rows.find(candidate => candidate.gtt.tripId === 'T1'), undefined, 'a recent estimate still governs');
});
