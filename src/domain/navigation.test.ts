import test from 'node:test';
import assert from 'node:assert/strict';
import { idleNavigation, liveNavigationPosition, navigationFixPolicy, navigationLocationForReplan, navigationPresentation, receivedFix, type NavigationSnapshot } from './navigation';

const now = Date.UTC(2026, 9, 12, 12);
const usable: NavigationSnapshot = { ...idleNavigation, locationUsable: true, status: 'error', mode: 'transit', problem: 'transit-replan-needed',
  location: { latitude: 45, longitude: 7, accuracyMeters: 8, timestamp: now, receivedAt: now } };

test('transit replanning uses only a fresh precise fix and never a stale retained map dot', () => {
  assert.deepEqual(navigationLocationForReplan(usable, now), { latitude: 45, longitude: 7 });
  assert.deepEqual(navigationFixPolicy, { maximumFixAgeMillis: 15_000, originAccuracyMeters: 35 });
  assert.deepEqual(navigationLocationForReplan({ ...usable, location: { ...usable.location!, receivedAt: now - 15_000, accuracyMeters: 35 } }, now), { latitude: 45, longitude: 7 });
  // GNSS sample time may run ahead of or behind the device clock: only the receipt time ages the fix.
  for (const timestamp of [now + 20_000, now - 20_000]) {
    assert.deepEqual(navigationLocationForReplan({ ...usable, location: { ...usable.location!, timestamp } }, now), { latitude: 45, longitude: 7 });
  }
  for (const patch of [
    { receivedAt: now - 15_001 }, { receivedAt: now + 1 }, { receivedAt: NaN },
    { accuracyMeters: 35.01 }, { accuracyMeters: 50 }, { accuracyMeters: 0 }, { accuracyMeters: Infinity }, { latitude: 91 }, { longitude: -181 },
  ]) assert.equal(navigationLocationForReplan({ ...usable, location: { ...usable.location!, ...patch } }, now), null);
  assert.equal(navigationLocationForReplan({ ...usable, status: 'location-degraded' }, now), null);
  for (const problem of ['location-permission', 'location-disabled', 'location-stale', 'location-inaccurate'] as const) {
    assert.equal(navigationLocationForReplan({ ...usable, problem }, now), null);
  }
  assert.equal(navigationLocationForReplan({ ...usable, location: undefined }, now), null);
});

// Native keeps the actionable admission error and the old map dot when GPS confidence changes.
test('far-origin admission error cannot keep a replanning origin usable after GPS loss', () => {
  const farOrigin = { ...usable, locationUsable: true };
  assert.deepEqual(navigationLocationForReplan(farOrigin, now), { latitude: 45, longitude: 7 });
  const lost = { ...farOrigin, locationUsable: false };
  assert.equal(lost.problem, 'transit-replan-needed');
  assert.equal(navigationLocationForReplan(lost, now + 1000), null);
  const recovered = { ...lost, locationUsable: true, location: { ...lost.location!, timestamp: now + 2000, receivedAt: now + 2000 } };
  assert.deepEqual(navigationLocationForReplan(recovered, now + 2000), { latitude: 45, longitude: 7 });
});

const road: NavigationSnapshot = { ...idleNavigation, sessionId: 's', mode: 'car', status: 'waiting-for-fix', notificationGranted: true, requiredAccuracyMeters: 30 };

test('switching location back on withdraws settings advice before it restores directions', () => {
  const disabled: NavigationSnapshot = { ...road, location: usable.location, locationUsable: false, canRetry: true,
    status: 'location-degraded', problem: 'location-disabled', instruction: 'Svolta a destra' };
  assert.match(navigationPresentation(disabled, now).quality, /Riattivala/);
  const waiting: NavigationSnapshot = { ...disabled, problem: 'location-stale' };
  const shown = navigationPresentation(waiting, now, '08:30');
  assert.equal(shown.quality, 'In attesa di una posizione aggiornata.');
  assert.equal(shown.retryLabel, 'Riprova');
  assert.ok(shown.paused && !shown.guiding);
  assert.equal(navigationLocationForReplan(waiting, now), null);
  assert.equal(navigationPresentation({ ...waiting, status: 'navigating', problem: undefined, locationUsable: true }, now).guiding, true);
});

