import test from 'node:test';
import assert from 'node:assert/strict';
import type { RouteLeg, RoutePlan, RouteStop, Stop } from '../../domain/types';
import { alternativeConfidence, alternativeRow, alternativeSegments, followableJourney, guidanceStart, journeyTimeline, legProvenance, plannerPrimaryAction, rideSummary, transitLines, transitSummary, walkRole, type PrimaryActionInput } from './transit-journey';

const T = Date.parse('2026-11-02T11:00:00Z'); // 12:00 in Rome
const min = (value: number) => T + value * 60_000;

test('the compact itinerary distinguishes a transfer from the number of comparable options', () => {
  const route = plan([ride('a', '18', 0, 10), walk('b', 10, 12), ride('c', 'M1', 15, 20)]);
  assert.equal(transitSummary(route, 3), '18 → M1 · 3 opzioni');
  assert.equal(transitSummary(route, 1), '18 → M1 · Dettagli');
  assert.equal(transitSummary(plan([walk('a', 1, 2)]), 1), 'Dettagli');
});

test('the narrow summary identifies the chosen boarding, including after switching between equal-duration plans', () => {
  const alternatives = ['18', '35'].map(line => plan([walk('access', 0, 3), ride(line, line, 3, 21)]));
  assert.equal(transitLines(alternatives[0]!, 8), '18');
  assert.equal(transitLines(alternatives[1]!, 8), '35');
  assert.equal(transitSummary(alternatives[1]!, 2), '35 · 2 opzioni');
  const transfer = [ride('a', '35', 0, 5), walk('b', 5, 9), ride('c', 'M1', 9, 18)];
  assert.equal(transitLines(plan(transfer), 8), '35 → M1');
  assert.equal(transitLines(plan([...transfer, ride('d', '10', 18, 30)]), 8), '35 → …');
  assert.equal(transitLines(plan([ride('x', '', 0, 5), ride('y', 'M1', 6, 8)])), '');
  assert.equal(transitLines(plan([ride('x', '35', 0, 5), ride('y', '', 6, 8)])), '35 → …');
});
function walk(id: string, from: number, to: number, meters = 300): RouteLeg {
  return { id, mode: 'walk', from: 'A', to: 'B', transitLeg: false, interlineWithPreviousLeg: false, timingStatus: 'unknown', realTime: false,
    durationSeconds: (to - from) * 60, distanceMeters: meters, departureAt: min(from), arrivalAt: min(to), geometry: [], steps: [] };
}
const stop = (name: string, code: string, platformCode?: string): RouteStop => ({ id: `mato:gtt:${code}`, name, code, coordinate: { latitude: 45.05, longitude: 7.66 }, ...(platformCode ? { platformCode } : {}) });
function ride(id: string, line: string, from: number, to: number, extra: Partial<RouteLeg> = {}): RouteLeg {
  return { id, mode: 'bus', line, headsign: 'NICHELINO', from: 'STAZIONE LINGOTTO', to: 'GARRONE', fromStop: stop('STAZIONE LINGOTTO', '2603'), toStop: stop('GARRONE', '488'),
    transitLeg: true, interlineWithPreviousLeg: false, timingStatus: 'scheduled', realTime: false,
    durationSeconds: (to - from) * 60, distanceMeters: 2000, departureAt: min(from), arrivalAt: min(to), geometry: [], steps: [], ...extra };
}
function plan(legs: RouteLeg[], extra: Partial<RoutePlan> = {}): RoutePlan {
  const boardings = legs.filter(leg => leg.transitLeg && !leg.interlineWithPreviousLeg).length;
  const walks = legs.filter(leg => leg.mode === 'walk');
  return { id: legs.map(leg => leg.id).join('|'), mode: 'transit', distanceMeters: 5000, durationSeconds: (legs.at(-1)!.arrivalAt! - legs[0]!.departureAt!) / 1000,
    departureAt: legs[0]!.departureAt, arrivalAt: legs.at(-1)!.arrivalAt,
    walkingDurationSeconds: walks.reduce((sum, leg) => sum + leg.durationSeconds, 0), walkingDistanceMeters: walks.reduce((sum, leg) => sum + leg.distanceMeters, 0),
    waitingDurationSeconds: 0, transferCount: Math.max(0, boardings - 1), geometry: [], legs, source: 'MATO / 5T', warnings: [], fetchedAt: T, ...extra };
}
const twoLines = () => plan([walk('w1', 0, 4), ride('r1', '14', 6, 16), walk('w2', 16, 19, 220), ride('r2', '4', 22, 34, { mode: 'tram', timingStatus: 'prediction', realTime: true }), walk('w3', 34, 38)]);

