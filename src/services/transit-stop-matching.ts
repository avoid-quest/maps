import type { RouteStop, Stop } from '../domain/types';
import { validCoordinate } from './geo';
import { isMatoId } from './mato-transit';

type Platform = Pick<Stop, 'id' | 'code' | 'coordinate'>;

/** The same boarding point, including its published position. */
export function samePlatform(a: Platform, b: Platform) {
  return a.id === b.id && a.code === b.code &&
    a.coordinate.latitude === b.coordinate.latitude && a.coordinate.longitude === b.coordinate.longitude;
}

/**
 * A planner stop is a MATO stop: its `mato:<feed>:<id>` identity opens that stop's MATO board.
 * The board itself confirms the stop; nothing is matched by name or proximity.
 */
export function matchJourneyStop(routeStop: RouteStop | undefined, line?: string): Stop | null {
  const id = /^mato:([A-Za-z0-9]{1,16}:[A-Za-z0-9_.-]{1,64})$/.exec(routeStop?.id ?? '')?.[1];
  // JavaScript's $ also matches before a final newline; require the whole supplied ID.
  if (!routeStop || !id || `mato:${id}` !== routeStop.id || !isMatoId(id)) return null;
  const coordinate = routeStop.coordinate;
  if (!coordinate || !validCoordinate(coordinate) || !routeStop.name.trim()) return null;
  const local = id.slice(id.indexOf(':') + 1);
  const supplied = routeStop.code;
  // A supplied code must be exact, and a GTT stop's ID is its public code.
  if (supplied !== undefined && (!/^[A-Za-z0-9._-]{1,16}$/.test(supplied) || (id.startsWith('gtt:') && supplied !== local))) return null;
  const code = supplied ?? (id.startsWith('gtt:') && /^\d{1,8}$/.test(local) ? local : '');
  const name = line?.trim();
  return { id, code, name: routeStop.name, coordinate: { ...coordinate }, lines: name && name.length <= 32 ? [name] : [] };
}