test('a resumed transit snapshot hides stale stop proximity before the next native watchdog event', () => {
  const transit: NavigationSnapshot = { ...usable, status: 'navigating', problem: undefined };
  assert.equal(liveNavigationPosition(transit, now + 3_000), true);
  assert.equal(liveNavigationPosition(transit, now + 3_001), false);
  assert.equal(liveNavigationPosition({ ...transit, mode: 'walk' }, now + 3_001), true);
  assert.equal(navigationPresentation(transit, now + 3_001).guiding, true);
  assert.match(navigationPresentation(transit, now + 3_001).quality, /conferma ogni passaggio/);
});

test('a questionable snap withdraws a turn and ETA without diagnosing a detour from a weak fix', () => {
  const location = { latitude: 45, longitude: 7, accuracyMeters: 5, timestamp: now, receivedAt: now };
  const uncertain: NavigationSnapshot = {
    ...road, status: 'navigating', projectionUncertain: true, locationUsable: true, location,
    instruction: 'Svolta a destra', distanceToManeuverMeters: 0, durationRemainingSeconds: 30,
  };
  const shown = navigationPresentation(uncertain, now, '08:30');
  assert.equal(shown.header, 'Verifica la posizione');
  assert.equal(shown.instruction, 'Indicazioni sospese.');
  assert.equal(shown.guiding, false);
  assert.equal(shown.paused, false);
  assert.equal(shown.retryLabel, null);
  assert.doesNotMatch(shown.quality, /08:30/);
  const persistent = { ...uncertain, canRetry: true };
  assert.equal(navigationPresentation(persistent, now).retryLabel, 'Ricalcola');
  assert.equal(navigationPresentation(persistent, now).quality, 'Nuovo percorso dalla posizione attuale');
  assert.equal(navigationPresentation(persistent, now + 30_000).retryLabel, null);
  const weak = navigationPresentation({ ...persistent, location: { ...location, accuracyMeters: 32 }, reducedPrecisionMeters: 32 }, now);
  assert.equal(weak.retryLabel, null);
  assert.equal(weak.header, 'Posizione incerta');
  assert.equal(weak.instruction, 'Attendi un segnale migliore.');
  assert.equal(weak.precision, 'Precisione ridotta ±32 m');
  assert.equal(navigationPresentation({ ...uncertain, projectionUncertain: false }, now).guiding, true);
  assert.equal(navigationPresentation({ ...uncertain, status: 'off-route' }, now).header, 'Fuori percorso');
  const lost = navigationPresentation(uncertain, now + 16_000);
  assert.equal(lost.header, 'Guida in pausa');
  assert.doesNotMatch(lost.instruction, /Svolta/);
});

test('walking away replaces both a misleading arrival cue and ETA until recovery or an explicit off-route event', () => {
  const detour: NavigationSnapshot = {
    ...road, status: 'navigating', mode: 'walk', walkingAway: true, locationUsable: true,
    location: { latitude: 45, longitude: 7, accuracyMeters: 5, timestamp: now, receivedAt: now },
    distanceToManeuverMeters: 80, instruction: 'La destinazione è a destra',
  };
  const shown = navigationPresentation(detour, now, '08:30');
  assert.equal(shown.header, 'Controlla la direzione');
  assert.equal(shown.instruction, 'Ti stai allontanando dal percorso.');
  assert.equal(shown.guiding, false);
  assert.equal(shown.paused, false);
  assert.doesNotMatch(shown.quality, /08:30/);
  assert.equal(navigationPresentation({ ...detour, walkingAway: false }, now).guiding, true);
  assert.equal(navigationPresentation({ ...detour, mode: 'car' }, now).guiding, true);
  assert.equal(navigationPresentation({ ...detour, status: 'off-route' }, now).header, 'Fuori percorso');
  assert.equal(navigationPresentation(detour, now + 16_000).paused, true);
});

