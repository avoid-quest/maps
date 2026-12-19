import type { Coordinate, Stop } from '../domain/types';
import { packRevision, readPack } from './data-packs';
import { distanceMeters } from './geo';
import type { StopListPackage } from './stop-list-build';

/**
 * The stop list kept on the device (pack `transit-stops`). Nearby stops, a typed stop code and
 * stop names are answered from it, so none of them makes a request or tells MATO where the map is.
 * Only a board, a line, or a code the list does not know still asks MATO.
 */
interface Index { revision: number; stops: Stop[]; byId: Map<string, Stop>; grid: Map<number, Stop[]>; retrievedAt: string }
let index: Index | undefined;

/** ~2.2 km × 1.5 km cells in Piedmont: keeps nearby and map-window lookups off a full scan. */
const GRID_SCALE = 50;
const GRID_MAX_RADIUS_METERS = 10_000;
const cellKey = (latCell: number, lonCell: number) => (latCell + 10_000) * 100_000 + (lonCell + 10_000);

function load(): Index {
  const revision = packRevision();
  if (index?.revision === revision) return index;
  const pack = readPack<StopListPackage>('transit-stops');
  const stops: Stop[] = new Array(pack.stops.length);
  const byId = new Map<string, Stop>();
  const grid = new Map<number, Stop[]>();
  for (let i = 0; i < pack.stops.length; i++) {
    const [id, code, name, x, y, mode, lines] = pack.stops[i]!;
    const latitude = y / 1e6, longitude = x / 1e6;
    const stop: Stop = { id, code, name, coordinate: { latitude, longitude }, lines, ...(mode ? { mode } : {}) };
    stops[i] = stop;
    byId.set(id, stop);
    const key = cellKey(Math.floor(latitude * GRID_SCALE), Math.floor(longitude * GRID_SCALE));
    let bucket = grid.get(key);
    if (!bucket) grid.set(key, bucket = []);
    bucket.push(stop);
  }
  index = { revision, stops, byId, grid, retrievedAt: pack.retrievedAt };
  return index;
}

/** Stops within a straight-line distance of a point, nearest first unless `sorted` is false. */
export function stopsAround(center: Coordinate, radiusMeters: number, limit = Infinity, sorted = true): Stop[] {
  const { stops, grid } = load();
  const north = radiusMeters / 111_000, east = north / Math.max(0.1, Math.cos(center.latitude * Math.PI / 180));
  const needsSort = sorted || limit < Infinity;
  const unsorted: Stop[] = [];
  const found: { stop: Stop; meters: number }[] = [];
  const visit = (bucket: readonly Stop[]) => {
    for (let i = 0; i < bucket.length; i++) {
      const stop = bucket[i]!;
      const { latitude, longitude } = stop.coordinate;
      if (Math.abs(latitude - center.latitude) > north || Math.abs(longitude - center.longitude) > east) continue;
      const meters = distanceMeters(center, stop.coordinate);
      if (meters > radiusMeters) continue;
      if (needsSort) found.push({ stop, meters });
      else unsorted.push(stop);
    }
  };
  if (radiusMeters <= GRID_MAX_RADIUS_METERS) {
    const minLat = Math.floor((center.latitude - north) * GRID_SCALE);
    const maxLat = Math.floor((center.latitude + north) * GRID_SCALE);
    const minLon = Math.floor((center.longitude - east) * GRID_SCALE);
    const maxLon = Math.floor((center.longitude + east) * GRID_SCALE);
    for (let lat = minLat; lat <= maxLat; lat++) {
      for (let lon = minLon; lon <= maxLon; lon++) {
        const bucket = grid.get(cellKey(lat, lon));
        if (bucket) visit(bucket);
      }
    }
  } else visit(stops);
  if (!needsSort) return unsorted;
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
