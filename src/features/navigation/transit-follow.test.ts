import test from 'node:test';
import assert from 'node:assert/strict';
import { idleNavigation, type NavigationSnapshot } from '../../domain/navigation';
import type { RouteLeg, RoutePlan } from '../../domain/types';
import type { Departure, StopBoard } from '../../services/mato-transit';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { URL } from 'node:url';
import { currentStepKey, followBoarding, followHeadline, liveBoarding, matchBoardingDeparture, sessionPlan, transitFollowModel, voiceControl } from './transit-follow';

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

function departure(extra: Partial<Departure> = {}): Departure {
  return {
    id: 'row', tripId: 'gtt:other', serviceDate: '20261102', line: '14', mode: 'bus', headsign: 'NICHELINO', pattern: 'gtt:14U:0:01',
    scheduledAt: min(6), expectedAt: min(6), state: 'scheduled', ...extra,
  };
}
/** A board whose patterns returned fewer departures than requested: complete for 24 hours. */
const board = (departures: Departure[], fetchedAt = T, full = false): StopBoard => ({
  stop: { id: 'gtt:2603', code: '2603', name: 'STAZIONE LINGOTTO', coordinate: { latitude: 45.03, longitude: 7.66 }, lines: ['14'] },
  departures, alerts: [], fetchedAt, incomplete: false,
  patterns: [{ code: 'gtt:14U:0:01', line: '14', full, lastAt: Math.max(...departures.map(item => item.scheduledAt)) }],
});
const check = (leg: RouteLeg, departures: Departure[], now = T, fetchedAt = now) =>
  liveBoarding({ leg, board: board(departures, fetchedAt), boardAvailable: true, loading: false, now });

test('the planned trip is found on the board by its MATO trip and service date only', () => {
  const leg = journey.legs[1]!;
  assert.equal(matchBoardingDeparture([departure({ id: 'trip', tripId: 'gtt:284U', expectedAt: min(9), state: 'predicted' })], leg)?.id, 'trip');
  assert.equal(matchBoardingDeparture([departure({ tripId: 'gtt:284U', scheduledAt: min(30) })], leg), null, 'the same trip at another timetable time');
  assert.equal(matchBoardingDeparture([departure({ tripId: 'gtt:284U', serviceDate: '20261103' })], leg), null, 'the same trip on another day');
  assert.equal(matchBoardingDeparture([departure()], leg), null, 'same line and minute, another trip: no guess');
  assert.equal(matchBoardingDeparture([departure({ tripId: 'gtt:284U' })], { ...leg, serviceDate: undefined }), null);
  assert.equal(matchBoardingDeparture([departure({ tripId: 'gtt:284U' })], { ...leg, tripId: 'gtt:284U' }), null, 'only a MATO trip identity');
  assert.equal(matchBoardingDeparture([departure({ tripId: 'gtt:284U' }), departure({ id: 'twin', tripId: 'gtt:284U' })], leg), null);
});

test('a trip passing the stop twice is matched by the planned timetable time', () => {
  const leg = journey.legs[1]!;
  const first = departure({ id: 'first', tripId: 'gtt:284U', scheduledAt: min(6), expectedAt: min(6) });
  const again = departure({ id: 'again', tripId: 'gtt:284U', scheduledAt: min(40), expectedAt: min(40) });
  assert.equal(matchBoardingDeparture([first, again], leg)?.id, 'first');
  assert.equal(matchBoardingDeparture([first, again], { ...leg, departureAt: min(40) })?.id, 'again');
  assert.equal(matchBoardingDeparture([again], leg), null, 'the other visit of the same trip is not the planned boarding');
  const predicted = { ...leg, timingStatus: 'prediction' as const, realTime: true, departureAt: min(8), scheduledDepartureAt: min(6) };
  assert.equal(matchBoardingDeparture([again, first], predicted)?.id, 'first');
});

