import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DataPack } from './data-pack-names';

const cache = new Map<DataPack, unknown>();
const rawText = new Map<DataPack, string>();
const pendingReads = new Map<DataPack, Promise<void>>();
let revision = 0;
const packPath = (name: DataPack) => join(__dirname, '../data', `${name}.json`);

/** Reads a dataset's JSON text asynchronously so `readPack` only parses it. */
export function preloadPack(name: DataPack): Promise<void> {
  if (cache.has(name) || rawText.has(name)) return Promise.resolve();
  let task = pendingReads.get(name);
  if (task) return task;
  task = readFile(packPath(name), 'utf8').then(text => {
    if (cache.has(name)) return;
    rawText.delete(name);
    rawText.set(name, text);
    while (rawText.size > 2) rawText.delete(rawText.keys().next().value!);
  }, () => undefined).finally(() => { pendingReads.delete(name); });
  pendingReads.set(name, task);
  return task;
}

/** Reads a dataset once, on first use. Host tools and tests read the checked-in file. */
export function readPack<T>(name: DataPack): T {
  if (!cache.has(name)) {
    const staged = rawText.get(name);
    if (staged !== undefined) {
      rawText.delete(name);
      cache.set(name, JSON.parse(staged));
    } else cache.set(name, JSON.parse(readFileSync(packPath(name), 'utf8')));
  }
  return cache.get(name) as T;
}

/** Returns an already-parsed pack without reading from disk. */
export function peekPack<T>(name: DataPack): T | undefined {
  return cache.get(name) as T | undefined;
}

/** A refreshed copy replaces the bundled one. Host tools and tests keep it in memory only. */
export function storePack(name: DataPack, value: unknown): Promise<void> {
  rawText.delete(name);
  cache.set(name, value);
  revision++;
  return Promise.resolve();
}
/** Back to the bundled copies, as after installing a newer app. */
export function discardStoredPacks(names: readonly DataPack[]): void {
  for (const name of names) {
    cache.delete(name);
    rawText.delete(name);
  }
  revision++;
}
/** Changes whenever a pack is replaced, so views built from one can rebuild. */
export const packRevision = () => revision;

/** Which datasets this process has read, for tests that check lazy loading. */
export const loadedPacks = (): DataPack[] => [...cache.keys()];
