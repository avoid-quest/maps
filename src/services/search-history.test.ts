import test from 'node:test';
import assert from 'node:assert/strict';
import { pointAsPlace } from './coordinate-query';
import { createSearchHistory, HISTORY_KEY, HISTORY_LIMIT, historyKey, LEGACY_RECENTS_KEY } from './search-history';
import { searchLocalResult } from './search';
import type { Place, Stop } from '../domain/types';

const center = { latitude: 45.0703, longitude: 7.6869 };
const address: Place = { id: 'osm:N:1', name: 'Via Po 11', kind: 'address', source: 'fixture', coordinate: center, attributions: ['fixture'] };
const stop: Stop = { id: 'gtt:472', code: '472', name: 'Porta Nuova', coordinate: center, lines: ['4', '15'], distanceMeters: 120 };

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const writes: [string, string | null][] = [];
  return {
    data, writes,
    async getItem(key: string) { return data.get(key) ?? null; },
    async setItem(key: string, value: string) { data.set(key, value); writes.push([key, value]); },
    async removeItem(key: string) { data.delete(key); writes.push([key, null]); },
  };
}
async function started(db = memory(), now = () => 1000) {
  const history = createSearchHistory({ now });
  await history.initialize(db);
  return history;
}
const kinds = (history: ReturnType<typeof createSearchHistory>) => history.getSnapshot().entries.map(item => historyKey(item));

test('history is on by default and records searches, places, destinations and stops newest first', async () => {
  let clock = 1000;
  const db = memory();
  const history = await started(db, () => clock++);
  assert.equal(history.getSnapshot().enabled, true);
  assert.deepEqual(db.writes, [], 'nothing is written before something happens');
  await history.record({ kind: 'query', text: '  pizzeria   ' });
  await history.record({ kind: 'place', place: address });
  await history.record({ kind: 'stop', stop });
  const [first, second, third] = history.getSnapshot().entries;
  assert.deepEqual(first, { kind: 'stop', stop: { id: 'gtt:472', code: '472', name: 'Porta Nuova', coordinate: center, lines: ['4', '15'] }, at: 1002 });
  assert.equal(second?.kind, 'place');
  assert.deepEqual(third, { kind: 'query', text: 'pizzeria', at: 1000 });
  const restarted = await started(db);
  assert.deepEqual(restarted.getSnapshot().entries, history.getSnapshot().entries);
  assert.doesNotMatch(db.data.get(HISTORY_KEY)!, /distanceMeters/);
});

test('history deduplicates by what an entry opens and keeps the newest action', async () => {
  const history = await started();
  await history.record({ kind: 'query', text: 'Farmacia' });
  await history.record({ kind: 'place', place: address });
  await history.record({ kind: 'query', text: 'farmàcia' });
  assert.deepEqual(kinds(history), ['query:farmacia', 'place:osm:N:1']);
  const [latest] = history.getSnapshot().entries;
  assert.equal(latest?.kind === 'query' && latest.text, 'farmàcia');
  await history.record({ kind: 'route', place: address });
  assert.deepEqual(history.getSnapshot().entries.map(item => item.kind), ['route', 'query'], 'directions replace the opened place');
});

test('history keeps at most the latest entries', async () => {
  const history = await started();
  for (let i = 0; i <= HISTORY_LIMIT + 4; i++) await history.record({ kind: 'query', text: `ricerca ${i}` });
  assert.equal(history.getSnapshot().entries.length, HISTORY_LIMIT);
  assert.equal(kinds(history)[0], `query:ricerca ${HISTORY_LIMIT + 4}`);
  assert.ok(!kinds(history).includes('query:ricerca 0'));
});

test('private points, the device position, disputed branches and derived fields are never kept', async () => {
  const db = memory();
  const history = await started(db);
  for (const place of [pointAsPlace(center), { ...address, id: 'device' }, { ...address, id: 'stop:472' }]) {
    await history.record({ kind: 'place', place });
    await history.record({ kind: 'route', place });
  }
  await history.record({ kind: 'query', text: '   ' });
  assert.deepEqual(history.getSnapshot().entries, []);
  await history.record({ kind: 'place', place: { ...address, distanceMeters: 212, query: 'testo' } as Place });
  assert.doesNotMatch(db.data.get(HISTORY_KEY)!, /distanceMeters|testo/);
  const cafe = searchLocalResult('Piola Da Cianci', center).places[0]!;
  await history.record({ kind: 'place', place: cafe });
  const [shown] = (await started(db)).getSnapshot().entries;
  assert.ok(shown?.kind === 'place' && shown.place.savedSnapshot && shown.place.conflictingContacts);
  assert.equal(shown.kind === 'place' && shown.place.website, null);
});

test('turning history off deletes it and stops recording until turned on again', async () => {
  const db = memory();
  const history = await started(db);
  await history.record({ kind: 'place', place: address });
  await history.setEnabled(false);
  assert.deepEqual(history.getSnapshot(), { ready: true, enabled: false, entries: [] });
  await history.record({ kind: 'query', text: 'bar' });
  assert.deepEqual(history.getSnapshot().entries, []);
  const restarted = await started(db);
  assert.equal(restarted.getSnapshot().enabled, false, 'the choice survives a restart');
  assert.doesNotMatch(db.data.get(HISTORY_KEY)!, /Via Po/);
  await restarted.setEnabled(true);
  await restarted.record({ kind: 'query', text: 'bar' });
  assert.deepEqual(kinds(restarted), ['query:bar']);
});

