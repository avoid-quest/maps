import { Directory, File, Paths } from 'expo-file-system';
import { deleteAsync, makeDirectoryAsync, moveAsync, writeAsStringAsync } from 'expo-file-system/legacy';
import { REFRESHABLE_PACKS, type DataPack } from './data-pack-names';
import { checkAbort } from './network';

const cache = new Map<DataPack, unknown>();
const rawText = new Map<DataPack, { text: string; refreshed: boolean }>();
const pendingReads = new Map<DataPack, Promise<void>>();
let revision = 0;
const folder = () => new Directory(Paths.document, 'avoid-data');
const refreshed = (name: DataPack) => new File(folder(), `${name}.json`);
const bundled = (name: DataPack) => new File(`asset:///avoid-data/${name}.json`);
const isRefreshable = (name: DataPack) => (REFRESHABLE_PACKS as readonly DataPack[]).includes(name);

function stageRaw(name: DataPack, entry: { text: string; refreshed: boolean }) {
  if (cache.has(name)) return;
  rawText.delete(name);
  rawText.set(name, entry);
  // Keep speculative preloads bounded so an unused pack never stays in memory as raw text.
  while (rawText.size > 2) rawText.delete(rawText.keys().next().value!);
}

/**
 * Reads a dataset's JSON text off the JS thread (Expo's async File.text() runs on a native
 * coroutine dispatcher) so the subsequent `readPack` only parses it. Safe to call speculatively.
 */
export function preloadPack(name: DataPack): Promise<void> {
  if (cache.has(name) || rawText.has(name)) return Promise.resolve();
  let task = pendingReads.get(name);
  if (task) return task;
  task = (async () => {
    if (isRefreshable(name)) {
      try {
        const copy = refreshed(name);
        if (copy.exists) {
          stageRaw(name, { text: await copy.text(), refreshed: true });
          return;
        }
      } catch { /* fall through to the bundled copy */ }
    }
    try {
      stageRaw(name, { text: await bundled(name).text(), refreshed: false });
    } catch { /* a real read failure will surface synchronously on readPack */ }
  })().finally(() => { pendingReads.delete(name); });
  pendingReads.set(name, task);
  return task;
}

function load(name: DataPack): unknown {
  const staged = rawText.get(name);
  if (staged !== undefined) {
    rawText.delete(name);
    try { return JSON.parse(staged.text); } catch (error) {
      if (!staged.refreshed) throw error;
      // A refreshed copy cut short on disk falls back to the bundled APK asset.
    }
  }
  if (isRefreshable(name)) {
    // A copy cut short by a full disk or a killed process must never hide the bundled one.
    try {
      const copy = refreshed(name);
      if (copy.exists) return JSON.parse(copy.textSync());
    } catch { /* fall through to the bundled copy */ }
  }
  return JSON.parse(bundled(name).textSync());
}

/** Reads a dataset once, on first use: a refreshed copy from app storage when there is one, otherwise the APK's compressed asset (plugins/withDataPacks.js). */
export function readPack<T>(name: DataPack): T {
  if (!cache.has(name)) cache.set(name, load(name));
  return cache.get(name) as T;
}

/** Returns an already-parsed pack without triggering any disk or asset read. */
export function peekPack<T>(name: DataPack): T | undefined {
  return cache.get(name) as T | undefined;
}

/**
 * Keeps a refreshed copy in app storage, which Android's backups never include, and uses it from
 * now on. Writes off the JS thread to a temporary file and atomically renames it into place, so a
 * killed process or full disk can never leave a truncated file hiding the previous copy. The rename
 * is the point of no return: cancelled before it, the copy in use stays and the call rejects.
 */
export async function storePack(name: DataPack, value: unknown, signal?: AbortSignal): Promise<void> {
  const serialized = JSON.stringify(value);
  const directory = folder();
  await makeDirectoryAsync(directory.uri, { intermediates: true });
  const target = refreshed(name);
  const temp = new File(directory, `${name}.json.tmp`);
  try {
    await writeAsStringAsync(temp.uri, serialized);
    checkAbort(signal);
    await moveAsync({ from: temp.uri, to: target.uri });
  } catch (error) {
    await deleteAsync(temp.uri, { idempotent: true }).catch(() => undefined);
    throw error;
  }
  rawText.delete(name);
  cache.set(name, value);
  revision++;
}

/** Back to the bundled copies, as after installing a newer app whose seed may be the fresher one. */
export function discardStoredPacks(names: readonly DataPack[]): void {
  for (const name of names) {
    cache.delete(name);
    rawText.delete(name);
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
