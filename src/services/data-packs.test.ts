import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_PACKS } from './data-pack-names';
import { readPack } from './data-packs';

test('every data pack exists and the web preview bundles the same files', () => {
  const web = readFileSync(join(__dirname, 'data-packs.web.ts'), 'utf8');
  for (const name of DATA_PACKS) {
    assert.ok(readPack(name), name);
    assert.ok(web.includes(`require('../data/${name}.json')`), name);
  }
});
