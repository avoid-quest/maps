import { DEFAULT_LAYERS, layerChoices, MAP_LAYERS, type LayerChoices } from './layer-preferences';
import type { SavedPlace } from './pin-names';

const BACKUP_FORMAT = 'avoid-maps-backup';
const BACKUP_VERSION = 1;
/** Twelve journeys of half a megabyte each are the largest part; anything bigger is not this app's file. */
export const MAX_BACKUP_BYTES = 8 * 1024 * 1024;

/** The stores a backup reads and restores through, each with its own validation. */
export interface BackupSources {
  places: { load(): Promise<SavedPlace[]>; add(rows: readonly unknown[]): Promise<SavedPlace[]> };
  travel: {
    /** Throws while the saved stops or journeys cannot be read: a copy must never pass for complete without them. */
    exportAll(): { stops: unknown[]; journeys: string[] };
    importAll(input: { stops?: unknown; journeys?: unknown }): Promise<{ stops: number; journeys: number; failed: boolean }>;
  };
  layers: { current(): LayerChoices | null; replace(layers: LayerChoices): Promise<boolean> };
}
export interface BackupCounts { places: number; stops: number; journeys: number }
export interface BackupImport extends BackupCounts {
  /** Places already saved that gained a note, a list or a role from the file. */
  updated: number;
  layers: boolean;
  /** Part of the file could not be stored; what is reported as added was stored. */
  incomplete: boolean;
}
export type BackupFailure = 'unreadable' | 'unsupported' | 'too-large' | 'storage';
export class BackupError extends Error {
  constructor(readonly reason: BackupFailure) { super(reason); }
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const written = (place: SavedPlace) => JSON.stringify([place.pinName, place.role, place.note, place.list]);

/**
 * A copy of what the user saved, as one readable JSON file they keep wherever they choose. The app
 * has no account and stays out of Android's backups, so this file is the only way to move saved
 * places to another phone. It holds home, work, notes and coordinates in plain text: the interface
 * says so before writing it. A restore only adds: it never removes or overwrites what is on the device.
 */
export function createBackup(sources: BackupSources, now: () => Date = () => new Date()) {
  return {
    async exportText(): Promise<{ text: string; counts: BackupCounts }> {
      let places: SavedPlace[];
      try { places = await sources.places.load(); } catch { throw new BackupError('storage'); }
      let travel: ReturnType<BackupSources['travel']['exportAll']>;
      try { travel = sources.travel.exportAll(); } catch { throw new BackupError('storage'); }
      const layers = sources.layers.current();
      const text = JSON.stringify({
        format: BACKUP_FORMAT, version: BACKUP_VERSION, createdAt: now().toISOString(),
        // The catalogue check flag and search distance describe this session, not the place.
        places: places.map(({ savedSnapshot: _checked, distanceMeters: _distance, ...place }) => place),
        stops: travel.stops, journeys: travel.journeys, ...(layers ? { layers } : {}),
      }, null, 1);
      return { text, counts: { places: places.length, stops: travel.stops.length, journeys: travel.journeys.length } };
    },
    async importText(text: string): Promise<BackupImport> {
      if (typeof text !== 'string' || text.length > MAX_BACKUP_BYTES) throw new BackupError('too-large');
      let file: unknown;
      try { file = JSON.parse(text); } catch { throw new BackupError('unreadable'); }
      if (!record(file) || file.format !== BACKUP_FORMAT) throw new BackupError('unreadable');
      if (file.version !== BACKUP_VERSION) throw new BackupError('unsupported');
      let before: SavedPlace[], after: SavedPlace[];
      try {
        before = await sources.places.load();
        after = Array.isArray(file.places) && file.places.length ? await sources.places.add(file.places) : before;
      } catch { throw new BackupError('storage'); }
      const known = new Map(before.map(place => [place.id, written(place)]));
      const travel = await sources.travel.importAll({ stops: file.stops, journeys: file.journeys });
      // Layer choices come back only on a phone still showing the defaults: a restore never changes a choice made here.
      const current = sources.layers.current();
      const untouched = !!current && MAP_LAYERS.every(id => current[id] === DEFAULT_LAYERS[id]);
      const read = untouched ? layerChoices(file.layers) : undefined;
      // Parcheggi asks a server while it is on: a file never switches it on, only the user does.
      const choices = read && { ...read, parking: false };
      const layers = choices && MAP_LAYERS.some(id => choices[id] !== DEFAULT_LAYERS[id]) ? choices : undefined;
      const layersStored = layers ? await sources.layers.replace(layers) : false;
      // A row of the file that is not among the saved places afterwards was damaged and left out.
      const stored = new Set(after.map(place => place.id));
      const damaged = (Array.isArray(file.places) && file.places.some(row => !record(row) || typeof row.id !== 'string' || !stored.has(row.id)))
        || (untouched && file.layers !== undefined && !choices);
      return {
        places: after.filter(place => !known.has(place.id)).length,
        updated: after.filter(place => known.has(place.id) && known.get(place.id) !== written(place)).length,
        stops: travel.stops, journeys: travel.journeys, layers: layersStored,
        incomplete: travel.failed || damaged || (!!layers && !layersStored),
      };
    },
  };
}

/** `avoid-maps-2026-12-19.json`: named for the day in Turin. Android numbers a second copy saved to the same folder. */
export function backupFileName(at: Date = new Date()) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  return `avoid-maps-${day}.json`;
}
