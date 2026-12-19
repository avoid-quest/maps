import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLayerPreferences, DEFAULT_LAYERS, LAYER_PREFERENCES_KEY, layerChoices } from './layer-preferences';

function disk(initial: string | null = null) {
  const state = { raw: initial, writes: 0, fail: false };
  return {
    state,
    async getItem(key: string) { assert.equal(key, LAYER_PREFERENCES_KEY); return state.raw; },
    async setItem(key: string, value: string) {
      assert.equal(key, LAYER_PREFERENCES_KEY);
      if (state.fail) throw new Error('disk full');
      state.writes++; state.raw = value;
    },
  };
}

test('nothing optional is drawn before the saved choice is read, then only the user’s places by default', async () => {
  const store = createLayerPreferences();
  assert.ok(Object.values(store.getSnapshot().layers).every(value => value === false));
  assert.equal(await store.setLayer('cameras', true), false, 'a change before loading is refused');
  const storage = disk();
  await store.initialize(storage);
  assert.deepEqual(store.getSnapshot(), { ready: true, layers: DEFAULT_LAYERS, storage: 'local' });
  assert.deepEqual(Object.entries(DEFAULT_LAYERS).filter(([, on]) => on).map(([id]) => id), ['saved']);
  assert.equal(storage.state.writes, 0);
});

test('a choice is stored and survives a restart; unknown layers in old data are ignored', async () => {
  const storage = disk();
  const store = createLayerPreferences();
  await store.initialize(storage);
  let notified = 0;
  store.subscribe(() => { notified++; });
  assert.equal(await store.setLayer('cameras', true), true);
  assert.equal(await store.setLayer('saved', false), true);
  assert.ok(notified >= 2);
  assert.deepEqual(JSON.parse(storage.state.raw!), { version: 1, layers: { ...DEFAULT_LAYERS, cameras: true, saved: false } });
  const next = createLayerPreferences();
  await next.initialize(disk(JSON.stringify({ version: 1, layers: { cameras: true, saved: false, satellite: true } })));
  assert.deepEqual(next.getSnapshot().layers, { ...DEFAULT_LAYERS, cameras: true, saved: false });
});

test('an unreadable choice shows the defaults and is kept until the next explicit change', async () => {
  for (const raw of ['{', '[]', JSON.stringify({ version: 2, layers: {} }), JSON.stringify({ version: 1, layers: { cameras: 'yes' } }), 'x'.repeat(2000)]) {
    const storage = disk(raw);
    const store = createLayerPreferences();
    await store.initialize(storage);
    assert.deepEqual(store.getSnapshot(), { ready: true, layers: DEFAULT_LAYERS, storage: 'unavailable' }, raw.slice(0, 20));
    assert.equal(storage.state.raw, raw);
  }
  const storage = disk();
  const store = createLayerPreferences();
  await store.initialize(storage);
  storage.state.fail = true;
  assert.equal(await store.setLayer('water', true), false);
  assert.equal(store.getSnapshot().layers.water, true, 'the choice still applies until the app closes');
  assert.equal(store.getSnapshot().storage, 'unavailable');
  assert.equal(layerChoices(null), undefined);
  assert.deepEqual(layerChoices({}), DEFAULT_LAYERS);
});
