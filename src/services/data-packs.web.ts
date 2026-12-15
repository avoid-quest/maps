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
};

export function readPack<T>(name: DataPack): T {
  return packs[name]() as T;
}
