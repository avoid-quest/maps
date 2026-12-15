import { meta as snapshot, areaRecords, files, streetGroups } from '../data/osm-manifest.json';

type Way = [id: number, x: number, y: number, edited: number, highway: string, boundary: number | null];
export type Street = [name: string, city: string | null, way: Way | null, aliases: string[] | null, group: number | null];
export type Area = [name: string, tag: string, aliases: string[] | null, id: number, x: number, y: number,
  edited: number, city: string | null, boundary: number | null];
export interface Directory {
  meta: typeof snapshot;
  streets: Street[];
  areas: Area[];
}

/** Form IDs start with the source street rows in order. Additional spellings
 * point back to their own row. A negative reference -(row + 1) is a nickname
 * and cannot supply house numbers. Buckets are JSON lists of form IDs. */
export interface PackedStreetIndex {
  version: 1;
  meta: typeof snapshot;
  directorySha256: string;
  forms: string[];
  aliases: number[];
  buckets: Record<string, string>;
  cities: [string, string][];
  givenNames: string[];
  areas: [string, number[]][];
}

export interface StreetForm { row: Street; type: string; words: string[]; nickname: boolean }
export type StreetIndex = ReturnType<typeof readStreetIndex>;
// Buckets range from one form to over a thousand. Bound the total retained
// spellings rather than reserving a fixed number of equally weighted buckets.
const MAX_CACHED_FORMS = 8192;

/** Load source rows and the small lookup tables. Split only spellings that
 * belong to a requested bucket, retaining recent ones across keystrokes. */
export function readStreetIndex(directory: Directory, packed: PackedStreetIndex) {
  const { streets, areas, meta } = directory;
  if (meta.schema !== 1 || meta.sourceSha256 !== snapshot.sourceSha256 ||
      streets.length !== streetGroups || areas.length !== areaRecords ||
      packed.version !== 1 || packed.meta.sourceSha256 !== snapshot.sourceSha256 ||
      !packed.directorySha256 || packed.directorySha256 !== files.find(file => file.name === 'osm-streets.json')?.sha256 ||
      packed.forms.length !== streets.length + packed.aliases.length) {
    throw new Error('Dati delle strade non compatibili.');
  }
  const recent = new Map<string, StreetForm[]>();
  let cached = 0;
  const bucket = (key: string) => {
    const previous = recent.get(key);
    if (previous) return previous;
    if (!Object.hasOwn(packed.buckets, key)) return;
    const ids = JSON.parse(packed.buckets[key]!) as number[];
    const forms = ids.map(id => {
      const ref = id < streets.length ? id : packed.aliases[id - streets.length]!;
      const row = streets[ref < 0 ? -ref - 1 : ref]!;
      const words = packed.forms[id]!.split(' ');
      const type = words.shift()!;
      return { row, type, words, nickname: ref < 0 };
    });
    recent.set(key, forms);
    cached += forms.length;
    while (cached > MAX_CACHED_FORMS) {
      const [oldest, entries] = recent.entries().next().value!;
      recent.delete(oldest);
      cached -= entries.length;
    }
    return forms;
  };
  return {
    bucket, bounds: meta.bounds, cities: new Map(packed.cities), givenNames: new Set(packed.givenNames),
    areas: new Map(packed.areas.map(([name, ids]) => [name, ids.map(id => areas[id]!)] as const)),
  };
}
