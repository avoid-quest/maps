import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { readStreetIndex, type Directory, type PackedStreetIndex } from './street-index';

const directory = require('../data/osm-streets.json') as Directory;
const packed = require('../data/osm-streets.index.json') as PackedStreetIndex;

test('the published lookup tables regenerate byte for byte from the pinned OSM street directory', () => {
  const result = spawnSync(process.execPath, ['../../scripts/build-street-index.ts', '--check'], {
    cwd: __dirname, encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(packed.meta, directory.meta);
});

test('the loader rejects mismatched source versions, directory digests and missing alias links', () => {
  assert.throws(() => readStreetIndex(directory, { ...packed, meta: { ...packed.meta, sourceSha256: '' } }));
  assert.throws(() => readStreetIndex(directory, { ...packed, directorySha256: 'unrelated directory' }));
  assert.throws(() => readStreetIndex(directory, { ...packed, aliases: packed.aliases.slice(1) }));
});

test('bucket lookup ignores inherited keys and retains source rows, aliases and nickname restrictions across eviction', () => {
  const index = readStreetIndex(directory, packed);
  for (const key of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) assert.equal(index.bucket(key), undefined);
  const nickname = () => index.bucket('ca')!.find(form => form.type === 'piazza' && form.words.join(' ') === 'carlina');
  const original = nickname()!;
  assert.equal(original.row[0], 'Piazza Carlo Emanuele II');
  assert.equal(original.nickname, true);
  const seen = new Set<number>();
  for (const key of Object.keys(packed.buckets)) {
    const bucket = index.bucket(key)!;
    const ids = JSON.parse(packed.buckets[key]!) as number[];
    assert.equal(bucket.length, ids.length);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]!;
      if (seen.has(id)) continue;
      seen.add(id);
      const form = bucket[i]!;
      const ref = id < directory.streets.length ? id : packed.aliases[id - directory.streets.length]!;
      assert.equal(form.row, directory.streets[ref < 0 ? -ref - 1 : ref]);
      assert.equal(form.nickname, ref < 0);
      assert.equal([form.type, ...form.words].join(' '), packed.forms[id]);
    }
  }
  // A road type by itself, e.g. "Galleria", has no searchable name.
  for (const [id, spelling] of packed.forms.entries()) {
    if (spelling.includes(' ')) assert.ok(seen.has(id), spelling);
  }
  assert.equal(nickname()!.row, original.row);
});
