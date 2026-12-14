const assert = require('node:assert/strict');
const test = require('node:test');
const withAndroidDisplayChanges = require('./withAndroidDisplayChanges');

test('MapLibre uses the DayNight background while loading without changing the splash theme', async () => {
  const app = { $: { name: 'AppTheme', parent: 'Theme.AppCompat.DayNight.NoActionBar' }, item: [
    { $: { name: 'colorPrimary' }, _: '@color/colorPrimary' },
  ] };
  const splash = { $: { name: 'Theme.App.SplashScreen', parent: 'Theme.SplashScreen' } };
  const { mods } = withAndroidDisplayChanges(withAndroidDisplayChanges({}));
  await mods.android.styles({ modResults: { resources: { style: [app, splash] } } });
  assert.deepEqual(app.item, [
    { $: { name: 'colorPrimary' }, _: '@color/colorPrimary' },
    { $: { name: 'maplibre_foregroundLoadColor' }, _: '?android:attr/colorBackground' },
  ]);
  assert.equal(splash.item, undefined);
});

test('only MainActivity handles text and display size changes, preserving existing Android configuration flags', async () => {
  const unrelated = { $: { 'android:name': '.OtherActivity', 'android:configChanges': 'orientation' } };
  const existing = 'keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode';
  const main = { $: { 'android:name': '.MainActivity', 'android:configChanges': existing } };
  const manifest = { manifest: { application: [{ activity: [unrelated, main] }] } };
  const { mods } = withAndroidDisplayChanges(withAndroidDisplayChanges({}));
  await mods.android.manifest({ modResults: manifest });
  assert.equal(main.$['android:configChanges'], existing + '|fontScale|density|smallestScreenSize');
  assert.equal(unrelated.$['android:configChanges'], 'orientation');
});

test('repeated prebuilds install one display handler and preserve the Expo lifecycle', async () => {
  const { mods } = withAndroidDisplayChanges(withAndroidDisplayChanges({}));
  const lifecycle = 'override fun onCreate(savedInstanceState: Bundle?) { super.onCreate(null) }';
  const contents = 'class MainActivity : ReactActivity() {\n  ' + lifecycle + '\n}';
  const result = await mods.android.mainActivity({ modResults: { language: 'kt', contents } });
  assert.ok(result.modResults.contents.includes(lifecycle));
  assert.equal(result.modResults.contents.match(/super\.onConfigurationChanged\(newConfig\)/g)?.length, 1);
  assert.equal(result.modResults.contents.match(/getNativeModule\("DeviceInfo"\)/g)?.length, 1);
  assert.match(result.modResults.contents, /LifecycleState\.RESUMED/);
  assert.match(result.modResults.contents, /requestLayout\(\)/);
});

test('a changed Expo template cannot silently skip or override a configuration handler', async () => {
  const { mods } = withAndroidDisplayChanges({});
  for (const contents of ['class NewActivity {}', 'class MainActivity : ReactActivity() { override fun onConfigurationChanged(config: Configuration) {} }']) {
    await assert.rejects(mods.android.mainActivity({ modResults: { language: 'kt', contents } }), /MainActivity template/);
  }
});
