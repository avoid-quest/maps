const { withAppBuildGradle } = require('expo/config-plugins');
const { readFileSync } = require('node:fs');

const packs = JSON.parse(readFileSync(require.resolve('../src/data/packs.json'), 'utf8'));

// Android reads the larger bundled datasets as compressed APK assets on first use
// (src/services/data-packs.native.ts) instead of compiling them into the
// uncompressed JavaScript bundle. Copy them from src/data at build time.
const MARKER = '// avoid-data-packs';

module.exports = function withDataPacks(config) {
  return withAppBuildGradle(config, mod => {
    if (mod.modResults.contents.includes(MARKER)) return mod;
    const files = packs.map(name => `'${name}.json'`).join(', ');
    mod.modResults.contents += `
${MARKER}
def avoidDataAssets = layout.buildDirectory.dir('generated/avoid-data-assets').get().asFile
def copyAvoidData = tasks.register('copyAvoidData', Copy) {
    from(rootProject.file('../src/data')) { include(${files}) }
    into(new File(avoidDataAssets, 'avoid-data'))
}
android.sourceSets.main.assets.srcDir(avoidDataAssets)
preBuild.dependsOn(copyAvoidData)
`;
    return mod;
  });
};
