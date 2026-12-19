import type { Coordinate, Stop } from '../domain/types';
import { packRevision, readPack } from './data-packs';
import { distanceMeters } from './geo';
import type { StopListPackage } from './stop-list-build';

/**
 * The stop list kept on the device (pack `transit-stops`). Nearby stops, a typed stop code and
 * stop names are answered from it, so none of them makes a request or tells MATO where the map is.
 * Only a board, a line, or a code the list does not know still asks MATO.
 */
interface Index { revision: number; stops: Stop[]; byId: Map<string, Stop>; retrievedAt: string }
let index: Index | undefined;

function load(): Index {
  const revision = packRevision();
  if (index?.revision === revision) return index;
  const pack = readPack<StopListPackage>('transit-stops');
  const stops = pack.stops.map(([id, code, name, x, y, mode, lines]): Stop =>
    ({ id, code, name, coordinate: { latitude: y / 1e6, longitude: x / 1e6 }, lines, ...(mode ? { mode } : {}) }));
  index = { revision, stops, byId: new Map(stops.map(stop => [stop.id, stop])), retrievedAt: pack.retrievedAt };
  return index;
}

/** Stops within a straight-line distance of a point, nearest first. */
export function stopsAround(center: Coordinate, radiusMeters: number, limit = Infinity): Stop[] {
  const north = radiusMeters / 111_000, east = north / Math.max(0.1, Math.cos(center.latitude * Math.PI / 180));
  const found: { stop: Stop; meters: number }[] = [];
  for (const stop of load().stops) {
    const { latitude, longitude } = stop.coordinate;
    if (Math.abs(latitude - center.latitude) > north || Math.abs(longitude - center.longitude) > east) continue;
    const meters = distanceMeters(center, stop.coordinate);
    if (meters <= radiusMeters) found.push({ stop, meters });
  }
  return found.sort((a, b) => a.meters - b.meters || (a.stop.id < b.stop.id ? -1 : 1)).slice(0, limit).map(item => item.stop);
}

/** Every listed stop, for the map layer. */
export const listedStops = (): readonly Stop[] => load().stops;
export const listedStop = (id: string): Stop | null => load().byId.get(id) ?? null;

/** A GTT stop by the public code printed at the stop, when the list on the device knows it. */
export function stopByCode(code: string): Stop | null {
  return /^\d{1,6}$/.test(code) ? load().byId.get(`gtt:${code}`) ?? null : null;
}

/** The day the list in use was fetched, as shown beside it ("19/12/2026"). */
export const stopListDay = () => load().retrievedAt.split('-').reverse().join('/');
