import { File } from 'expo-file-system';
import type { DataPack } from './data-pack-names';

const cache = new Map<DataPack, unknown>();

/** Reads a dataset once, on first use, from the APK's compressed assets (plugins/withDataPacks.js). */
export function readPack<T>(name: DataPack): T {
  if (!cache.has(name)) cache.set(name, JSON.parse(new File(`asset:///avoid-data/${name}.json`).textSync()));
  return cache.get(name) as T;
}