test('an alternative row reads departure–arrival, line badges with a walked change, walking and changes', () => {
  const row = alternativeRow(twoLines(), T, 0);
  assert.equal(row.departure, '12:00');
  assert.equal(row.arrival, '12:38');
  assert.equal(row.duration, '38 min');
  assert.deepEqual(row.segments.map(item => item.kind === 'line' ? `${item.line}:${item.mode}` : item.kind === 'change' ? `change:${item.walk}` : 'stay'), ['14:bus', 'change:true', '4:tram']);
  assert.equal(row.walking, 'A piedi 11 min · 820 m');
  assert.equal(row.changes, '1 cambio');
  assert.deepEqual(row.confidence, { tone: 'scheduled', label: 'In parte programmato' });
  assert.match(row.accessibilityLabel, /^Alternativa 1: partenza 12:00, arrivo 12:38, 38 min, Linea 14, poi Linea 4, 1 cambio/);
  assert.equal(row.arrivalDay, undefined);
});

test('a walk-only alternative announces its duration once and keeps the distance', () => {
  const row = alternativeRow(plan([walk('w', 0, 5, 478)]), T);
  assert.ok(row.walkOnly);
  assert.match(row.accessibilityLabel, /A piedi 5 min · 478 m/);
  assert.equal(row.accessibilityLabel.match(/5 min/g)?.length, 1);
});

test('one transfer shows the whole interval including the walk without rounding up or trusting an old prediction', () => {
  const planWithTransfer = twoLines();
  const row = alternativeRow(planWithTransfer, T);
  assert.equal(row.changeTime, '6 min per il cambio');
  assert.match(row.accessibilityLabel, /1 cambio, 6 min per il cambio/);
  const direct = (departure: number) => plan([ride('a', '10', 0, 10), ride('b', '15', departure, 20)]);
  assert.equal(alternativeRow(direct(10.5), T).changeTime, 'meno di 1 min per il cambio');
  assert.equal(alternativeRow(direct(12.9), T).changeTime, '2 min per il cambio');
  const old = alternativeRow(planWithTransfer, min(3));
  assert.equal(old.changeTime, undefined);
  assert.deepEqual(old.confidence, { tone: 'caution', label: 'Previsioni da aggiornare' });
  assert.equal(alternativeRow(direct(13), min(3)).changeTime, '3 min per il cambio');
  for (const timingStatus of ['cancelled', 'unknown'] as const) {
    const unavailable = plan([ride('a', '10', 0, 10), ride('b', '15', 13, 20, { timingStatus })]);
    assert.equal(alternativeRow(unavailable, T).changeTime, undefined);
  }
  const interline = plan([ride('a', '10', 0, 10), ride('b', '10N', 12, 20, { interlineWithPreviousLeg: true })]);
  assert.equal(alternativeRow(interline, T).changeTime, undefined);
  const continuation = journeyTimeline(interline, { now: T, match: () => null }).find(item => item.key === 'ride:b');
  assert.ok(continuation?.kind === 'ride' && continuation.continuation === 'Resta a bordo · Linea 10N');
});

