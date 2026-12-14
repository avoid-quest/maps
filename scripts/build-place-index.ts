/** Build two independent indexes. Cross-source matches are evaluated only on the device. */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';
import { places } from '../src/data/manifest.json';
import { files, meta } from '../src/data/osm-manifest.json';
import { createPlaceCatalog } from '../src/services/place-catalog';
import { osmVenues } from '../src/services/osm-venues';
import { generatePostings } from '../src/services/place-postings';

const check = process.argv[2] === '--check';
if (process.argv.length !== (check ? 3 : 2)) throw new Error('Usage: bun scripts/build-place-index.ts [--check]');
const sources = [
  { name: 'places', file: places.file, sha256: places.sha256, read: () => createPlaceCatalog(require('../src/data/places.compact.json')) },
  { name: 'osm-pois', file: 'osm-pois.json', sha256: files.find(file => file.name === 'osm-pois.json')?.sha256, read: osmVenues },
];
for (const { name, file, sha256, read } of sources) {
  const input = readFileSync(new URL('../src/data/' + file, import.meta.url));
  if (createHash('sha256').update(input).digest('hex') !== sha256) throw new Error(file + ' does not match its manifest.');
  const catalog = read();
  const index = generatePostings(catalog);
  const filename = new URL('../src/data/' + name + '.index.json', import.meta.url);
  // Keep the source, attribution and ODbL URI with the derived OSM table
  // even when it is redistributed separately from the other search data.
  const generated = JSON.stringify(name === 'osm-pois' ? { meta, ...index } : index) + '\n';
  if (!check) writeFileSync(filename, generated);
  else if (readFileSync(filename, 'utf8') !== generated) throw new Error('Regenerate ' + name + ' with bun scripts/build-place-index.ts');
  console.log(name, catalog.metadata.count, 'records');
}
