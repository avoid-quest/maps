const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const withDataPacks = require('./withDataPacks');

test('the Android build copies every listed data pack into the APK assets once', async () => {
  const packs = JSON.parse(readFileSync(require.resolve('../src/data/packs.json'), 'utf8'));
  const apply = async contents => (await withDataPacks({}).mods.android.appBuildGradle({ modResults: { contents } })).modResults.contents;
  const gradle = await apply('android {}\n');
  for (const name of packs) assert.ok(gradle.includes(`'${name}.json'`), name);
  assert.match(gradle, /into\(new File\(avoidDataAssets, 'avoid-data'\)\)/);
  assert.equal(await apply(gradle), gradle);
});