test('the transfer distinguishes an indicative walk, a missing path and an unknown rail platform', () => {
  const origin = { latitude: 45.03, longitude: 7.65 };
  const target = { latitude: 45.0301, longitude: 7.6501 };
  const transfer = (geometry: RouteLeg['geometry'], platform?: string) => journeyTimeline(plan([
    ride('a', '18', 0, 10), { ...walk('b', 10, 10.8, 86), geometry },
    ride('c', 'SFM', 14, 35, { mode: 'rail', headsign: undefined, fromStop: stop('TORINO LINGOTTO', '1', platform) }),
  ]), { now: T, match: () => null });
  const items = transfer([origin, target]);
  const walkItem = items.find(item => item.kind === 'walk')!;
  assert.ok(walkItem.kind === 'walk' && walkItem.detail.includes('86 m'));
  assert.equal(walkItem.trace, 'Traccia indicativa');
  for (const points of [[], [origin], [origin, origin]]) {
    const noTrace = transfer(points).find(item => item.kind === 'walk');
    assert.ok(noTrace?.kind === 'walk' && noTrace.trace === 'Traccia non disponibile');
  }
  const rail = items.find(item => item.key === 'board:c');
  assert.ok(rail?.kind === 'board' && rail.direction.includes('non fornita'));
  assert.match(rail.platformHint!, /Binario non indicato/);
  const known = transfer([origin, target], '2').find(item => item.key === 'board:c');
  assert.ok(known?.kind === 'board' && known.stop.platform === '2');
  assert.equal(known.platformHint, undefined);
});

test('a same-vehicle continuation is a stay marker, not a change, and a change without walking says so', () => {
  const interline = plan([ride('a', '10', 0, 10), ride('b', '10N', 10, 20, { interlineWithPreviousLeg: true })]);
  assert.deepEqual(alternativeSegments(interline).map(item => item.kind), ['line', 'stay', 'line']);
  assert.equal(alternativeRow(interline, T).changes, 'Nessun cambio');
  // The same line continuing on the same vehicle is one ride in the summary.
  const sameLine = plan([ride('a', '18', 0, 10), ride('b', '17', 12, 20), ride('c', '17', 20, 30, { interlineWithPreviousLeg: true })]);
  assert.deepEqual(alternativeSegments(sameLine).map(item => item.kind === 'line' ? item.line : item.kind), ['18', 'change', '17']);
  assert.doesNotMatch(alternativeRow(sameLine, T).accessibilityLabel, /17, poi Linea 17/);
  const sameStop = plan([ride('a', '10', 0, 10), ride('b', '15', 12, 20)]);
  const change = alternativeSegments(sameStop)[1]!;
  assert.equal(change.kind === 'change' && change.walk, false);
  assert.equal(alternativeRow(sameStop, T).walking, 'Senza tratti a piedi');
});

test('confidence is the most severe word-labelled state: cancellation, passed departure, unknown, then timing mix', () => {
  assert.deepEqual(alternativeConfidence(plan([ride('a', '1', 0, 5, { timingStatus: 'cancelled' }), ride('b', '2', 5, 9, { timingStatus: 'unknown' })]), T), { tone: 'disruption', label: 'Corsa cancellata' });
  assert.deepEqual(alternativeConfidence(plan([ride('a', '1', 0, 5)]), min(3)), { tone: 'caution', label: 'Partenza già passata' });
  assert.deepEqual(alternativeConfidence(plan([ride('a', '1', 0, 5)]), min(0.9)), { tone: 'scheduled', label: 'Orari programmati' });
  assert.deepEqual(alternativeConfidence(plan([ride('a', '1', 0, 5, { timingStatus: 'unknown' })]), T), { tone: 'caution', label: 'Orario non confermato' });
  // MATO predictions carry no source timestamp: never the live tone.
  assert.deepEqual(alternativeConfidence(plan([ride('a', '1', 0, 5, { timingStatus: 'prediction', realTime: true })]), T), { tone: 'neutral', label: 'Previsione MATO' });
  assert.deepEqual(alternativeConfidence(plan([walk('w', 0, 20)]), T), { tone: 'neutral', label: 'Solo a piedi' });
});

