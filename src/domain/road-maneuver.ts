import type { ManeuverModifier } from './navigation';

/** Directional facts are optional for older saved plans and unfamiliar OSRM instructions. */
export interface RoadManeuver {
  type: string;
  modifier?: ManeuverModifier;
  exit?: number;
  drivingSide?: 'left' | 'right';
}
const MODIFIERS: readonly ManeuverModifier[] = [
  'uturn', 'sharp right', 'right', 'slight right', 'straight', 'slight left', 'left', 'sharp left',
];

export function roadManeuver(type: string, modifier?: string, exit?: number, side?: string): RoadManeuver {
  const maneuver: RoadManeuver = { type };
  const known = MODIFIERS.find(value => value === modifier);
  if (known) maneuver.modifier = known;
  if (exit !== undefined && Number.isInteger(exit) && exit > 0) maneuver.exit = exit;
  if (side === 'left' || side === 'right') maneuver.drivingSide = side;
  return maneuver;
}

const DIRECTIONS: Record<ManeuverModifier, string> = {
  left: 'a sinistra', right: 'a destra', 'slight left': 'leggermente a sinistra', 'slight right': 'leggermente a destra',
  'sharp left': 'nettamente a sinistra', 'sharp right': 'nettamente a destra', straight: 'dritto', uturn: 'inversione di marcia',
};

export function roadInstruction({ type, modifier, exit }: RoadManeuver, name: string) {
  const direction = modifier ? DIRECTIONS[modifier] : '';
  const road = name.trim() ? ` su ${name.trim()}` : '';
  if (type === 'depart') return `Parti${road}`;
  if (type === 'arrive') return 'Arrivo a destinazione';
  if (type === 'rotary' || type === 'roundabout' || type === 'roundabout turn') {
    return exit ? `Alla rotatoria prendi l’uscita ${exit}${road}` : `Alla rotatoria prosegui${road}`;
  }
  if (modifier === 'uturn') return `Fai inversione di marcia${road}`;
  const side = modifier?.endsWith('left') ? 'sinistra' : modifier?.endsWith('right') ? 'destra' : null;
  if (type === 'fork' && side) return `Al bivio tieni la ${side}${road}`;
  if (type === 'on ramp' || type === 'off ramp') return `Prendi la rampa${side ? ' a ' + side : ''}${road}`;
  if (type === 'merge') return `Immettiti${side ? ' a ' + side : ''}${road}`;
  const verb = (type === 'turn' || type === 'end of road') && side ? 'Svolta' : 'Prosegui';
  return `${verb}${direction ? ' ' + direction : ''}${road}`;
}