test('the start wait shows elapsed time and current against required accuracy', () => {
  const text = navigationPresentation({ ...road, waitingSinceMs: now - 12_400, lastFixAccuracyMeters: 38, fixProvider: 'gps' }, now);
  assert.equal(text.signal, 'Ricerca da 12 s · Segnale ±38 m, serve ±30 m');
  assert.equal(text.instruction, 'Attendi la posizione precisa');
  assert.equal(navigationPresentation({ ...road, waitingSinceMs: now - 3_000 }, now).signal, 'Ricerca da 3 s · Nessun segnale ricevuto');
});

test('a settled timeout says position not found with the weak signal and never "da ritrovare"', () => {
  const timedOut: NavigationSnapshot = { ...road, status: 'location-degraded', problem: 'location-inaccurate', startTimedOut: true,
    canRetry: true, waitingSinceMs: now - 45_000, lastFixAccuracyMeters: 500, bestRejectedAccuracyMeters: 500 };
  const text = navigationPresentation(timedOut, now);
  assert.equal(text.header, 'Posizione non trovata');
  assert.equal(text.instruction, 'Riprova o interrompi la navigazione');
  assert.equal(text.quality, 'Segnale troppo debole ±500 m (serve ±30 m). Spostati all’aperto e riprova.');
  assert.equal(text.signal, 'Ricerca da 45 s · Segnale ±500 m, serve ±30 m');
  const none = navigationPresentation({ ...timedOut, problem: 'location-unavailable', lastFixAccuracyMeters: undefined, bestRejectedAccuracyMeters: undefined }, now);
  assert.match(none.quality, /^Posizione non trovata: nessun segnale/);
  assert.match(none.signal ?? '', /Nessun segnale ricevuto/);
  // Even without the timeout flag, a degraded state that never had a position is "not found".
  const neverLocated = navigationPresentation({ ...road, status: 'location-degraded', problem: 'location-disabled' }, now);
  assert.equal(neverLocated.header, 'Posizione non trovata');
  for (const value of [text, none, neverLocated]) assert.ok(![value.header, value.instruction, value.quality].join(' ').includes('da ritrovare'));
});

test('guidance with reduced precision keeps going and shows the label', () => {
  const location = { latitude: 45, longitude: 7, accuracyMeters: 45, timestamp: now, receivedAt: now };
  const guiding: NavigationSnapshot = { ...road, mode: 'walk', status: 'navigating', locationUsable: true, location,
    instruction: 'Svolta a sinistra', distanceToManeuverMeters: 16, reducedPrecisionMeters: 45, lastFixAccuracyMeters: 45, requiredAccuracyMeters: 50 };
  const text = navigationPresentation(guiding, now);
  assert.equal(text.header, 'Tra 16 m');
  assert.equal(text.precision, 'Precisione ridotta ±45 m');
  assert.equal(text.signal, null);
  assert.equal(navigationPresentation({ ...guiding, reducedAccuracyStartMeters: 45 }, now).precision, 'Avvio con precisione ridotta ±45 m');
  assert.equal(navigationPresentation({ ...guiding, reducedPrecisionMeters: undefined }, now).precision, null);
  const paused = navigationPresentation({ ...guiding, status: 'location-degraded', locationUsable: false, problem: 'location-inaccurate', reducedPrecisionMeters: undefined, lastFixAccuracyMeters: 70 }, now);
  assert.equal(paused.header, 'Guida in pausa · Ultima indicazione');
  assert.equal(paused.signal, 'Segnale ±70 m, serve ±50 m');
});

