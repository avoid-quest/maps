import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { meta } from '../data/osm-manifest.json';
import licenses from '../data/licenses.json';

test('downloaded OSM lookup tables keep the source and licence of the extract', () => {
  for (const name of ['osm-streets.index.json', 'osm-pois.index.json', 'osm-civic-checks.index.json']) {
    const data = JSON.parse(readFileSync(new URL('../data/' + name, import.meta.url), 'utf8'));
    assert.deepEqual(data.meta, meta, name);
  }
  const notice = licenses.find(item => item.id === 'Avoid Maps data changes')!.text;
  for (const value of [meta.attribution, meta.creditUrl, meta.licenceUrl, 'docs/development/osm-places.md']) {
    assert.ok(notice.includes(value), value);
  }
  assert.ok(licenses.some(item => item.id === meta.licence && item.text.includes('4.6 Access to Derivative Databases')));
});

test('offline OSM search database, attribution, selection and geometry', { timeout: 60_000 }, () => {
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'scripts', '-p', 'test_osm_places.py'], {
    cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'),
    encoding: 'utf8',
    timeout: 55_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
});
