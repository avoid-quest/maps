import test from 'node:test';
import assert from 'node:assert/strict';
import { idleNavigation, type NavigationSnapshot } from '../../domain/navigation';
import type { RouteLeg, RoutePlan } from '../../domain/types';
import type { GttBoardRow } from '../../transit-data/board-model';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { URL } from 'node:url';
import { currentStepKey, followBoarding, followHeadline, liveBoarding, matchBoardingRow, sessionPlan, transitFollowModel, voiceControl } from './transit-follow';

const T = Date.parse('2026-11-02T11:00:00Z');
test('the manual follow panel exposes the walking caution and offers replanning for a missed or cancelled service', () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'transit-follow.mount.mjs')], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
const min = (value: number) => T + value * 60_000;
const walk = (id: string, from: number, to: number): RouteLeg => ({ id, mode: 'walk', from: 'A', to: 'B', transitLeg: false, interlineWithPreviousLeg: false, timingStatus: 'unknown', realTime: false,
  durationSeconds: (to - from) * 60, distanceMeters: 300, departureAt: min(from), arrivalAt: min(to), geometry: [], steps: [] });
const ride = (id: string, line: string, from: number, to: number, extra: Partial<RouteLeg> = {}): RouteLeg => ({ id, mode: 'bus', line, headsign: 'NICHELINO',
  from: 'STAZIONE LINGOTTO', to: 'GARRONE', fromStop: { id: 'mato:gtt:2603', name: 'STAZIONE LINGOTTO', code: '2603' }, toStop: { id: 'mato:gtt:488', name: 'GARRONE', code: '488' },
  tripId: `mato:gtt:${id}U`, serviceDate: '20261102', transitLeg: true, interlineWithPreviousLeg: false, timingStatus: 'scheduled', realTime: false,
  durationSeconds: (to - from) * 60, distanceMeters: 2000, departureAt: min(from), arrivalAt: min(to), geometry: [], steps: [], ...extra });
const journey: RoutePlan = {
  id: 'j', mode: 'transit', distanceMeters: 6000, durationSeconds: 38 * 60, departureAt: min(0), arrivalAt: min(38),
  walkingDurationSeconds: 600, walkingDistanceMeters: 900, waitingDurationSeconds: 0, transferCount: 1, geometry: [], source: 'MATO / 5T', warnings: [], fetchedAt: T,
  legs: [walk('w1', 0, 4), ride('284', '14', 6, 16), walk('w2', 16, 19), ride('911', '4', 22, 34, { fromStop: { id: 'mato:gtt:470', name: 'CARDUCCI', code: '470' } }), walk('w3', 34, 38)],
};
type Phase = NonNullable<NavigationSnapshot['transit']>['phase'];
function session(phase: Phase, legIndex: number, extra: Partial<NonNullable<NavigationSnapshot['transit']>> = {}, top: Partial<NavigationSnapshot> = {}): NavigationSnapshot {
  return {
    ...idleNavigation, revision: 3, sessionId: 's', status: 'navigating', mode: 'transit', notificationGranted: true, instruction: 'Istruzione nativa',
    transit: {
      phase, legIndex, legCount: 5, sourceLegIndices: [legIndex], timingStatus: 'scheduled', fetchedAt: T,
      canConfirmWalking: phase === 'walk' || phase === 'transfer', canConfirmBoarding: phase === 'board', canConfirmAlighting: phase === 'ride' || phase === 'alight',
      journeyArrivalAt: min(38), ...extra,
    },
    ...top,
  };
}

