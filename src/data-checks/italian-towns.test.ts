import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { normalize, validCoordinate } from '../services/geo';

test('the Italian lookup has stable, unambiguous keys and two dated GeoNames records per town', () => {
  const file = readFileSync(new URL('../data/italian-towns.json', import.meta.url));
  assert.equal(createHash('sha256').update(file).digest('hex'), '58c1db36bc835cf17a463b1410bf0b2d409749248c03bbe58d8f1a9518af28f6');
  const { meta, towns, aliases } = JSON.parse(file.toString('utf8'));
  assert.equal(meta.schema, 1);
  assert.equal(meta.source, 'GeoNames');
  assert.equal(meta.license, 'CC-BY-4.0');
  assert.equal(meta.licenseUrl, 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(meta.sourceUrl, 'https://download.geonames.org/export/dump/IT.zip');
  assert.equal(meta.creditUrl, 'https://www.geonames.org/');
  assert.equal(meta.retrievedAt, '2026-12-14');
  assert.equal(meta.sourceSha256, '3435c5451bf3c6f08f98f5a6c0f58b45233bede57c888079c4308c43bf1fa17b');
  const ids = new Set<number>();
  const regions = new Set<string>();
  assert.equal(Object.keys(towns).length, 1694);
  for (const key of Object.keys(towns)) {
    const [name, province, region, seat, latitude, longitude, changed, municipality, edited, large] = towns[key];
    assert.equal(normalize(name), key);
    assert.match(province, /^[A-Z]{2}$/);
    regions.add(region);
    assert.ok(validCoordinate({ latitude, longitude }));
    assert.ok(latitude > 35 && latitude < 48 && longitude > 6 && longitude < 19);
    assert.equal(typeof large, 'boolean');
    for (const date of [changed, edited]) {
      assert.equal(new Date(date).toISOString().slice(0, 10), date);
      assert.ok(date <= meta.retrievedAt);
    }
    for (const id of [seat, municipality]) {
      assert.ok(Number.isSafeInteger(id) && id > 0 && !ids.has(id));
      ids.add(id);
    }
  }
  assert.equal(regions.size, 20);
  assert.equal(Object.keys(aliases).length, 14);
  for (const alias of Object.keys(aliases)) {
    assert.equal(alias, normalize(alias));
    assert.ok(!Object.hasOwn(towns, alias) && Object.hasOwn(towns, aliases[alias]));
  }
  assert.equal(aliases['reggio calabria'], 'reggio di calabria');
  assert.equal(aliases['reggio emilia'], 'reggio nell emilia');
  assert.equal(towns[aliases.milan][0], 'Milano');
  assert.equal(towns[normalize('L’Aquila')][0], "L'Aquila");
  assert.equal(towns.santhia[0], 'Santhià');
  assert.equal(towns.verona[3], 3164527);
  assert.equal(towns['via monti lessini'], undefined);
  assert.equal(towns.samone, undefined);
  assert.equal(towns.paterno, undefined);
});

test('Italian town selection retains verified names and declines ambiguous matches', () => {
  const result = spawnSync('python3', ['-B', '-m', 'unittest', 'discover', '-s', 'scripts', '-p', 'test_italian_towns.py'], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', timeout: 5000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
