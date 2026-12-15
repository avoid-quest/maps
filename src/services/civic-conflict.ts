import { files, meta } from '../data/osm-manifest.json';
import type { Coordinate } from '../domain/types';
import { distanceMeters } from './geo';
import { cityKey } from './street-index-language';
import { readPack } from './data-packs';

// The grid is a conservative test of disagreement, never a source of
// navigable points. Half a cell's diagonal is at most 40 m on Earth.
export const CIVIC_CELLS_PER_DEGREE = 2000;
const ROUNDING_MARGIN_METERS = 40;
const CONFLICT_METERS = 1000;

interface CivicIndex {
  meta: typeof meta;
  version: 1;
  streetsSha256: string;
  civicsSha256: string;
  groups: Record<string, string>;
}

let index: CivicIndex | undefined;
function readGroups() {
  if (!index) {
    const data = readPack<CivicIndex>('osm-civic-checks.index');
    if (data.version !== 1 || data.meta.sourceSha256 !== meta.sourceSha256 ||
        data.streetsSha256 !== files.find(file => file.name === 'osm-streets.json')?.sha256 ||
        data.civicsSha256 !== files.find(file => file.name === 'osm-civics.json')?.sha256) {
      throw new Error('Dati di controllo dei civici non compatibili.');
    }
    index = data;
  }
  return index.groups;
}

/** An exact street, municipality, civic and any supplied postcode must
 * match. Any closer same-number record vetoes the conflict. */
export function civicConflict(address: string, point: Coordinate) {
  const match = /^(.+) ([1-9]\d{0,3}[a-z]*) (?:([1-9]\d{4}) )?([a-z ]+)$/.exec(address);
  if (!match) return false;
  const [, street, number, postcode, town] = match;
  const group = readGroups()[street + '|' + cityKey(town!)];
  if (!group) return false;
  // Each cell is "longitude,latitude,postcode 1 1a 3 |…". Searching for
  // a complete token skips decoding every other civic on a long street.
  const key = ' ' + number + ' ';
  let confirmed = false;
  for (let at = group.indexOf(key); at >= 0; at = group.indexOf(key, at + 1)) {
    const start = group.lastIndexOf('|', at) + 1;
    const [x, y, postal] = group.slice(start, group.indexOf(' ', start)).split(',');
    const cell = { longitude: Number(x) / CIVIC_CELLS_PER_DEGREE, latitude: Number(y) / CIVIC_CELLS_PER_DEGREE };
    if (distanceMeters(point, cell) <= CONFLICT_METERS + ROUNDING_MARGIN_METERS) return false;
    if (!postcode || postcode === postal) confirmed = true;
  }
  return confirmed;
}