test('each native phase maps to a following stage with its anchored next action', () => {
  const cases: [NavigationSnapshot, string, string | undefined][] = [
    [session('walk', 0, { nextBoardingAt: min(6) }), 'access-walk', 'Sono alla fermata'],
    [session('board', 1, { nextBoardingAt: min(6) }), 'waiting', 'Sono a bordo'],
    [session('ride', 1, { nextBoardingAt: min(22) }), 'riding', 'Sono sceso'],
    [session('alight', 1), 'riding', 'Sono sceso'],
    [session('transfer', 2, { nextBoardingAt: min(22) }), 'transfer', 'Sono alla fermata'],
    [session('walk', 4), 'final-walk', 'Sono arrivato'],
    [session('complete', 4, {}, { status: 'arrived' }), 'arrived', undefined],
  ];
  for (const [snapshot, stage, label] of cases) {
    const model = transitFollowModel(snapshot, journey, min(1));
    assert.equal(model.stage, stage, `${snapshot.transit?.phase}`);
    assert.equal(model.action?.label, label, `${snapshot.transit?.phase}`);
  }
  // Without the plan, the native next boarding still separates access from the final walk.
  assert.equal(transitFollowModel(session('walk', 0, { nextBoardingAt: min(6) }), null, T).stage, 'access-walk');
  assert.equal(transitFollowModel(session('walk', 4), null, T).stage, 'final-walk');
});

test('a start in flight and an interrupted session have their own stages', () => {
  assert.equal(transitFollowModel({ ...idleNavigation }, journey, T).stage, 'starting');
  const interrupted = transitFollowModel({ ...idleNavigation, sessionId: 's', mode: 'transit', status: 'interrupted', canRetry: true }, journey, T);
  assert.equal(interrupted.stage, 'ended');
  assert.equal(interrupted.action, null);
});

test('compact manual headlines identify the next stop without inventing GPS guidance', () => {
  for (const [phase, index] of [['walk', 0], ['board', 1], ['ride', 1], ['transfer', 2]] as const) {
    const model = transitFollowModel(session(phase, index, {}, { manualTransit: true }), journey, T);
    const label = followHeadline(model);
    const stop = phase === 'ride' ? model.alighting?.stopName : model.boarding?.stopName;
    assert.ok(stop && label.includes(stop), label);
    if (phase === 'board') assert.ok(label.includes(model.boarding!.line!));
    if (phase === 'ride') assert.match(label, /^Discesa · /);
  }
});

test('the next boarding comes from the matching plan; while aboard it is the next connection', () => {
  const access = followBoarding(session('walk', 0, { nextBoardingAt: min(6) }), journey)!;
  assert.equal(access.leg?.id, '284');
  assert.equal(access.role, 'next');
  assert.equal(access.stopCode, '2603');
  assert.equal(followBoarding(session('board', 1), journey)!.leg?.id, '284');
  const aboard = followBoarding(session('ride', 1, { nextBoardingAt: min(22) }), journey)!;
  assert.equal(aboard.leg?.id, '911');
  assert.equal(aboard.role, 'connection');
  assert.equal(followBoarding(session('ride', 3), journey), null, 'no connection after the last ride');
  // A different plan (another retrieval) never describes this session.
  assert.equal(sessionPlan(session('board', 1), { ...journey, fetchedAt: T - 1 }), null);
  assert.equal(followBoarding(session('board', 1, { line: '14', from: 'STAZIONE LINGOTTO' }), { ...journey, fetchedAt: T - 1 })?.leg, null);
});

test('journey age, passed boarding and proximity stay advisory and explicit', () => {
  const fresh = transitFollowModel(session('board', 1, { nextBoardingAt: min(6) }), journey, min(1));
  assert.equal(fresh.age, 'Viaggio consultato alle 12:00 · 1 min fa');
  assert.equal(fresh.stale, false);
  assert.equal(fresh.warning, null);
  assert.equal(fresh.proximity, 'Posizione non disponibile: conferma ogni passaggio manualmente.');
  const missed = transitFollowModel(session('board', 1, { nextBoardingAt: min(6) }), journey, min(9));
  assert.equal(missed.stale, true);
  assert.match(missed.warning ?? '', /orario previsto di partenza è passato/);
  const ended = transitFollowModel(session('ride', 3), journey, min(45));
  assert.match(ended.warning ?? '', /già concluso/);
  const near = transitFollowModel(session('board', 1, { proximityAvailable: true }, { locationUsable: true, location: { latitude: 45, longitude: 7, accuracyMeters: 10, timestamp: T }, distanceToManeuverMeters: 123 }), journey, T);
  assert.equal(near.proximity, 'Circa 120 m in linea d’aria · solo indicativo');
  const ambiguous = transitFollowModel(session('ride', 1, { proximityAvailable: false }, { locationUsable: true, distanceToManeuverMeters: 50 }), journey, T);
  assert.match(ambiguous.proximity ?? '', /conferma manualmente/);
  assert.equal(ambiguous.alighting?.stopName, 'GARRONE');
});