test('single entries and the whole history can be deleted', async () => {
  const db = memory();
  const history = await started(db);
  await history.record({ kind: 'query', text: 'bar' });
  await history.record({ kind: 'stop', stop });
  await history.remove('stop:gtt:472');
  assert.deepEqual(kinds(history), ['query:bar']);
  await history.clear();
  assert.deepEqual(history.getSnapshot(), { ready: true, enabled: true, entries: [] });
  assert.deepEqual(JSON.parse(db.data.get(HISTORY_KEY)!), { version: 1, enabled: true, entries: [] });
});

test('the earlier recent places move into the history once, in order, without losing them', async () => {
  const cafe = searchLocalResult('Piola Da Cianci', center).places[0]!;
  const old = JSON.stringify({ version: 1, enabled: true, places: [cafe, address, pointAsPlace(center)] });
  const db = memory({ [LEGACY_RECENTS_KEY]: old });
  const history = await started(db);
  assert.deepEqual(kinds(history), [`place:${cafe.id}`, 'place:osm:N:1']);
  assert.ok(history.getSnapshot().entries.every(item => item.at === 0), 'their time was never recorded');
  assert.equal(db.data.has(LEGACY_RECENTS_KEY), false);
  assert.deepEqual(kinds(await started(db)), kinds(history));

  const failing = memory({ [LEGACY_RECENTS_KEY]: old });
  failing.setItem = async () => { throw new Error('IO'); };
  const kept = await started(failing);
  assert.equal(kept.getSnapshot().error, 'write');
  assert.equal(failing.data.get(LEGACY_RECENTS_KEY), old, 'a failed migration keeps the old list for the next start');

  for (const raw of ['{', JSON.stringify({ version: 1, enabled: false, places: [] })]) {
    const db = memory({ [LEGACY_RECENTS_KEY]: raw });
    const fresh = await started(db);
    assert.deepEqual(fresh.getSnapshot(), { ready: true, enabled: true, entries: [] });
    assert.equal(db.data.has(LEGACY_RECENTS_KEY), false);
  }
});

test('turning off wins over an in-flight write', async () => {
  const db = memory();
  const history = await started(db);
  let release!: () => void;
  let blocked = true;
  const set = db.setItem;
  db.setItem = async (key, value) => {
    if (blocked) { blocked = false; await new Promise<void>(resolve => { release = resolve; }); }
    await set(key, value);
  };
  const writing = history.record({ kind: 'place', place: address });
  await Promise.resolve();
  const disabling = history.setEnabled(false);
  assert.deepEqual(history.getSnapshot().entries, []);
  release();
  await Promise.all([writing, disabling]);
  assert.equal(db.writes.length, 2);
  assert.equal(JSON.parse(db.data.get(HISTORY_KEY)!).enabled, false);
});

test('unreadable history pauses recording until cleared; a failed write can be retried', async () => {
  for (const raw of ['{', '{"version":1,"entries":[]}', JSON.stringify({ version: 2, enabled: true, entries: [] })]) {
    const db = memory({ [HISTORY_KEY]: raw });
    const history = await started(db);
    assert.equal(history.getSnapshot().error, 'read');
    await history.record({ kind: 'query', text: 'bar' });
    await history.setEnabled(true);
    assert.equal(db.data.get(HISTORY_KEY), raw, 'unreadable data is left alone');
    await history.clear();
    assert.deepEqual(history.getSnapshot(), { ready: true, enabled: true, entries: [] });
    await history.record({ kind: 'query', text: 'bar' });
    assert.deepEqual(kinds(history), ['query:bar']);
  }
  const db = memory();
  const history = await started(db);
  const set = db.setItem;
  db.setItem = async () => { throw new Error('IO'); };
  await history.record({ kind: 'query', text: 'bar' });
  assert.equal(history.getSnapshot().error, 'write');
  await history.record({ kind: 'query', text: 'caffè' });
  assert.deepEqual(kinds(history), ['query:bar'], 'recording pauses while a change is unsaved');
  db.setItem = set;
  await history.retry();
  assert.equal(history.getSnapshot().error, undefined);
  assert.match(db.data.get(HISTORY_KEY)!, /bar/);
});

test('a stop recorded with a bundled GTT stop_id reopens as its MATO stop', async () => {
  const legacy = { kind: 'stop', at: 900, stop: { id: '3019', code: '472', name: 'Fermata 472 - CASTELLO', coordinate: center, lines: ['15'] } };
  const unusable = { kind: 'stop', at: 800, stop: { id: '9', code: 'A1', name: 'Altra', coordinate: center, lines: [] } };
  const history = await started(memory({ [HISTORY_KEY]: JSON.stringify({ version: 1, enabled: true, entries: [legacy, unusable] }) }));
  assert.deepEqual(kinds(history), ['stop:gtt:472']);
});