test('a MATO prediction is shown with its fetch time, never as confirmed live data', () => {
  const leg = journey.legs[1]!;
  const predicted = departure({ tripId: 'gtt:284U', state: 'predicted', expectedAt: min(8) });
  const live = check(leg, [predicted]);
  assert.deepEqual([live.state, live.timeText, live.countdown, live.status, live.tone], ['matched', '8 min', 8, 'Previsione MATO', 'prediction']);
  assert.equal(live.provenance, 'ritardo 2 min · programmato 12:06 · MATO · aggiornato alle 12:00');
  const stale = check(leg, [predicted], T + 3 * 60_000, T);
  assert.deepEqual([stale.timeText, stale.countdown, stale.status, stale.tone], ['~12:08', undefined, 'Previsione MATO non aggiornata', 'caution']);
  const scheduled = check(leg, [departure({ tripId: 'gtt:284U' })]);
  assert.deepEqual([scheduled.timeText, scheduled.status, scheduled.tone], ['12:06', 'Programmato', 'scheduled']);
  const cancelled = check(leg, [departure({ tripId: 'gtt:284U', state: 'cancelled' })]);
  assert.deepEqual([cancelled.timeText, cancelled.status, cancelled.tone], ['—', 'Corsa cancellata', 'disruption']);
  assert.equal(liveBoarding({ leg, board: null, boardAvailable: false, loading: false, now: T }).state, 'unavailable');
  assert.equal(liveBoarding({ leg, board: null, boardAvailable: true, loading: true, now: T }).state, 'loading');
  assert.equal(liveBoarding({ leg, board: null, boardAvailable: true, loading: false, error: 'Partenze non disponibili senza connessione.', now: T }).provenance,
    'Partenze non disponibili senza connessione.');
});

test('the selected vehicle stays matched while due; afterwards its time has passed, never replaced by the next bus', () => {
  const leg = journey.legs[1]!;
  const selected = departure({ id: 'selected', tripId: 'gtt:284U', state: 'predicted', expectedAt: min(7) });
  const next = departure({ id: 'next', tripId: 'gtt:285U', scheduledAt: min(18), expectedAt: min(18) });
  const at = (now: number) => check(leg, [selected, next], now);
  assert.equal(at(min(7) - 1_000).timeText, '1 min');
  const due = at(min(7) + 1_000);
  assert.deepEqual([due.state, due.timeText], ['matched', 'Atteso ora']);
  assert.equal(due.sameLine, undefined, 'the next bus is not offered in its place');
  const late = at(min(8) + 1_000);
  assert.deepEqual([late.state, late.status], ['unconfirmed', 'Orario superato']);
  assert.equal(late.sameLine, undefined);
  const missing = check(leg, [next], min(1));
  assert.deepEqual([missing.state, missing.status], ['unconfirmed', 'Corsa non confermata']);
  assert.deepEqual(missing.sameLine?.map(item => [item.id, item.time, item.label]), [['next', '12:18', 'Programmato']]);
});

test('a trip beyond the board’s complete window, or far ahead, is not reported missing', () => {
  const leg = { ...journey.legs[1]!, departureAt: min(50), scheduledDepartureAt: min(50) };
  const listed = [departure({ id: 'a', tripId: 'gtt:1U', scheduledAt: min(10), expectedAt: min(10) }), departure({ id: 'b', tripId: 'gtt:2U', scheduledAt: min(20), expectedAt: min(20) })];
  const window = liveBoarding({ leg, board: board(listed, T, true), boardAvailable: true, loading: false, now: T });
  assert.deepEqual([window.state, window.tone], ['unavailable', 'neutral']);
  assert.match(window.provenance, /non è ancora tra le prossime partenze/);
  assert.equal(liveBoarding({ leg, board: board(listed, T, false), boardAvailable: true, loading: false, now: T }).status, 'Corsa non confermata',
    'a pattern with fewer departures than requested lists everything for the day');
  const far = { ...journey.legs[1]!, departureAt: min(270), scheduledDepartureAt: min(265) };
  const early = check(far, listed);
  assert.equal(early.state, 'unavailable');
  assert.match(early.provenance, /più tardi/);
});

test('one timeline step is current, and an unconfirmed trip lists only its line separately', () => {
  assert.equal(currentStepKey(session('walk', 0), journey), 'walk:w1');
  assert.equal(currentStepKey(session('board', 1), journey), 'board:284');
  assert.equal(currentStepKey(session('alight', 1), journey), 'ride:284');
  assert.equal(currentStepKey(session('board', 1), null), undefined);
  const result = check(journey.legs[1]!, [departure({ id: 'x', scheduledAt: min(9), expectedAt: min(9) }), departure({ id: 'y', line: '15' })]);
  assert.equal(result.state, 'unconfirmed');
  assert.deepEqual(result.sameLine?.map(item => [item.id, item.time]), [['x', '12:09']]);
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