function row(extra: Omit<Partial<GttBoardRow>, 'gtt'> & { gtt?: Partial<GttBoardRow['gtt']> } = {}): GttBoardRow {
  const { gtt, ...rest } = extra;
  return {
    id: 'row', provider: 'gtt', upstream: {}, event: 'departure', mode: 'bus', line: '14', headsign: 'NICHELINO', stop: { id: '1765', name: 'STAZIONE LINGOTTO' },
    scheduledAt: min(6), timeBasis: 'scheduled', realtimeState: 'scheduled', tripCancelled: false, retrievedAt: T,
    gtt: { routeId: '14U', tripId: 'other', serviceDate: '20261102', realtime: 'no-trip-update', ...gtt }, ...rest,
  };
}

test('the live row joins by GTT trip ID first, then by line and scheduled time only when unique', () => {
  const leg = journey.legs[1]!;
  assert.equal(matchBoardingRow([row({ id: 'trip', scheduledAt: min(30), gtt: { tripId: '284U' } })], leg)?.method, 'trip');
  assert.equal(matchBoardingRow([row({ gtt: { tripId: '284U', serviceDate: '20261103' } })], leg), null, 'a date conflict also rules out timetable matching');
  assert.equal(matchBoardingRow([row({ id: 'a' })], leg)?.row.id, 'a');
  assert.equal(matchBoardingRow([row({ id: 'a' }), row({ id: 'b', scheduledAt: min(6) + 20_000 })], leg), null, 'two candidates: no guess');
  assert.equal(matchBoardingRow([row({ line: '15' })], leg), null);
  assert.equal(matchBoardingRow([row({ scheduledAt: min(7) })], leg), null);
  // A MATO prediction joins on its timetable time, not on the predicted one.
  const predicted = { ...leg, timingStatus: 'prediction' as const, realTime: true, departureAt: min(8), scheduledDepartureAt: min(6), tripId: undefined };
  assert.equal(matchBoardingRow([row()], predicted)?.method, 'schedule');
  assert.equal(matchBoardingRow([row()], { ...leg, timingStatus: 'unknown', tripId: undefined }), null, 'an unknown timing state cannot be joined by time');
});

