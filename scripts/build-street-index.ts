/** Build the offline lookup tables from the ODbL street and civic inputs alone. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';
import { areaRecords, civicGroups, files, meta, streetGroups } from '../src/data/osm-manifest.json';
import { normalize } from '../src/services/geo';
import type { Directory, PackedStreetIndex } from '../src/services/street-index';
import { CIVIC_CELLS_PER_DEGREE } from '../src/services/civic-conflict';
import type { Civic, HouseNumbers } from '../src/services/osm-addresses';
import { cityKey, normalizeAddress, roadTypes, streetWords } from '../src/services/street-index-language';

function build({ streets, areas }: Directory, directorySha256: string): PackedStreetIndex {
  const forms = new Array<string>(streets.length);
  const aliases: number[] = [];
  const buckets = new Map<string, number[]>();
  const cities = new Map<string, string>();
  const givenNames = new Set<string>();
  const localities = new Map<string, number[]>();
  function add(map: Map<string, number[]>, key: string, id: number) {
    const list = map.get(key);
    if (!list) map.set(key, [id]);
    else if (list.at(-1) !== id) list.push(id);
  }
  for (const [row, [name, city, , otherNames]] of streets.entries()) {
    if (city) cities.set(normalize(city), cityKey(city));
    const canonical = streetWords(normalizeAddress(name));
    for (const words of [canonical, ...(otherNames ?? []).map(alias => streetWords(normalizeAddress(alias)))]) {
      const type = roadTypes.has(words[0]!) ? words[0]! : '';
      // Some way segments carry a crossing street as an alias, e.g. Piazza
      // San Giovanni has Via XX Settembre. Never transfer its house numbers.
      if (words !== canonical && canonical[0] !== type) continue;
      if (type === 'via' && words.length >= 2 && canonical.length === words.length + 1 &&
          words.slice(1).every((word, i) => word === canonical[i + 2])) {
        givenNames.add(canonical[1]!);
      }
      const id = words === canonical ? row : forms.length;
      if (words !== canonical) {
        const nickname = words.at(-1) !== canonical.at(-1) && words[1] !== canonical[1];
        aliases.push(nickname ? -(row + 1) : row);
      }
      const tokens = type ? words.slice(1) : words;
      // The first field is always the road type, empty for an untyped road.
      forms[id] = [type, ...tokens].join(' ');
      if (words === canonical && type && tokens.length) add(buckets, type + ':' + tokens[0]![0], id);
      for (const word of tokens) {
        if (word.length >= 2) add(buckets, word.slice(0, 2), id);
        if (word.length >= 4) add(buckets, '$' + word.slice(-2), id);
      }
    }
  }
  for (const [id, [name, tag, otherNames]] of areas.entries()) {
    for (const text of [name, ...(otherNames ?? [])]) {
      const key = normalize(text);
      add(localities, key, id);
      if (tag === 'city' || tag === 'town' || tag === 'village') cities.set(key, cityKey(name));
    }
  }
  for (const city of cities.keys()) givenNames.delete(city);
  return {
    version: 1, meta, directorySha256, forms, aliases,
    buckets: Object.fromEntries([...buckets].map(([key, ids]) => [key, JSON.stringify(ids)])),
    cities: [...cities], givenNames: [...givenNames], areas: [...localities],
  };
}

// The on-device comparison only needs to know if a complete address
// disagrees substantially with a pin. Keep it independent of other sources.
function civicChecks({ streets }: Directory, civics: HouseNumbers) {
  const groups: Record<string, string> = {};
  const cell = (value: number) => Math.round(value * CIVIC_CELLS_PER_DEGREE / 1e6);
  const numberKey = (number: string) => number.toLowerCase().replace(/[ /-]/g, '');
  const strong = (role: number) => civics.types[role] === 'point' || civics.types[role] === 'entrance';
  for (const [street, city, , , group] of streets) {
    if (!city || group === null) continue;
    const rows = JSON.parse(civics.groups[group]!) as Civic[];
    const eligible = new Set(rows.filter(row => strong(row[6])).map(row => numberKey(row[0])));
    const cells = new Map<string, Set<string>>();
    for (const [number, postal, , dx, dy, , role] of rows) {
      const n = numberKey(number);
      if (!eligible.has(n)) continue;
      // Surfaces and POIs can veto a conflict but cannot supply postal evidence.
      const key = [cell(civics.base[0] + dx), cell(civics.base[1] + dy), strong(role) ? postal : null].join(',');
      const numbers = cells.get(key) ?? new Set<string>();
      numbers.add(n);
      cells.set(key, numbers);
    }
    if (!cells.size) continue;
    const key = normalizeAddress(street) + '|' + cityKey(city);
    const block = [...cells].map(([cell, numbers]) => cell + ' ' + [...numbers].join(' ') + ' ').join('|');
    groups[key] = groups[key] ? groups[key] + '|' + block : block;
  }
  return groups;
}

const source = readFileSync(new URL('../src/data/osm-streets.json', import.meta.url));
const digest = createHash('sha256').update(source).digest('hex');
const directory = JSON.parse(source.toString('utf8')) as Directory;
if (digest !== files.find(file => file.name === 'osm-streets.json')?.sha256 ||
    directory.meta.sourceSha256 !== meta.sourceSha256 || directory.meta.schema !== 1 ||
    directory.streets.length !== streetGroups || directory.areas.length !== areaRecords) {
  throw new Error('Street directory does not match the OSM manifest.');
}
const civicSource = readFileSync(new URL('../src/data/osm-civics.json', import.meta.url));
const civicsSha256 = createHash('sha256').update(civicSource).digest('hex');
const civics = JSON.parse(civicSource.toString('utf8')) as HouseNumbers;
if (civicsSha256 !== files.find(file => file.name === 'osm-civics.json')?.sha256 ||
    civics.meta.sourceSha256 !== meta.sourceSha256 || civics.meta.schema !== 1 ||
    civics.groups.length !== civicGroups) {
  throw new Error('House numbers do not match the OSM manifest.');
}

const check = process.argv[2] === '--check';
if (process.argv.length !== (check ? 3 : 2)) throw new Error('Usage: bun scripts/build-street-index.ts [--check]');
function emit(name: string, data: unknown) {
  const output = new URL('../src/data/' + name, import.meta.url);
  const generated = JSON.stringify(data) + '\n';
  if (!check) writeFileSync(output, generated);
  else if (readFileSync(output, 'utf8') !== generated) throw new Error('Regenerate ' + name + ' with bun scripts/build-street-index.ts');
}

emit('osm-streets.index.json', build(directory, digest));
emit('osm-civic-checks.index.json', {
  version: 1, meta, streetsSha256: digest, civicsSha256, groups: civicChecks(directory, civics),
});
