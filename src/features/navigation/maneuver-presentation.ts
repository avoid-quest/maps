import type { RoadManeuver } from '../../domain/road-maneuver';
import { liveNavigationPosition, type GuidanceManeuver, type ManeuverModifier, type NavigationSnapshot } from '../../domain/navigation';
import { CAMERA_PROFILES, followsClosely, type CameraMode } from './guidance-camera';
import { angleDelta, bearingDegrees, distanceMeters } from './route-measure';

/** Glyph names rendered by scripts/render-navigation-assets.mjs (drawn for left turns, right-hand traffic). */
export type GlyphName = 'straight' | 'slight-left' | 'left' | 'sharp-left' | 'uturn-left' | 'fork-left' | 'merge-left' | 'ramp-left'
  | 'roundabout-right' | 'roundabout-slight-right' | 'roundabout-straight' | 'roundabout-slight-left' | 'roundabout-left'
  | 'roundabout-sharp-left' | 'roundabout-uturn' | 'arrive' | 'arrive-left' | 'unknown';
export interface ManeuverGlyph {
  name: GlyphName;
  /** Mirror horizontally: right turns, or clockwise circulation in left-hand traffic. */
  mirror: boolean;
  /** Roundabout exit number shown beside the glyph. */
  exit?: number;
  /** Spoken description of the glyph for TalkBack. */
  label: string;
}

const side = (modifier: ManeuverModifier | undefined): 'left' | 'right' | null =>
  modifier === 'left' || modifier === 'slight left' || modifier === 'sharp left' ? 'left'
    : modifier === 'right' || modifier === 'slight right' || modifier === 'sharp right' ? 'right' : null;
const flip = (modifier: ManeuverModifier): ManeuverModifier => modifier.includes('left')
  ? modifier.replace('left', 'right') as ManeuverModifier : modifier.includes('right') ? modifier.replace('right', 'left') as ManeuverModifier : modifier;

const TURN_TYPES = new Set(['turn', 'continue', 'end of road', 'new name', 'notification', 'use lane', 'exit roundabout', 'exit rotary', 'depart']);
const ROUNDABOUT_TYPES = new Set(['roundabout', 'rotary', 'roundabout turn']);
const unknownGlyph: ManeuverGlyph = { name: 'unknown', mirror: false, label: 'Manovra' };

/**
 * The banner glyph from raw OSRM facts. A missing or unfamiliar type or modifier gives the neutral
 * glyph with the supplied text; a turn direction is never guessed.
 */
export function maneuverGlyph(maneuver: GuidanceManeuver | RoadManeuver | undefined): ManeuverGlyph {
  if (!maneuver) return unknownGlyph;
  const { type, modifier } = maneuver;
  const leftHand = maneuver.drivingSide === 'left';
  if (type === 'arrive') {
    const where = side(modifier);
    return where ? { name: 'arrive-left', mirror: where === 'right', label: `Destinazione a ${where === 'left' ? 'sinistra' : 'destra'}` }
      : { name: 'arrive', mirror: false, label: 'Destinazione' };
  }
  if (ROUNDABOUT_TYPES.has(type)) {
    if (!modifier) return { ...unknownGlyph, ...(maneuver.exit ? { exit: maneuver.exit } : {}), label: 'Rotatoria' };
    // Left-hand traffic circulates clockwise: the mirrored glyph of the mirrored exit direction.
    const seen = leftHand ? flip(modifier) : modifier;
    const name: GlyphName = seen === 'uturn' ? 'roundabout-uturn' : seen === 'straight' ? 'roundabout-straight'
      : (`roundabout-${seen.replace(' ', '-')}` as GlyphName);
    const known: GlyphName[] = ['roundabout-right', 'roundabout-slight-right', 'roundabout-straight', 'roundabout-slight-left', 'roundabout-left', 'roundabout-sharp-left', 'roundabout-uturn'];
    const resolved = known.includes(name) ? name : seen === 'sharp right' ? 'roundabout-right' : 'roundabout-straight';
    return { name: resolved, mirror: leftHand, ...(maneuver.exit ? { exit: maneuver.exit } : {}), label: `Rotatoria${maneuver.exit ? `, uscita ${maneuver.exit}` : ''}` };
  }
  const where = side(modifier);
  const mirror = where === 'right';
  if (type === 'fork') return where ? { name: 'fork-left', mirror, label: `Bivio, tieni la ${where === 'left' ? 'sinistra' : 'destra'}` } : unknownGlyph;
  if (type === 'merge') return where ? { name: 'merge-left', mirror, label: `Immettiti a ${where === 'left' ? 'sinistra' : 'destra'}` }
    : modifier === 'straight' ? { name: 'straight', mirror: false, label: 'Immettiti' } : unknownGlyph;
  if (type === 'on ramp' || type === 'off ramp') return where ? { name: 'ramp-left', mirror, label: `Rampa a ${where === 'left' ? 'sinistra' : 'destra'}` } : unknownGlyph;
  if (!TURN_TYPES.has(type) || !modifier) return unknownGlyph;
  if (modifier === 'straight') return { name: 'straight', mirror: false, label: 'Dritto' };
  if (modifier === 'uturn') return { name: 'uturn-left', mirror: leftHand, label: 'Inversione di marcia' };
  const degree = modifier.startsWith('slight') ? 'slight-left' : modifier.startsWith('sharp') ? 'sharp-left' : 'left';
  const words = { 'slight-left': 'leggermente ', 'sharp-left': 'nettamente ', left: '' }[degree];
  return { name: degree, mirror, label: `Svolta ${words}a ${where === 'left' ? 'sinistra' : 'destra'}` };
}

