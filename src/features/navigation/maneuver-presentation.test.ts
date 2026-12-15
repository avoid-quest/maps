import test from 'node:test';
import assert from 'node:assert/strict';
import type { GuidanceManeuver, NavigationSnapshot } from '../../domain/navigation';
import { idleNavigation } from '../../domain/navigation';
import { routeFixture, trajectory } from './guidance-fixtures';
import { bannerDistance, maneuverGlyph, maneuverLines, thenManeuver, walkingDepartureHint } from './maneuver-presentation';

const m = (type: string, more: Partial<GuidanceManeuver> = {}): GuidanceManeuver => ({ id: '1:1', stepIndex: 1, geometryIndex: 3, type, instruction: 'x', ...more });

test('glyphs come from OSRM type and modifier; right turns mirror the left artwork', () => {
  assert.deepEqual(maneuverGlyph(m('turn', { modifier: 'right' })), { name: 'left', mirror: true, label: 'Svolta a destra' });
  assert.deepEqual(maneuverGlyph(m('turn', { modifier: 'slight left' })), { name: 'slight-left', mirror: false, label: 'Svolta leggermente a sinistra' });
  assert.equal(maneuverGlyph(m('end of road', { modifier: 'sharp right' })).name, 'sharp-left');
  assert.equal(maneuverGlyph(m('new name', { modifier: 'straight' })).name, 'straight');
  assert.deepEqual(maneuverGlyph(m('continue', { modifier: 'uturn', drivingSide: 'right' })), { name: 'uturn-left', mirror: false, label: 'Inversione di marcia' });
  assert.equal(maneuverGlyph(m('continue', { modifier: 'uturn', drivingSide: 'left' })).mirror, true);
  assert.equal(maneuverGlyph(m('fork', { modifier: 'slight right' })).name, 'fork-left');
  assert.equal(maneuverGlyph(m('merge', { modifier: 'slight left' })).name, 'merge-left');
  assert.equal(maneuverGlyph(m('off ramp', { modifier: 'right' })).mirror, true);
  assert.deepEqual(maneuverGlyph(m('arrive', { modifier: 'right' })), { name: 'arrive-left', mirror: true, label: 'Destinazione a destra' });
  assert.equal(maneuverGlyph(m('arrive')).name, 'arrive');
});

test('roundabouts show exit number and circulation; left-hand traffic mirrors', () => {
  assert.deepEqual(maneuverGlyph(m('roundabout', { modifier: 'right', exit: 2, drivingSide: 'right' })),
    { name: 'roundabout-right', mirror: false, exit: 2, label: 'Rotatoria, uscita 2' });
  assert.equal(maneuverGlyph(m('rotary', { modifier: 'left', exit: 4 })).name, 'roundabout-left');
  assert.equal(maneuverGlyph(m('roundabout', { modifier: 'straight', exit: 3 })).name, 'roundabout-straight');
  const clockwise = maneuverGlyph(m('roundabout', { modifier: 'right', exit: 1, drivingSide: 'left' }));
  assert.deepEqual([clockwise.name, clockwise.mirror], ['roundabout-left', true], 'mirrored left exit = clockwise right exit');
});

test('unknown types or missing modifiers never become guessed turns', () => {
  for (const maneuver of [m('future maneuver', { modifier: 'left' }), m('turn'), m('fork'), m('merge'), m('roundabout', { exit: 2 }), undefined]) {
    assert.equal(maneuverGlyph(maneuver).name, 'unknown');
  }
  assert.equal(maneuverGlyph(m('roundabout', { exit: 2 })).exit, 2, 'the supplied exit number is still shown');
});

test('banner distance: coarse steps, subordinate unit, Italian decimal comma', () => {
  assert.deepEqual(bannerDistance(42), { value: '40', unit: 'm', label: '40 metri' });
  assert.deepEqual(bannerDistance(2), { value: '<5', unit: 'm', label: 'meno di 5 metri' });
  assert.equal(bannerDistance(0).label, 'meno di 5 metri');
  assert.deepEqual(bannerDistance(347), { value: '350', unit: 'm', label: '350 metri' });
  assert.deepEqual(bannerDistance(998), { value: '1', unit: 'km', label: '1 chilometro' });
  assert.deepEqual(bannerDistance(1020), { value: '1', unit: 'km', label: '1 chilometro' });
  assert.deepEqual(bannerDistance(1260), { value: '1,3', unit: 'km', label: '1,3 chilometri' });
  assert.deepEqual(bannerDistance(2000), { value: '2', unit: 'km', label: '2 chilometri' });
  assert.equal(bannerDistance(Number.NaN).value, '–');
});

test('street and action lines split only the supplied street suffix', () => {
  assert.deepEqual(maneuverLines(m('turn', { name: 'Via Roma', instruction: 'Svolta a destra su Via Roma' }), undefined), { primary: 'Via Roma', secondary: 'Svolta a destra' });
  assert.deepEqual(maneuverLines(m('turn', { instruction: 'Svolta a destra' }), undefined), { primary: 'Svolta a destra', secondary: null });
  assert.deepEqual(maneuverLines(undefined, 'Stai arrivando a destinazione'), { primary: 'Stai arrivando a destinazione', secondary: null });
});

