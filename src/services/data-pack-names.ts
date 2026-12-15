import names from '../data/packs.json';

/** The larger bundled datasets. Android ships them as compressed APK assets
 * instead of compiling them into the uncompressed JavaScript bundle. */
export type DataPack = 'places.compact' | 'places.index' | 'osm-civics' | 'osm-civic-checks.index' | 'osm-pois'
  | 'osm-pois.index' | 'osm-streets' | 'osm-streets.index' | 'italian-towns';
export const DATA_PACKS = names as readonly DataPack[];
