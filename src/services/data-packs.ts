import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DataPack } from './data-pack-names';

const cache = new Map<DataPack, unknown>();

/** Reads a dataset once, on first use. Host tools and tests read the checked-in file. */
export function readPack<T>(name: DataPack): T {
  if (!cache.has(name)) cache.set(name, JSON.parse(readFileSync(join(__dirname, '../data', `${name}.json`), 'utf8')));
  return cache.get(name) as T;
}

/** Which datasets this process has read, for tests that check lazy loading. */
export const loadedPacks = (): DataPack[] => [...cache.keys()];