test('an overnight journey names its arrival day', () => {
  const late = plan([ride('a', 'N4', 0, 90)], {});
  const shifted = { ...late, departureAt: Date.parse('2026-11-02T22:30:00Z'), arrivalAt: Date.parse('2026-11-03T00:00:00Z') };
  assert.equal(alternativeRow(shifted, T).arrivalDay, 'del 3 nov 2026');
});

const lingotto: Stop = { id: '1765', code: '2603', name: 'STAZIONE LINGOTTO', coordinate: { latitude: 45.05, longitude: 7.66 }, lines: ['14'] };
const matchLingotto = (routeStop: RouteStop | undefined) => routeStop?.code === '2603' ? lingotto : null;

test('the timeline runs access walk → board → ride → alight → transfer walk → … → arrive', () => {
  const items = journeyTimeline(twoLines(), { now: T, match: matchLingotto, destination: 'Gran Madre' });
  assert.deepEqual(items.map(item => item.kind === 'walk' ? `walk:${item.role}` : item.kind), [
    'walk:access', 'wait', 'board', 'ride', 'alight', 'walk:transfer', 'wait', 'board', 'ride', 'alight', 'walk:egress', 'arrive',
  ]);
  const board = items.find(item => item.kind === 'board')!;
  assert.ok(board.kind === 'board');
  assert.equal(board.stop.name, 'STAZIONE LINGOTTO');
  assert.equal(board.stop.code, '2603');
  assert.equal(board.direction, 'Direzione NICHELINO');
  assert.equal(board.at.time, '12:06');
  assert.equal(board.at.provenance, 'Orario programmato');
  assert.equal(board.stop.board?.id, '1765', 'validated endpoint links to its board');
  const alight = items.find(item => item.kind === 'alight')!;
  assert.ok(alight.kind === 'alight' && alight.stop.board === null, 'unvalidated endpoint has no board link');
  const arrive = items.at(-1)!;
  assert.ok(arrive.kind === 'arrive' && arrive.name === 'Gran Madre' && arrive.time === '12:38');
});

test('boarding shows platform and scheduled vs predicted time with MATO provenance', () => {
  const predicted = ride('r', '14', 8, 18, { timingStatus: 'prediction', realTime: true, scheduledDepartureAt: min(6), fromStop: stop('STAZIONE LINGOTTO', '2603', 'B') });
  const items = journeyTimeline(plan([predicted]), { now: T, match: () => null });
  const board = items.find(item => item.kind === 'board')!;
  assert.ok(board.kind === 'board');
  assert.deepEqual(board.at, { time: '12:08', scheduled: '12:06', provenance: 'Previsione MATO', tone: 'neutral' });
  assert.equal(board.stop.platform, 'B');
  // The same prediction becomes a refresh advisory once the plan is old.
  const old = journeyTimeline(plan([predicted]), { now: T + 5 * 60_000, match: () => null }).find(item => item.kind === 'board')!;
  assert.ok(old.kind === 'board' && old.at.provenance === 'Previsione MATO da aggiornare' && old.at.tone === 'caution');
  assert.deepEqual(legProvenance(ride('c', '1', 0, 1, { timingStatus: 'cancelled' }), false), { label: 'Corsa cancellata', tone: 'disruption' });
});

test('intermediate stops are listed when supplied and never guessed otherwise', () => {
  assert.equal(rideSummary(ride('a', '14', 0, 10)), 'Fermate intermedie non disponibili');
  assert.equal(rideSummary(ride('a', '14', 0, 10, { intermediateStops: [] })), 'Nessuna fermata intermedia indicata');
  const stops = [{ id: 'mato:gtt:2605', name: 'MONTE CORNO', code: '2605', arrivalAt: min(2) }, { id: 'mato:gtt:508', name: 'PASSO BUOLE', code: '508' }];
  const leg = ride('a', '14', 0, 10, { intermediateStops: stops });
  assert.equal(rideSummary(leg), '2 fermate intermedie');
  const item = journeyTimeline(plan([leg]), { now: T, match: () => null }).find(entry => entry.kind === 'ride')!;
  assert.ok(item.kind === 'ride' && item.stops?.length === 2 && item.duration === '10 min');
});

