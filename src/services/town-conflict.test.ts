import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { places } from '../data/manifest.json';
import { readBundledPlaces } from './place-catalog';
import { townConflict } from './town-conflict';

const catalog = readBundledPlaces();
const pizza = catalog.materialize('overture:d572afff-5f1f-4b02-bf14-b4e655463f3f')!;

test('the town review matches only the pinned Overture records and their unmodified fields', () => {
  const file = readFileSync(new URL('../data/town-conflicts.json', import.meta.url));
  assert.equal(createHash('sha256').update(file).digest('hex'), 'f237a4eabf515cc41a6e7b1f23f7d8c99f9e9c0d5854598cdd020a8461b723fd');
  const data = JSON.parse(file.toString('utf8'));
  assert.equal(data.release, places.release);
  assert.equal(data.placesSha256, places.sha256);
  assert.equal(data.geoNames.license, 'CC-BY-4.0');
  assert.equal(data.geoNames.sourceSha256, '3435c5451bf3c6f08f98f5a6c0f58b45233bede57c888079c4308c43bf1fa17b');
  assert.equal(Object.keys(data.municipalities).length, 50);
  assert.equal(Object.keys(data.exceptions).length, 2);
  const reviewed = catalog.entries.filter(place => townConflict(place, catalog.metadata.release));
  assert.equal(reviewed.length, 52);
  for (const place of reviewed) {
    const raw = [place.address, place.coordinate.latitude, place.coordinate.longitude];
    const record = data.municipalities[place.id] ?? data.exceptions[place.id];
    assert.deepEqual(record.slice(0, 3), raw);
    assert.equal(townConflict(place, 'unreviewed'), false);
  }
});

test('a saved label can keep its own point without warning on another branch or a corrected pin', () => {
  const shift = (meters: number) => ({
    ...pizza.coordinate, latitude: pizza.coordinate.latitude + meters / 6_371_000 * 180 / Math.PI,
  });
  assert.equal(townConflict(pizza), true);
  assert.equal(townConflict({ ...pizza, coordinate: shift(69.99) }), true);
  assert.equal(townConflict({ ...pizza, coordinate: shift(70.01) }), false);
  assert.equal(townConflict({ ...pizza, coordinate: { latitude: 45.53558, longitude: 10.21472 } }), false);
  assert.equal(townConflict({ ...pizza, coordinate: undefined }), false);
  assert.equal(townConflict({ ...pizza, address: 'Corso Luigi Bazoli 22, Torino' }), false);
  assert.equal(townConflict({ ...pizza, address: null }), false);
  for (const id of ['overture:other', 'osm:N:1', 'point:1', 'map:1']) {
    assert.equal(townConflict({ ...pizza, id }), false);
  }
});

test('the two separate address reviews also require the original name and any reviewed branch URL', () => {
  const store = catalog.materialize('overture:881ae9bb-d9bb-44b1-8417-c2aa91b5b2d9')!;
  const restaurant = catalog.materialize('overture:f639305e-fed4-4e94-8143-1c881c8eb4e1')!;
  assert.equal(townConflict(store), true);
  assert.equal(townConflict({ ...store, website: undefined }), false);
  assert.equal(townConflict(restaurant), true);
  assert.equal(townConflict({ ...restaurant, name: 'Another venue' }), false);
});

test('checking a saved snapshot requires no search index or place database', () => {
  const result = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { townConflict } from './town-conflict';
    const table = require.resolve('../data/town-conflicts.json');
    assert.equal(townConflict({ id: 'osm:N:1' }), false);
    assert.equal(require.cache[table], undefined);
    assert.equal(townConflict(${JSON.stringify(pizza)}), true);
    for (const name of ['places.compact', 'places.index', 'italian-towns', 'osm-pois', 'osm-civics']) {
      assert.equal(require.cache[require.resolve('../data/' + name + '.json')], undefined, name);
    }
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('the offline selection rejects partial town fields and nearby namesakes', () => {
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'scripts', '-p', 'test_town_conflicts.py'], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