test('live boarding: green only for fresh sourced realtime; otherwise unconfirmed or unavailable in words', () => {
  const leg = journey.legs[1]!;
  const live = liveBoarding({ leg, boardAvailable: true, loading: false, now: T, rows: [row({
    predictedAt: min(8), realtimeState: 'realtime-with-source-time', timeBasis: 'predicted', sourceUpdatedAt: T - 20_000,
    gtt: { tripId: '284U', realtime: 'fresh', delaySeconds: 120 },
  })] });
  assert.equal(live.state, 'matched');
  assert.equal(live.live, true);
  assert.equal(live.tone, 'live');
  assert.equal(live.timeText, '8 min');
  assert.equal(live.provenance, 'Tempo reale · GTT');
  const aged = (now: number) => liveBoarding({ leg, boardAvailable: true, loading: false, now, rows: [row({
    predictedAt: min(8), realtimeState: 'realtime-with-source-time', timeBasis: 'predicted', sourceUpdatedAt: T - 20_000,
    gtt: { tripId: '284U', realtime: 'fresh' },
  })] });
  const stale = aged(T + 4 * 60_000);
  assert.equal(stale.live, false, 'an aged prediction is never shown as live');
  assert.equal(stale.tone, 'caution');
  assert.equal(stale.timeText, '12:08', 'a recent estimate still leads, with its age');
  assert.equal(stale.sourceUpdatedAt, T - 20_000);
  // Past five minutes the timetable time leads, as on the stop board.
  const old = aged(T + 6 * 60_000);
  assert.equal(old.state, 'matched');
  assert.equal(old.timeText, '12:06');
  assert.equal(old.tone, 'scheduled');
  assert.equal(old.status, 'Previsione di 6 min fa: 12:08');
  assert.equal(old.provenance, 'Programmato · GTT');
  assert.equal(old.sourceUpdatedAt, undefined, 'the age is in the status, not a second data time');
  const unconfirmed = liveBoarding({ leg, boardAvailable: true, loading: false, now: T, rows: [row({ line: '15' })] });
  assert.equal(unconfirmed.status, 'Corsa non confermata');
  assert.equal(unconfirmed.state, 'unconfirmed');
  assert.equal(liveBoarding({ leg, boardAvailable: false, loading: false, now: T, rows: null }).state, 'unavailable');
  assert.equal(liveBoarding({ leg, boardAvailable: true, loading: true, now: T, rows: null }).state, 'loading');
  const metro = liveBoarding({ leg: { ...leg, line: 'M1', mode: 'subway', tripId: undefined }, boardAvailable: true, loading: false, now: T,
    rows: [row({ line: 'M1', mode: 'metro', gtt: { realtime: 'not-provided' } })] });
  assert.equal(metro.status, 'Solo orari programmati — tempo reale non disponibile');
  assert.equal(metro.note, 'Corsa abbinata per linea e orario programmato');
});

test('the selected vehicle stays matched and live while it is due at its predicted time', () => {
  const leg = journey.legs[1]!;
  // Selected trip predicted at 12:07 (one minute late) from a 12:06:30 update; the next 14 leaves at 12:18.
  const selected = row({ id: 'selected', predictedAt: min(7), timeBasis: 'predicted', realtimeState: 'realtime-with-source-time',
    sourceUpdatedAt: min(6.5), gtt: { tripId: '284U', realtime: 'fresh', delaySeconds: 60 } });
  const next = row({ id: 'next', scheduledAt: min(18), gtt: { tripId: '285U' } });
  const at = (now: number) => liveBoarding({ leg, rows: [selected, next], boardAvailable: true, loading: false, now });
  assert.equal(at(min(7) - 1_000).timeText, '1 min');
  const due = at(min(7) + 1_000);
  assert.equal(due.state, 'matched');
  assert.equal(due.live, true);
  assert.equal(due.tone, 'live');
  assert.equal(due.status, 'Atteso ora · ritardo 1 min');
  assert.equal(due.timeText, '12:07', 'a clock time, not a countdown');
  assert.equal(due.sameLine, undefined, 'the next bus is not offered in its place');
  // Past the grace and before the next download, the trip is still on the board: its time passed.
  const late = at(min(8) + 1_000);
  assert.equal(late.state, 'unconfirmed');
  assert.equal(late.status, 'Orario superato');
  assert.doesNotMatch(late.provenance, /non risulta/);
  assert.deepEqual(late.sameLine?.map(item => item.id), ['next']);
  // A trip absent from the board is still reported as unconfirmed.
  assert.equal(liveBoarding({ leg, rows: [next], boardAvailable: true, loading: false, now: min(7) }).status, 'Corsa non confermata');
});

test('a future departure outside the GTT window is not shown as missing or replaced by earlier buses', () => {
  const leg = { ...journey.legs[1]!, departureAt: min(270), scheduledDepartureAt: min(265) };
  const check = (now: number) => liveBoarding({ leg, boardAvailable: true, loading: false, now,
    rows: [row({ id: 'early', scheduledAt: min(95) })] });
  const before = check(T);
  assert.equal(before.state, 'unavailable');
  assert.equal(before.tone, 'neutral');
  assert.equal(before.sameLine, undefined);
  assert.match(before.provenance, /più tardi/);
  assert.equal(check(min(85)).state, 'unconfirmed', 'the timetable departure has entered the three-hour window');
});

