import type { DataPack } from './data-pack-names';

// The browser preview has no APK assets: Metro bundles the files for web only.
const packs: Record<DataPack, () => unknown> = {
  'places.compact': () => require('../data/places.compact.json'),
  'places.index': () => require('../data/places.index.json'),
  'osm-civics': () => require('../data/osm-civics.json'),
  'osm-civic-checks.index': () => require('../data/osm-civic-checks.index.json'),
  'osm-pois': () => require('../data/osm-pois.json'),
  'osm-pois.index': () => require('../data/osm-pois.index.json'),
  'osm-streets': () => require('../data/osm-streets.json'),
  'osm-streets.index': () => require('../data/osm-streets.index.json'),
  'italian-towns': () => require('../data/italian-towns.json'),
  'osm-surveillance': () => require('../data/osm-surveillance.json'),
  'ztl-gates': () => require('../data/ztl-gates.json'),
  'transit-stops': () => require('../data/transit-stops.json'),
};

const refreshed = new Map<DataPack, unknown>();
let revision = 0;

export const preloadPack = (): Promise<void> => Promise.resolve();

export function readPack<T>(name: DataPack): T {
  return (refreshed.get(name) ?? packs[name]()) as T;
}

export function peekPack<T>(name: DataPack): T | undefined {
  return refreshed.get(name) as T | undefined;
}

/** The browser preview keeps a refreshed copy for the session only. */
export function storePack(name: DataPack, value: unknown): Promise<void> {
  refreshed.set(name, value);
  revision++;
  return Promise.resolve();
}
export function discardStoredPacks(names: readonly DataPack[]): void {
  for (const name of names) refreshed.delete(name);
  revision++;
}
export const packRevision = () => revision;