test('an expired journey or missed boarding is flagged immediately during access walking', () => {
  const transit = { phase: 'walk' as const, legIndex: 0, legCount: 2, timingStatus: 'scheduled' as const, fetchedAt: now,
    canConfirmWalking: true, canConfirmBoarding: false, canConfirmAlighting: false };
  const following: NavigationSnapshot = { ...idleNavigation, sessionId: 's', mode: 'transit', status: 'navigating', transit };
  assert.equal(navigationPresentation({ ...following, transit: { ...transit, journeyArrivalAt: now + 600_000, nextBoardingAt: now + 300_000 } }, now).transitWarning, null);
  assert.match(navigationPresentation({ ...following, transit: { ...transit, journeyArrivalAt: now - 3_600_000, nextBoardingAt: now - 4_000_000 } }, now).transitWarning ?? '', /già concluso/);
  assert.match(navigationPresentation({ ...following, transit: { ...transit, journeyArrivalAt: now + 600_000, nextBoardingAt: now - 120_000 } }, now).transitWarning ?? '', /orario previsto di partenza è passato/);
  // Without GPS, manual following is still guidance, not a paused state.
  const text = navigationPresentation({ ...following, locationUsable: false }, now);
  assert.equal(text.guiding, true); assert.equal(text.signal, null);
});

test('routing and rerouting say the route is being calculated; only the wait asks for a position', () => {
  const located = { ...road, location: { latitude: 45, longitude: 7, accuracyMeters: 10, timestamp: now, receivedAt: now } };
  assert.equal(navigationPresentation({ ...located, status: 'routing' }, now).instruction, 'Partenza dalla tua posizione attuale');
  assert.equal(navigationPresentation({ ...located, status: 'rerouting' }, now).instruction, 'Attendi le nuove indicazioni');
  assert.equal(navigationPresentation({ ...road, status: 'waiting-for-fix' }, now).instruction, 'Attendi la posizione precisa');
  // Start in flight before any session snapshot keeps the position-wait wording next to the spinner.
  assert.equal(navigationPresentation(idleNavigation, now, null, true).instruction, 'Attendi la posizione precisa');
  assert.equal(navigationPresentation(idleNavigation, now).instruction, 'In attesa di indicazioni');
});

test('a missed connection while aboard is flagged', () => {
  const transit = { phase: 'ride' as const, legIndex: 0, legCount: 3, timingStatus: 'scheduled' as const, fetchedAt: now,
    canConfirmWalking: false, canConfirmBoarding: false, canConfirmAlighting: true, journeyArrivalAt: now + 600_000, nextBoardingAt: now - 300_000 };
  assert.match(navigationPresentation({ ...idleNavigation, sessionId: 's', mode: 'transit', status: 'navigating', transit }, now).transitWarning ?? '', /orario previsto di partenza è passato/);
});

test('off-route, rerouting and routing keep their own headers; only location loss pauses guidance', () => {
  const location = { latitude: 45, longitude: 7, accuracyMeters: 8, timestamp: now, receivedAt: now };
  const base: NavigationSnapshot = { ...road, mode: 'walk', locationUsable: true, location, instruction: 'Svolta a destra', lastFixAccuracyMeters: 8 };
  assert.equal(navigationPresentation({ ...base, status: 'off-route' }, now).header, 'Fuori percorso');
  assert.equal(navigationPresentation({ ...base, status: 'rerouting' }, now).header, 'Ricalcolo');
  assert.equal(navigationPresentation({ ...base, status: 'routing' }, now).header, 'Calcolo percorso');
  for (const status of ['off-route', 'rerouting', 'routing'] as const) {
    const text = navigationPresentation({ ...base, status }, now);
    assert.equal(text.paused, false); assert.equal(text.signal, null);
    assert.doesNotMatch(text.instruction, /Svolta/);
  }
  assert.equal(navigationPresentation({ ...base, status: 'location-degraded', locationUsable: false, problem: 'location-inaccurate' }, now).header, 'Guida in pausa · Ultima indicazione');
  assert.equal(navigationPresentation({ ...base, status: 'navigating', locationUsable: false }, now).paused, true);
});

test('separate a distant routed endpoint from the selected destination, including in the banner', () => {
  const result = navigationPresentation({ ...road, status: 'arrived', instruction: 'Arrivo al termine del percorso', destinationDistanceMeters: 168 }, now);
  assert.equal(result.header, 'Fine del percorso');
  assert.match(result.instruction, /168 m/);
  assert.doesNotMatch(result.header, /Sei arrivato/);
});

