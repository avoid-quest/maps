import { Directory, File, Paths } from 'expo-file-system';
import { REFRESHABLE_PACKS, type DataPack } from './data-pack-names';

const cache = new Map<DataPack, unknown>();
let revision = 0;
const folder = () => new Directory(Paths.document, 'avoid-data');
const refreshed = (name: DataPack) => new File(folder(), `${name}.json`);

function load(name: DataPack): unknown {
  if ((REFRESHABLE_PACKS as readonly DataPack[]).includes(name)) {
    // A copy cut short by a full disk or a killed process must never hide the bundled one.
    try {
      const copy = refreshed(name);
      if (copy.exists) return JSON.parse(copy.textSync());
    } catch { /* fall through to the bundled copy */ }
  }
  return JSON.parse(new File(`asset:///avoid-data/${name}.json`).textSync());
}

/** Reads a dataset once, on first use: a refreshed copy from app storage when there is one, otherwise the APK's compressed asset (plugins/withDataPacks.js). */
export function readPack<T>(name: DataPack): T {
  if (!cache.has(name)) cache.set(name, load(name));
  return cache.get(name) as T;
}

/**
 * Keeps a refreshed copy in app storage, which Android's backups never include, and uses it from
 * now on. The caller validates it first. A copy that cannot be written is not put in use either:
 * what the app shows now is what it will show after a restart.
 */
export function storePack(name: DataPack, value: unknown): void {
  const directory = folder();
  if (!directory.exists) directory.create({ intermediates: true });
  const file = refreshed(name);
  if (!file.exists) file.create();
  file.write(JSON.stringify(value));
  cache.set(name, value);
  revision++;
}

/** Back to the bundled copies, as after installing a newer app whose seed may be the fresher one. */
export function discardStoredPacks(names: readonly DataPack[]): void {
  for (const name of names) {
    cache.delete(name);
    try {
      const file = refreshed(name);
      if (file.exists) file.delete();
    } catch { /* an unreadable copy is ignored on the next read anyway */ }
  }
  revision++;
}

/** Changes whenever a pack is replaced, so views built from one can rebuild. */
export const packRevision = () => revision;

export const loadedPacks = (): DataPack[] => [...cache.keys()];