/**
 * Banner distance: a number and a subordinate unit. Steps of 5 m below 100 m, 10 m below 1 km,
 * then tenths of a kilometre; never more precise than guidance can be.
 */
export function bannerDistance(meters: number): { value: string; unit: string; label: string } {
  if (!Number.isFinite(meters) || meters < 0) return { value: '–', unit: '', label: '' };
  if (meters < 5) return { value: '<5', unit: 'm', label: 'meno di 5 metri' };
  if (meters < 1000) {
    const step = meters < 100 ? 5 : 10;
    const value = Math.max(0, Math.round(meters / step) * step);
    if (value >= 1000) return { value: '1', unit: 'km', label: '1 chilometro' };
    return { value: String(value), unit: 'm', label: `${value} metri` };
  }
  const km = (Math.round(meters / 100) / 10).toFixed(1).replace('.', ',').replace(/,0$/, '');
  return { value: km, unit: 'km', label: km === '1' ? '1 chilometro' : `${km} chilometri` };
}

/** A long prefix such as “Alla fine della strada” can hide the entire
 * instruction. Shorten only maneuvers with explicit OSRM direction facts.
 * The native prompt stays intact for voice, accessibility and details. */
function shortAction({ type, modifier, exit }: GuidanceManeuver) {
  if ((type === 'roundabout' || type === 'rotary') && exit) return `Uscita ${exit}`;
  if (type === 'exit roundabout' || type === 'exit rotary') return 'Esci dalla rotatoria';
  const turn = type === 'turn' || type === 'continue' || type === 'end of road';
  if (turn && modifier === 'uturn') return 'Inversione';
  if (turn && modifier === 'straight') return 'Prosegui dritto';
  const where = side(modifier);
  if (!where) return;
  const direction = where === 'left' ? 'sinistra' : 'destra';
  if (turn) return (modifier?.startsWith('slight') ? 'Piega a ' : 'Svolta a ') + direction;
  if (type === 'fork') return 'Tieni la ' + direction;
  if (type === 'on ramp') return 'Rampa a ' + direction;
  if (type === 'off ramp') return 'Uscita a ' + direction;
  if (type === 'merge') return 'Immettiti a ' + direction;
  if (type === 'arrive') return 'Arrivo a ' + direction;
}

/** Separate the street name without guessing it from the Italian prompt. */
export function maneuverLines(maneuver: GuidanceManeuver | undefined, instruction: string | undefined, compact = false): { primary: string; secondary: string | null } {
  const text = maneuver?.instruction ?? instruction ?? '';
  const name = maneuver?.name || maneuver?.ref;
  const short = compact && maneuver ? shortAction(maneuver) : undefined;
  if (name) {
    const suffix = ` su ${name}`;
    const action = short ?? (text.endsWith(suffix) ? text.slice(0, -suffix.length) : text);
    return { primary: name, secondary: action && action !== name ? action : null };
  }
  return { primary: short ?? text, secondary: null };
}

/** "Poi …" only when the following maneuver comes within about ten seconds of travel. */
export function thenManeuver(snapshot: NavigationSnapshot): GuidanceManeuver | null {
  const mode = snapshot.mode === 'walk' || snapshot.mode === 'bicycle' || snapshot.mode === 'car' ? snapshot.mode as CameraMode : null;
  if (snapshot.status !== 'navigating' || snapshot.locationUsable === false) return null;
  const following = snapshot.followingManeuver;
  if (!mode || !following || !snapshot.upcomingManeuver) return null;
  const speed = Math.max(CAMERA_PROFILES[mode].typicalSpeed, snapshot.location?.speedMps ?? 0);
  return followsClosely(following, speed) ? following : null;
}

const DIRECTIONS = ['nord', 'nord-est', 'est', 'sud-est', 'sud', 'sud-ovest', 'ovest', 'nord-ovest'];

/** Before the first steps, describe the route's direction. The upcoming street can
 * be on the far side of the junction, so it cannot identify the departure street. */
export function walkingDepartureHint(snapshot: NavigationSnapshot, now: number): string | null {
  const { location, routeProgress, upcomingManeuver } = snapshot;
  const geometry = snapshot.route?.geometry;
  if (snapshot.mode !== 'walk' || snapshot.status !== 'navigating' || !liveNavigationPosition(snapshot, now)
    || snapshot.alignment !== 'aligned' || snapshot.walkingAway || snapshot.projectionUncertain
    || !location || !(location.accuracyMeters > 0 && location.accuracyMeters <= 20)
    || (location.speedMps ?? 0) >= CAMERA_PROFILES.walk.courseSpeed
    || routeProgress?.stepIndex !== 0 || routeProgress.traveledMeters > 8 || !upcomingManeuver
    || (snapshot.distanceToManeuverMeters ?? 0) < 40 || thenManeuver(snapshot)
    || !geometry?.[0] || !(distanceMeters(location, geometry[0]) <= 20)) return null;

  // Match the native walking departure check. The first 20 m must hold a
  // consistent direction, without looking through a bend or a maneuver.
  let initial: number | null = null;
  let length = 0;
  for (let i = 1; i < geometry.length && i <= upcomingManeuver.geometryIndex; i++) {
    const a = geometry[i - 1]!, b = geometry[i]!;
    const span = distanceMeters(a, b);
    if (!Number.isFinite(span) || Math.abs(a.longitude - b.longitude) > 180) return null;
    if (span < 0.1) continue;
    const bearing = bearingDegrees(a, b);
    initial ??= bearing;
    if (Math.abs(angleDelta(initial, bearing)) > 20) return null;
    length += span;
    if (length >= 20) return `Partenza verso ${DIRECTIONS[Math.round(initial / 45) % 8]}`;
  }
  return null;
}