test('a new start after stopping and a first fix timeout do not present old guidance', () => {
  const starting = navigationPresentation({ ...idleNavigation, status: 'stopped' }, now, null, true);
  assert.equal(starting.header, 'Preparazione');
  assert.equal(starting.instruction, 'Attendi la posizione precisa');
  const first = navigationPresentation({ ...road, status: 'location-degraded', startTimedOut: true }, now);
  assert.equal(first.paused, false);
  assert.equal(first.searching, true);
});

test('resuming a frozen turn snapshot never refreshes its old maneuver or ETA', () => {
  const active: NavigationSnapshot = {
    ...road, locationUsable: true, location: { latitude: 45, longitude: 7, accuracyMeters: 8, timestamp: now, receivedAt: now },
    status: 'navigating', instruction: 'Svolta a sinistra', distanceToManeuverMeters: 26, durationRemainingSeconds: 100,
  };
  assert.equal(navigationPresentation(active, now).guiding, true);
  const resumed = navigationPresentation(active, now + 15_001, '16:31');
  assert.equal(resumed.guiding, false);
  assert.equal(resumed.paused, true);
  assert.match(resumed.header, /Ultima indicazione/);
  assert.doesNotMatch(resumed.quality, /16:31/);
});

test('a device clock apart from GNSS time never pauses walking guidance that native reports usable', () => {
  const walking: NavigationSnapshot = {
    ...road, mode: 'walk', status: 'navigating', locationUsable: true, instruction: 'Svolta a destra su Via Roma',
    distanceToManeuverMeters: 80, distanceRemainingMeters: 900, durationRemainingSeconds: 700,
  };
  // GNSS time 1.5 s and 18 s ahead of the device clock, then the device clock 20 s ahead.
  for (const offset of [-500, 1_500, 18_000, -20_000]) {
    const fix = { latitude: 45.07, longitude: 7.68, accuracyMeters: 6, timestamp: now + offset };
    const received = { ...walking, location: receivedFix(fix, undefined, now) };
    const view = navigationPresentation(received, now + 900);
    assert.equal(view.guiding, true, `offset ${offset}`);
    assert.equal(view.header, 'Tra 80 m');
    assert.equal(liveNavigationPosition({ ...received, mode: 'transit' }, now + 2_000), true, 'transit proximity too');
    assert.deepEqual(navigationLocationForReplan(received, now + 900), { latitude: 45.07, longitude: 7.68 });
  }
});

test('a fix re-read on resume keeps its first receipt, so an obsolete turn stays paused until a new fix', () => {
  const fix = { latitude: 45, longitude: 7, accuracyMeters: 8, timestamp: now + 18_000, elapsedMs: 5_000 };
  const first = receivedFix(fix, undefined, now)!;
  assert.equal(first.receivedAt, now);
  // The interface was suspended; the native read returns the same sample as a new object.
  const reread = receivedFix({ ...fix }, first, now + 40_000)!;
  assert.equal(reread.receivedAt, now, 'the same sample is not current again');
  const resumed: NavigationSnapshot = { ...road, mode: 'walk', status: 'navigating', locationUsable: true, location: reread,
    instruction: 'Svolta a sinistra', distanceToManeuverMeters: 26, durationRemainingSeconds: 100 };
  const view = navigationPresentation(resumed, now + 40_000, '16:31');
  assert.equal(view.guiding, false);
  assert.equal(view.paused, true);
  assert.doesNotMatch(view.quality, /16:31/);
  assert.equal(navigationLocationForReplan(resumed, now + 40_000), null);
  // The next distinct sample is current at once, whatever its GNSS time.
  const next = receivedFix({ ...fix, elapsedMs: 41_000, timestamp: now - 5_000 }, reread, now + 41_000)!;
  assert.equal(next.receivedAt, now + 41_000);
  assert.equal(navigationPresentation({ ...resumed, location: next }, now + 41_500).guiding, true);
  // A device clock stepped back since receipt cannot be measured: wait for the next fix.
  assert.equal(liveNavigationPosition({ ...resumed, location: next }, now + 30_000), false);
});
