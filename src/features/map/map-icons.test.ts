import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';

const root = new URL('../../../', import.meta.url);

// map-icons.ts requires PNGs, which only Metro resolves, so the registry is read from its source.
const source = readFileSync(new URL('./map-icons.ts', import.meta.url), 'utf8');
const entries = [...source.matchAll(/^\s*'([^']+)': require\('\.\.\/\.\.\/\.\.\/assets\/map\/([^']+)\.png'\),$/gm)].map(match => ({ key: match[1]!, file: match[2]! }));

test('map icon PNGs match a fresh render', async () => {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath.endsWith('bun') ? 'node' : process.execPath, ['scripts/render-map-icons.mjs', '--check'], { cwd: fileURLToPath(root), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('every MAP_ICONS key has its 1×, 2× and 3× PNG, and every rendered PNG is registered', () => {
  assert.equal(entries.length, source.match(/require\(/g)?.length, 'every require in map-icons.ts is a MAP_ICONS entry');
  assert.ok(entries.length > 0);
  for (const { key, file } of entries) {
    assert.equal(file, key, `${key} loads the PNG of the same name`);
    for (const suffix of ['', '@2x', '@3x']) assert.ok(existsSync(new URL(`assets/map/${key}${suffix}.png`, root)), `assets/map/${key}${suffix}.png`);
  }
  const keys = entries.map(entry => entry.key).sort();
  assert.deepEqual(keys, [...new Set(keys)], 'no key is registered twice');
  const rendered = readdirSync(new URL('assets/map/', root)).filter(file => !file.includes('@')).map(file => file.replace(/\.png$/, ''));
  assert.deepEqual(rendered.sort(), keys);
});

test('MapIconName lists exactly the rendered icons, each in both schemes', () => {
  const union = source.match(/export type MapIconName = ([^;]+);/)?.[1];
  assert.ok(union, 'MapIconName is a string-literal union');
  const names = [...union.matchAll(/'([^']+)'/g)].map(match => match[1]!);
  const keys = entries.map(entry => entry.key).sort();
  assert.deepEqual(names.flatMap(name => [`${name}-dark`, `${name}-light`]).sort(), keys);
});
