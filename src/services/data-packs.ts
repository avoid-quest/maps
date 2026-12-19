import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DataPack } from './data-pack-names';

const cache = new Map<DataPack, unknown>();
let revision = 0;

/** Reads a dataset once, on first use. Host tools and tests read the checked-in file. */
export function readPack<T>(name: DataPack): T {
  if (!cache.has(name)) cache.set(name, JSON.parse(readFileSync(join(__dirname, '../data', `${name}.json`), 'utf8')));
  return cache.get(name) as T;
}

/** A refreshed copy replaces the bundled one. Host tools and tests keep it in memory only. */
export function storePack(name: DataPack, value: unknown): void {
  cache.set(name, value);
  revision++;
}
/** Back to the bundled copies, as after installing a newer app. */
export function discardStoredPacks(names: readonly DataPack[]): void {
  for (const name of names) cache.delete(name);
  revision++;
}
/** Changes whenever a pack is replaced, so views built from one can rebuild. */
export const packRevision = () => revision;

/** Which datasets this process has read, for tests that check lazy loading. */
export const loadedPacks = (): DataPack[] => [...cache.keys()];
