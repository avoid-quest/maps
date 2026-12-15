import { meta } from '../data/osm-manifest.json';
import { readPack } from './data-packs';

export const OSM_SOURCE = 'OpenStreetMap locale';
export const OSM_CREDIT = `${meta.attribution} · ODbL`;

const objectTypes = [
  { type: 'node', code: 'N' },
  { type: 'way', code: 'W' },
  { type: 'relation', code: 'R' },
] as const;

/** Schema 1 packs OSM ID × 3 plus node/way/relation index. IDs exceed 32 bits. */
export function osmId(ref: number): string {
  return `osm:${objectTypes[ref % 3]!.code}:${Math.floor(ref / 3)}`;
}

function source(ref: number, edited: number, resource: string) {
  return {
    dataset: 'OpenStreetMap', license: meta.licence, provider: 'BBBike',
    record_id: `${objectTypes[ref % 3]!.type}/${Math.floor(ref / 3)}`, resource,
    version: meta.osmTimestamp, update_time: new Date(edited * 1000).toISOString(),
  };
}

/**
 * ref is packed, edited is UTC seconds, resource is the OSM key:value or civic role.
 * A municipality inferred from a boundary retains its own relation ID and edit time.
 * The object comes first so its date stays independent of later boundary edits.
 */
export function osmProvenance(ref: number, edited: number, resource: string, boundary: number | null): Record<string, string>[] {
  const sources = [source(ref, edited, resource)];
  if (boundary !== null) {
    const { boundaries } = readPack<{ boundaries: Record<number, [string, number]> }>('osm-streets');
    const relation = boundaries[boundary];
    if (relation) sources.push(source(boundary * 3 + 2, relation[1], 'boundary:administrative'));
  }
  return sources;
}
