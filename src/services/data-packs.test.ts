import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_PACKS } from './data-pack-names';
import { discardStoredPacks, peekPack, readPack, storePack } from './data-packs';

test('every data pack exists and the web preview bundles the same files', () => {
  const web = readFileSync(join(__dirname, 'data-packs.web.ts'), 'utf8');
  for (const name of DATA_PACKS) {
    assert.ok(readPack(name), name);
    assert.ok(web.includes(`require('../data/${name}.json')`), name);
  }
});

test('preloadPack stages JSON asynchronously without populating cache until readPack parses it', async () => {
  const probe = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { loadedPacks, peekPack, preloadPack, readPack } from './data-packs';
    assert.equal(peekPack('ztl-gates'), undefined);
    await preloadPack('ztl-gates');
    assert.equal(peekPack('ztl-gates'), undefined, 'preloading stages text without parsing into cache');
    assert.ok(!loadedPacks().includes('ztl-gates'));
    const data = readPack('ztl-gates');
    assert.equal(data.schemaVersion, 1);
    assert.equal(peekPack('ztl-gates'), data);
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  const previous = readPack('ztl-gates');
  try {
    await storePack('ztl-gates', { schemaVersion: 1, retrievedAt: '2099-01-01', zones: [] });
    assert.equal((peekPack('ztl-gates') as { retrievedAt: string }).retrievedAt, '2099-01-01');
  } finally { discardStoredPacks(['ztl-gates']); }
  assert.deepEqual(readPack('ztl-gates'), previous);
});

test('dataUpdates seeds bundled dates once so subsequent fresh launches skip reading packs', async () => {
  const probe = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { loadedPacks } from './data-packs';
    import { createDataUpdates, DATA_UPDATES_KEY } from './data-updates';
    const memory = new Map();
    const storage = { async getItem(k) { return memory.get(k) ?? null; }, async setItem(k, v) { memory.set(k, v); } };
    const freshNow = Date.parse('2026-12-20T12:00:00Z');
    const first = createDataUpdates(() => freshNow);
    await first.initialize(storage, '1.0');
    const reading = first.refresh();
    assert.ok(first.getSnapshot().updating, 'busy while the bundled dates are read, so a manual refresh cannot join a run that fetches nothing');
    assert.deepEqual(await reading, { 'osm-surveillance': 'skipped', 'ztl-gates': 'skipped', 'transit-stops': 'skipped' });
    assert.ok(!first.getSnapshot().updating);
    const stored = JSON.parse(memory.get(DATA_UPDATES_KEY));
    assert.equal(Object.keys(stored.checkedAt).length, 3, 'seed dates persisted after first check');
    const loadedBefore = loadedPacks().length;
    assert.equal(loadedBefore, 3);
    // Simulate a second cold launch with the same stored checkedAt: no pack is read at all.
    console.log(memory.get(DATA_UPDATES_KEY));
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
  const second = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { loadedPacks } from './data-packs';
    import { createDataUpdates, DATA_UPDATES_KEY } from './data-updates';
    const raw = process.env.STORED;
    const storage = { async getItem(k) { return k === DATA_UPDATES_KEY ? raw : null; }, async setItem() {} };
    const next = createDataUpdates(() => Date.parse('2026-12-21T12:00:00Z'));
    await next.initialize(storage, '1.0');
    assert.deepEqual(await next.refresh(), { 'osm-surveillance': 'skipped', 'ztl-gates': 'skipped', 'transit-stops': 'skipped' });
    assert.deepEqual(loadedPacks(), [], 'second cold launch reads zero packs while copies are fresh');
  `], { cwd: __dirname, encoding: 'utf8', env: { ...process.env, STORED: probe.stdout.trim() } });
  assert.equal(second.status, 0, second.stderr);
});

test('the phone keeps the copy in use when a refresh is cancelled while the new file is being written', () => {
  // The phone's own store, on a file system held in memory.
  const probe = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { mock } from 'bun:test';
    const files = new Map();
    let written; const wrote = new Promise(resolve => { written = resolve; });
    let release; const held = new Promise(resolve => { release = resolve; });
    class Entry {
      constructor(...parts) { this.uri = parts.map(part => part.uri ?? part).join('/'); }
      get exists() { return files.has(this.uri); }
      textSync() { return files.get(this.uri); }
      async text() { return files.get(this.uri); }
      delete() { files.delete(this.uri); }
    }
    mock.module('expo-file-system', () => ({ Directory: Entry, File: Entry, Paths: { document: 'doc' } }));
    mock.module('expo-file-system/legacy', () => ({
      async makeDirectoryAsync() {},
      async writeAsStringAsync(uri, text) { files.set(uri, text); written(); await held; },
      async moveAsync({ from, to }) { files.set(to, files.get(from)); files.delete(from); },
      async deleteAsync(uri) { files.delete(uri); },
    }));
    const { peekPack, storePack } = await import('./data-packs.native.ts');
    const leaving = new AbortController();
    const stored = storePack('ztl-gates', { zones: [] }, leaving.signal);
    await wrote;
    leaving.abort();
    release();
    await assert.rejects(stored, { name: 'AbortError' });
    assert.deepEqual([...files.keys()], [], 'nothing replaced and no temporary file left');
    assert.equal(peekPack('ztl-gates'), undefined);
    await storePack('ztl-gates', { zones: [] }, new AbortController().signal);
    assert.deepEqual([[...files.keys()], peekPack('ztl-gates')], [['doc/avoid-data/ztl-gates.json'], { zones: [] }]);
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});