test('walk roles distinguish access, transfer, egress and walking-only plans', () => {
  const value = twoLines();
  assert.deepEqual([0, 2, 4].map(index => walkRole(value, index)), ['access', 'transfer', 'egress']);
  assert.equal(walkRole(plan([walk('w', 0, 10)]), 0), 'only');
});

const base: PrimaryActionInput = {
  mode: 'transit', now: T, route: null, loading: false, retained: false, picking: false, originPending: false, originReady: true,
  supported: true, navigationReady: true, navigationBusy: false,
};

test('Mezzi before any search offers Cerca percorsi, never a road Avvia', () => {
  assert.deepEqual(plannerPrimaryAction(base), { kind: 'search', label: 'Cerca percorsi', enabled: true, loading: false });
  assert.deepEqual(plannerPrimaryAction({ ...base, loading: true }), { kind: 'search', label: 'Cerca percorsi', enabled: false, loading: true });
  assert.equal(plannerPrimaryAction({ ...base, originReady: false }).reason, 'Scegli la partenza');
  // A road preview still in memory never makes Mezzi start walking guidance.
  const road = { ...plan([walk('w', 0, 10)]), mode: 'walk' as const };
  assert.equal(plannerPrimaryAction({ ...base, route: road }).kind, 'search');
});

test('Segui viaggio is enabled only for a selected followable transit alternative', () => {
  const route = twoLines();
  assert.deepEqual(plannerPrimaryAction({ ...base, route }), { kind: 'follow', label: 'Segui viaggio', enabled: true, loading: false });
  // Following needs no fix: a pending origin fix or a background refresh never disables it.
  assert.equal(plannerPrimaryAction({ ...base, route, originPending: true, loading: true }).enabled, true);
  assert.equal(plannerPrimaryAction({ ...base, route, retained: true }).reason, 'Scegli un’alternativa aggiornata');
  assert.equal(plannerPrimaryAction({ ...base, route: plan([ride('a', '1', 0, 5, { timingStatus: 'cancelled' })]) }).reason, 'Include una corsa cancellata');
  assert.equal(plannerPrimaryAction({ ...base, route: plan([walk('w', 0, 9)]) }).reason, 'Alternativa solo a piedi');
  assert.equal(plannerPrimaryAction({ ...base, route, navigationReady: false }).reason, 'Navigazione non pronta');
  assert.deepEqual(plannerPrimaryAction({ ...base, route, navigationBusy: true }), { kind: 'follow', label: 'Segui viaggio', enabled: false, loading: true });
  assert.equal(plannerPrimaryAction({ ...base, route, supported: false }).kind, 'none');
  assert.equal(followableJourney(route, T), true);
  assert.equal(followableJourney({ ...route, mode: 'walk' }, T), false);
});

test('road modes keep Avvia with their existing guards', () => {
  const road = { ...plan([walk('w', 0, 10)]), mode: 'walk' as const };
  const input = { ...base, mode: 'walk' as const, route: road };
  assert.deepEqual(plannerPrimaryAction(input), { kind: 'start', label: 'Avvia', enabled: true, loading: false });
  assert.equal(plannerPrimaryAction({ ...input, originPending: true }).enabled, false);
  assert.equal(plannerPrimaryAction({ ...input, loading: true }).enabled, false);
  assert.equal(plannerPrimaryAction({ ...input, route: twoLines() }).enabled, false, 'a transit plan cannot start road guidance');
});