test('one timeline step is current, and an unconfirmed service lists the line’s passages separately', () => {
  assert.equal(currentStepKey(session('walk', 0), journey), 'walk:w1');
  assert.equal(currentStepKey(session('board', 1), journey), 'board:284');
  assert.equal(currentStepKey(session('alight', 1), journey), 'ride:284');
  assert.equal(currentStepKey(session('board', 1), null), undefined);
  const leg = journey.legs[1]!;
  const result = liveBoarding({ leg, boardAvailable: true, loading: false, now: T, rows: [row({ id: 'x', scheduledAt: min(9) }), row({ id: 'y', line: '15' })] });
  assert.equal(result.state, 'unconfirmed');
  assert.deepEqual(result.sameLine?.map(item => [item.id, item.time]), [['x', '12:09']]);
});

test('a prediction without a known timetable time is never joined by its predicted time', () => {
  // The selected service is scheduled at 12:00 and predicted at 12:10; MATO supplied no usable delay.
  const delayed = { ...journey.legs[1]!, timingStatus: 'prediction' as const, realTime: true, departureAt: min(10), scheduledDepartureAt: undefined, tripId: 'mato:gtt:not-on-board' };
  // Another service of the same line is scheduled at 12:10 at this stop.
  const other = row({ id: 'other', scheduledAt: min(10), gtt: { tripId: '999U' } });
  assert.equal(matchBoardingRow([other], delayed), null);
  const live = liveBoarding({ leg: delayed, rows: [other], boardAvailable: true, loading: false, now: T });
  assert.equal(live.state, 'unconfirmed');
  assert.equal(live.status, 'Corsa non confermata');
  // With its timetable time supplied, the same prediction joins the 12:00 service, not the 12:10 one.
  const own = row({ id: 'own', scheduledAt: min(0), gtt: { tripId: '998U' } });
  assert.equal(matchBoardingRow([other, own], { ...delayed, scheduledDepartureAt: min(0) })?.row.id, 'own');
  // A trip-ID join still works for a prediction without a delay.
  assert.equal(matchBoardingRow([row({ id: 'trip', scheduledAt: min(0), gtt: { tripId: 'not-on-board' } }), other], delayed)?.method, 'trip');
});