test('one-line actions keep the direction or exit visible before clipping on a 320 dp phone', () => {
  for (const [type, modifier, instruction, action] of [
    ['end of road', 'left', 'Alla fine della strada svolta a sinistra', 'Svolta a sinistra'],
    ['turn', 'slight right', 'Svolta leggermente a destra', 'Piega a destra'],
    ['fork', 'slight left', 'Al bivio mantieni la sinistra', 'Tieni la sinistra'],
    ['off ramp', 'right', 'Prendi l’uscita a destra A4', 'Uscita a destra'],
    ['roundabout', 'straight', 'Alla rotatoria prendi l’uscita 2', 'Uscita 2'],
    ['future', 'right', 'Segui la strada', 'Segui la strada'],
  ] as const) {
    const turn = m(type, { modifier, exit: type === 'roundabout' ? 2 : undefined,
      instruction: instruction + ' su Via Alassio', name: 'Via Alassio' });
    assert.deepEqual(maneuverLines(turn, undefined, true), { primary: 'Via Alassio', secondary: action });
    assert.equal(maneuverLines(turn, undefined).secondary, instruction, 'full native instructions remain available');
  }
  assert.equal(maneuverLines(m('end of road', { modifier: 'left', instruction: 'Alla fine della strada svolta a sinistra' }), undefined, true).primary, 'Svolta a sinistra');
  assert.equal(maneuverLines(m('fork', { instruction: 'Segui il percorso indicato' }), undefined, true).primary, 'Segui il percorso indicato');
});

test('a walking start describes a straight departure without borrowing the next street or implying a device heading', () => {
  const fixture = routeFixture([{ bearing: 196, meters: 80 }, { bearing: 104, meters: 100, modifier: 'left' }]);
  const first = trajectory(fixture, { mode: 'walk', speed: 0, course: () => 0, seconds: 1 })[0]!;
  const now = first.fix!.timestamp;
  const base: NavigationSnapshot = {
    ...idleNavigation, status: 'navigating', mode: 'walk', locationUsable: true, location: { ...first.fix!, receivedAt: now }, alignment: 'aligned',
    route: { geometry: [...fixture.route.points], source: 'OSM', fetchedAt: now }, routeProgress: first.progress,
    upcomingManeuver: { ...first.upcoming!, name: 'Via dopo la svolta' }, distanceToManeuverMeters: 80,
  };
  assert.equal(walkingDepartureHint(base, now), 'Partenza verso sud');
  assert.equal(walkingDepartureHint(base, now + 30_000), null);
  const bent = routeFixture([{ bearing: 196, meters: 10 }, { bearing: 120, meters: 80 }]);
  const closeTurn = { ...m('turn'), afterUpcomingMeters: 10, afterUpcomingSeconds: 7 };
  const hidden: Partial<NavigationSnapshot>[] = [
    { status: 'location-degraded' }, { status: 'rerouting' }, { status: 'error' }, { mode: 'transit' }, { mode: 'car' },
    { alignment: 'unknown' }, { alignment: 'deviating' }, { walkingAway: true }, { projectionUncertain: true },
    { locationUsable: false }, { location: { ...first.fix!, speedMps: 1.4 } }, { location: { ...first.fix!, accuracyMeters: 40 } },
    { distanceToManeuverMeters: 15 }, { routeProgress: { ...first.progress!, traveledMeters: 15 } },
    { routeProgress: { ...first.progress!, stepIndex: 1 } }, { route: null }, { followingManeuver: closeTurn },
    { route: { ...base.route!, geometry: [...bent.route.points] } },
    { route: { ...base.route!, geometry: fixture.route.points.slice(0, 3) } },
    { upcomingManeuver: { ...base.upcomingManeuver!, geometryIndex: 2 } },
  ];
  for (const patch of hidden) assert.equal(walkingDepartureHint({ ...base, ...patch }, now), null, JSON.stringify(patch));
});

test('"Poi" uses the gap between maneuvers, not proximity', () => {
  const base: NavigationSnapshot = { ...idleNavigation, status: 'navigating', mode: 'car', locationUsable: true, upcomingManeuver: m('turn', { modifier: 'right' }) };
  const following = { ...m('turn', { id: '1:2', modifier: 'left' }), afterUpcomingMeters: 40, afterUpcomingSeconds: 6 };
  assert.equal(thenManeuver({ ...base, followingManeuver: following })?.id, '1:2');
  for (const status of ['off-route', 'location-degraded', 'error', 'rerouting', 'stopped'] as const) {
    assert.equal(thenManeuver({ ...base, status, followingManeuver: following }), null);
  }
  assert.equal(thenManeuver({ ...base, locationUsable: false, followingManeuver: following }), null);
  assert.equal(thenManeuver({ ...base, followingManeuver: { ...following, afterUpcomingMeters: 600, afterUpcomingSeconds: 45 } }), null);
  assert.equal(thenManeuver({ ...base, distanceToManeuverMeters: 5, followingManeuver: { ...following, afterUpcomingMeters: 600, afterUpcomingSeconds: 45 } }), null, 'being close to the first turn is irrelevant');
});

test('the roundabout exit number scales with its glyph and stays legible', async () => {
  const { exitNumberSize } = await import('./exit-number');
  assert.equal(exitNumberSize(44), 16);
  assert.equal(exitNumberSize(22), 11);
  assert.ok(exitNumberSize(57) > exitNumberSize(44));
});