test('a late-night search labels tomorrow and an expired itinerary offers a real replan instead of following', () => {
  const tomorrow = plan([ride('early', '4', 17 * 60 + 30, 18 * 60)]);
  const row = alternativeRow(tomorrow, min(11 * 60));
  assert.equal(row.departureDay, 'Domani');
  assert.match(row.accessibilityLabel, /partenza domani 05:30/);
  const past = min(19 * 60);
  assert.equal(plannerPrimaryAction({ ...base, route: tomorrow, now: past }).kind, 'now');
  assert.equal(followableJourney(tomorrow, past), false);
  const point = { latitude: 45.07, longitude: 7.68 };
  assert.equal(guidanceStart('transit', tomorrow, false, { origin: point, destination: point }, past), null);
  assert.equal(guidanceStart('transit', tomorrow, false, { origin: point, destination: point }, T)?.kind, 'transit');
});

test('a passed first boarding blocks a new start even while the journey is still in progress', () => {
  const route = twoLines(); // walks from 12:00, boards at 12:06, changes at 12:22
  const point = { latitude: 45.07, longitude: 7.68 };
  const endpoints = { origin: point, destination: point };
  assert.equal(followableJourney(route, min(5)), true, 'the person may already be walking');
  assert.equal(followableJourney(route, min(7)), true, 'one minute of clock tolerance');
  const now = min(7) + 1;
  assert.equal(alternativeConfidence(route, now).label, 'Partenza già passata');
  assert.equal(followableJourney(route, now), false);
  assert.equal(guidanceStart('transit', route, false, endpoints, now), null);
  assert.deepEqual(plannerPrimaryAction({ ...base, route, now }), {
    kind: 'now', label: 'Ricalcola adesso', enabled: true, loading: false, reason: 'Partenza già passata',
  });
  assert.equal(plannerPrimaryAction({ ...base, route, now, loading: true }).enabled, false);
  const delayed = plan([ride('delayed', '4', 9, 15, { timingStatus: 'prediction', scheduledDepartureAt: min(4) })]);
  assert.equal(followableJourney(delayed, now), true, 'the MATO prediction supersedes its scheduled time');
});

test('a second departure that can still be taken stays available after the first has passed', () => {
  const route = twoLines();
  const next = plan([ride('next', '4', 15, 41)]);
  const cancelled = plan([ride('gone', '10', 18, 30, { timingStatus: 'cancelled' })]);
  const walkOnly = plan([walk('w', 15, 40)]);
  const now = min(12);
  for (const retained of [false, true]) {
    const options = { ...base, route, now, retained };
    const compare = plannerPrimaryAction({ ...options, alternatives: [route, next] });
    assert.equal(compare.kind, 'compare');
    assert.equal(compare.reason, 'Partenza già passata');
    assert.equal(plannerPrimaryAction({ ...options, alternatives: [route, cancelled, walkOnly] }).kind, 'now');
  }
  assert.equal(plannerPrimaryAction({ ...base, route: next, now }).kind, 'follow');
});

test('fast access walks show the pace required by the plan without counting waiting time', () => {
  const timeline = (leg: RouteLeg) => journeyTimeline(plan([leg, ride('a', '4', 12, 21)]),
    { now: T, match: () => null })[0];
  const fast = timeline(walk('access', 0, 6, 779));
  assert.ok(fast?.kind === 'walk');
  assert.equal(fast.pace, 'Passo veloce fino alla fermata · 7,8 km/h');
  // An ordinary brisk walk, as MATO usually plans it, is not flagged.
  const ordinary = timeline(walk('access', 0, 11, 1170));
  assert.ok(ordinary?.kind === 'walk');
  assert.equal(ordinary.pace, undefined);
  const implausible = timeline(walk('access', 0, 2, 300));
  assert.ok(implausible?.kind === 'walk');
  assert.equal(implausible.pace, 'Tempo a piedi molto breve. Verifica il tragitto.');
  for (const leg of [walk('access', 0, 10, 779), walk('access', 0, 1, 110), walk('access', 0, 0, 400),
    walk('access', 0, 7, NaN), walk('access', 0, 7, Infinity)]) {
    const row = timeline(leg);
    assert.ok(row?.kind === 'walk');
    assert.equal(row.pace, undefined);
  }
});
