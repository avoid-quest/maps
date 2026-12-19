import names from '../data/packs.json';

/** The larger bundled datasets. Android ships them as compressed APK assets
 * instead of compiling them into the uncompressed JavaScript bundle. */
export type DataPack = 'places.compact' | 'places.index' | 'osm-civics' | 'osm-civic-checks.index' | 'osm-pois'
  | 'osm-pois.index' | 'osm-streets' | 'osm-streets.index' | 'italian-towns' | 'osm-surveillance' | 'ztl-gates' | 'transit-stops';
export const DATA_PACKS = names as readonly DataPack[];
/**
 * Packs the phone can refresh for itself (src/services/data-updates.ts). The bundled copy is the
 * first-launch and offline seed; a validated newer copy in app storage is read instead.
 */
export const REFRESHABLE_PACKS = ['osm-surveillance', 'ztl-gates', 'transit-stops'] as const satisfies readonly DataPack[];
