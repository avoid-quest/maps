const assert = require('node:assert/strict');
const test = require('node:test');
const withAndroidDisplayChanges = require('./withAndroidDisplayChanges');
const withAndroidTaskState = require('./withAndroidTaskState');

const template = `class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    SplashScreenManager.registerOnActivity(this)
    super.onCreate(null)
  }
}`;

async function apply(config, contents = template, language = 'kt') {
  const result = await config.mods.android.mainActivity({ modResults: { language, contents } });
  return result.modResults.contents;
}

test('only the private activity snapshot reaches React, with the Expo view reset intact', async () => {
  const plugin = withAndroidTaskState({});
  const transformed = await apply(plugin);
  assert.match(transformed, /registerOnActivity\(this\)\s+avoidTask\.restore\(savedInstanceState\)\s+super\.onCreate\(null\)/);
  assert.match(transformed, /super\.onSaveInstanceState\(outState\)\s+avoidTask\.save\(outState\)/);
  assert.match(transformed, /avoidTask\.detach\(\)\s+super\.onDestroy\(\)/);
  assert.doesNotMatch(transformed, /intent|extras|preferences|println|Log\./i);
  assert.equal(await apply(plugin, transformed), transformed);
});

test('a later splash plugin can insert generated lines before the React lifecycle', async () => {
  const plugin = withAndroidTaskState({});
  const generated = await apply(plugin, template.replace('    SplashScreenManager.registerOnActivity(this)\n', ''));
  const splash = generated.replace('super.onCreate(null)', 'SplashScreenManager.registerOnActivity(this)\n    super.onCreate(null)');
  assert.equal(await apply(plugin, splash), splash);
});

test('the task bridge and live display changes compose in both plugin orders', async () => {
  for (const config of [withAndroidTaskState(withAndroidDisplayChanges({})), withAndroidDisplayChanges(withAndroidTaskState({}))]) {
    const transformed = await apply(config);
    for (const name of ['onSaveInstanceState', 'onDestroy', 'onCreate', 'onConfigurationChanged']) {
      assert.equal(transformed.split('override fun ' + name + '(').length - 1, 1, name);
    }
    assert.equal(await apply(config, transformed), transformed);
  }
});

test('an incompatible Expo lifecycle cannot silently lose or overwrite task state', async () => {
  const plugin = withAndroidTaskState({});
  for (const source of [
    template.replace('MainActivity', 'OtherActivity'),
    template.replace('super.onCreate(null)', 'super.onCreate(savedInstanceState)'),
    template.replace('savedInstanceState', 'state'),
    template.replace('override fun onCreate', 'override fun onDestroy() {}\n  override fun onCreate'),
    template.replace('override fun onCreate', 'override fun onSaveInstanceState(out: Bundle) {}\n  override fun onCreate'),
  ]) {
    await assert.rejects(apply(plugin, source), /MainActivity template/);
  }
  await assert.rejects(apply(plugin, template, 'java'), /MainActivity template/);
});