test('the follow screen has the road panel’s mute control, unavailable in words without an offline voice', () => {
  const live = { sessionId: 's', status: 'navigating' as const };
  assert.deepEqual(voiceControl({ ...live, voice: 'ready' }, false), { visible: true, enabled: true, muted: false, label: 'Disattiva voce', icon: 'volume-high-outline' });
  assert.deepEqual(voiceControl({ ...live, voice: 'muted' }, false), { visible: true, enabled: true, muted: true, label: 'Attiva voce', icon: 'volume-mute-outline' });
  assert.deepEqual(voiceControl({ ...live, voice: 'unavailable' }, false), { visible: true, enabled: false, muted: false, label: 'Voce non disponibile', icon: 'volume-high-outline' });
  assert.equal(voiceControl({ ...live, voice: 'initializing' }, false).label, 'Preparazione voce');
  assert.equal(voiceControl({ ...live, voice: 'initializing' }, false).enabled, false);
  assert.equal(voiceControl({ ...live, voice: 'ready' }, true).enabled, false, 'no toggle while a command runs');
  assert.equal(voiceControl({ ...live, status: 'arrived', voice: 'ready' }, false).visible, false);
  assert.equal(voiceControl({ sessionId: null, status: 'waiting-for-fix', voice: 'ready' }, false).visible, false, 'a Start in flight has no session to mute');
  // Wiring: the shell passes the controller's toggle and the panel renders the control from this model.
  const shell = readFileSync(new URL('../app/AppShell.tsx', import.meta.url), 'utf8');
  assert.match(shell, /<TransitFollowPanel[\s\S]*?onMute=\{\(\) => \{ void navigation\.toggleMuted\(\); \}\}[\s\S]*?\/>/);
  const panel = readFileSync(new URL('./TransitFollowPanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /const voice = voiceControl\(snapshot, !!busy\)/);
  assert.match(panel, /<IconButton floating icon=\{voice\.icon\} label=\{voice\.label\} active=\{voice\.muted\} disabled=\{!voice\.enabled\} onPress=\{onMute\} \/>/);
});

test('a same-minute vehicle on the opposite platform, a passed departure and a different service day are never confirmed', () => {
  const leg = { ...journey.legs[1]!, line: 'M1', headsign: 'Bengasi', mode: 'subway' };
  const boarding = (rows: GttBoardRow[], now = T) => liveBoarding({ leg, rows, boardAvailable: true, loading: false, now });
  const expected = row({ line: 'M1', mode: 'metro', headsign: 'BENGASI', gtt: { realtime: 'not-provided' } });
  assert.equal(boarding([expected]).state, 'matched');
  const opposite = { ...expected, headsign: 'Fermi' };
  const wrongDay = { ...expected, gtt: { ...expected.gtt, serviceDate: '20261103' } };
  for (const result of [boarding([opposite]), boarding([wrongDay]), boarding([expected], min(9))]) {
    assert.equal(result.state, 'unconfirmed');
    assert.equal(result.sameLine, undefined);
  }
  assert.equal(boarding([opposite, expected]).state, 'matched');
  assert.equal(boarding([{ ...expected, event: 'arrival' }]).state, 'unconfirmed');
});

test('manual transfer clearly identifies unavailable positioning and avoids invalid voice controls', () => {
  const manual = session('transfer', 2, {}, { manualTransit: true, notificationGranted: false });
  const model = transitFollowModel(manual, journey, T);
  assert.match(model.proximity ?? '', /manuale.*senza GPS/);
  assert.equal(model.action?.confirm, 'walk-complete');
  assert.equal(model.boarding?.stopCode, '470');
  assert.equal(voiceControl(manual, false).visible, false);
});

test('a change shows the planned interval before alighting, then only the current walk and available boarding facts', () => {
  const plan = { ...journey, legs: [...journey.legs] };
  plan.legs[2] = { ...journey.legs[2]!, distanceMeters: 86, geometry: [{ latitude: 45, longitude: 7 }, { latitude: 45.001, longitude: 7 }] };
  plan.legs[3] = { ...journey.legs[3]!, mode: 'rail', line: 'SFM', timingStatus: 'scheduled' };
  const model = (phase: Phase, index: number, now = min(16)) =>
    transitFollowModel(session(phase, index, { nextBoardingAt: min(22) }, { manualTransit: true }), plan, now);
  const ride = model('ride', 1);
  assert.equal(ride.walk, undefined);
  assert.equal(ride.boarding?.changeTime, '6 min per il cambio · 86 m a piedi');
  assert.match(ride.boarding?.platformHint ?? '', /Binario non indicato/);
  const change = model('transfer', 2);
  assert.deepEqual(change.walk, { detail: '3 min · 86 m', trace: 'Traccia indicativa' });
  assert.equal(change.boarding?.changeTime, undefined, 'the full interval is not a countdown while changing');
  assert.equal(change.boarding?.provenance, 'Orario programmato');
  assert.equal(model('board', 3).walk, undefined);
  assert.match(model('transfer', 2, min(24)).warning ?? '', /partenza è passato/);
  const final = model('walk', 4);
  assert.equal(final.walk?.trace, 'Traccia non disponibile');
  const staleSession = session('transfer', 2, { fetchedAt: T - 10 });
  assert.equal(transitFollowModel(staleSession, plan, T).walk, undefined);
  assert.equal(followBoarding(staleSession, plan)?.platformHint, undefined);
  plan.legs[3] = { ...plan.legs[3], timingStatus: 'prediction', realTime: true };
  assert.equal(model('ride', 1).boarding?.changeTime, undefined);
  assert.equal(model('board', 3).boarding?.provenance, 'Previsione MATO da aggiornare');
});

test('an adjacent timetable minute or a frequency template cannot confirm boarding', () => {
  const leg = journey.legs[1]!;
  for (const candidate of [
    row({ scheduledAt: min(6) - 1 }),
    row({ gtt: { tripId: '284U', frequency: { from: min(0), until: min(25), headwaySeconds: 600 } } }),
  ]) {
    assert.equal(matchBoardingRow([candidate], leg), null);
  }
});

test('a cancellation or skipped stop is actionable only for as long as GTT can confirm it', () => {
  for (const kind of ['cancelled', 'skipped'] as const) {
    const report = row({
      realtimeState: 'cancelled', tripCancelled: kind === 'cancelled', sourceUpdatedAt: T,
      gtt: { tripId: '284U', realtime: kind, report: { kind, reportedAt: T } },
    });
    const check = (now: number) => liveBoarding({ leg: journey.legs[1]!, rows: [report], now, loading: false, boardAvailable: true });
    const fresh = check(min(1));
    assert.equal(fresh.tone, 'disruption');
    assert.match(fresh.status!, kind === 'cancelled' ? /Corsa cancellata/ : /Fermata soppressa/);
    assert.equal(fresh.sourceUpdatedAt, T);
    const old = check(min(3));
    assert.equal(old.tone, 'caution');
    assert.match(old.status!, /non confermat/);
    assert.equal(old.live, false);
  }
});

test('arrival-only predictions identify the right service and keep the GTT source timestamp', () => {
  const leg = journey.legs[1]!;
  const arriving = row({ event: 'arrival', predictedAt: min(8), timeBasis: 'predicted',
    realtimeState: 'realtime-with-source-time', sourceUpdatedAt: T - 20_000, gtt: { tripId: '284U', realtime: 'fresh' } });
  const result = liveBoarding({ leg, rows: [arriving], now: T, loading: false, boardAvailable: true });
  assert.equal(result.state, 'matched');
  assert.equal(result.event, 'arrival');
  assert.equal(result.sourceUpdatedAt, T - 20_000);
  assert.match(result.status!, /Arrivo previsto/);
  const undated = { ...leg, serviceDate: undefined };
  assert.equal(matchBoardingRow([arriving], undated), null, 'a recurring ID without a matching service date is insufficient');
  assert.equal(matchBoardingRow([row({ scheduledAt: min(6 + 1440), gtt: { tripId: '284U', serviceDate: '20261103' } })], undated), null);
  const frequency = row({ scheduledAt: undefined, gtt: { tripId: '284U', frequency: { from: min(0), until: min(25), headwaySeconds: 600 } } });
  assert.equal(matchBoardingRow([frequency], leg), null, 'a frequency template is not an individual vehicle');
});

test('a late or stale alighting cue cannot keep showing a nearby stop after the position expires', () => {
  // GNSS time 2 s ahead of the device clock does not matter: the fix ages from its receipt.
  const fix = { latitude: 45, longitude: 7, accuracyMeters: 10, timestamp: T + 2_000, receivedAt: T };
  const approaching = session('alight', 1, { proximityAvailable: true }, {
    instruction: 'Fermata GARRONE vicina.', locationUsable: true, location: fix, distanceToManeuverMeters: 60,
  });
  assert.match(transitFollowModel(approaching, journey, T + 3_000).instruction, /vicina/);
  for (const now of [T - 1, T + 3_001, T + 10_000, T + 15_001]) {
    const model = transitFollowModel(approaching, journey, now);
    assert.doesNotMatch(model.instruction, /vicina|scendi/i);
    assert.equal(followHeadline(model), 'Discesa · GARRONE');
    assert.match(model.instruction, /GARRONE/);
    assert.match(model.proximity ?? '', /Posizione non disponibile/);
    assert.equal(model.action?.confirm, 'alight', 'manual confirmation remains available');
  }
});
