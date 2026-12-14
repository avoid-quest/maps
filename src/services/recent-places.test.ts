import test from 'node:test';
import assert from 'node:assert/strict';
import { pointAsPlace } from './coordinate-query';
import { createRecentPlaces, RECENT_LIMIT } from './recent-places';
import { searchLocalResult } from './search';
import type { Place } from '../domain/types';

const center = { latitude: 45.0703, longitude: 7.6869 };
const address: Place = { id: 'osm:N:1', name: 'Via Po 11', kind: 'address', source: 'fixture', coordinate: center, attributions: ['fixture'] };
function memory(raw: string | null = null) {
  const writes: (string | null)[] = [];
  return {
    raw: () => raw, writes,
    async getItem() { return raw; },
    async setItem(_key: string, value: string) { raw = value; writes.push(raw); },
    async removeItem() { raw = null; writes.push(raw); },
  };
}

test('recent suggestions start off and only remember explicit published places after opt-in', async () => {
  const store = createRecentPlaces(), db = memory();
  const init = store.initialize(db);
  await store.remember(address);
  await init;
  await store.remember(address);
  assert.deepEqual(db.writes, []);
  await store.setEnabled(true);
  for (const value of [pointAsPlace(center), { ...address, id: 'device' }, { ...address, id: 'stop:472' }]) {
    await store.remember(value);
  }
  assert.equal(db.writes.length, 1);
  const place = { ...address, pinName: 'nome riservato', query: 'un altro testo', distanceMeters: 212 };
  await store.remember(place);
  assert.deepEqual(store.getSnapshot().places, [address]);
  assert.doesNotMatch(db.raw()!, /riservato|altro testo|distanceMeters/);
  const restarted = createRecentPlaces();
  await restarted.initialize(db);
  assert.deepEqual(restarted.getSnapshot().places, [address]);
  await restarted.clear();
  assert.ok(restarted.getSnapshot().enabled);
  assert.doesNotMatch(db.raw()!, /Via Po/);
  await restarted.setEnabled(false);
  assert.equal(db.raw(), null);
});

test('recent places keep the selected branch, order, attribution and safe contact review across restarts', async () => {
  const store = createRecentPlaces(), db = memory();
  await store.initialize(db);
  await store.setEnabled(true);
  for (let i = 0; i <= RECENT_LIMIT; i++) await store.remember({ ...address, id: 'osm:N:' + i });
  assert.equal(store.getSnapshot().places.length, RECENT_LIMIT);
  assert.ok(!store.getSnapshot().places.some(p => p.id === 'osm:N:0'));
  await store.remember(address);
  assert.equal(store.getSnapshot().places[0]?.id, address.id);
  assert.equal(store.getSnapshot().places.filter(p => p.id === address.id).length, 1);
  const cafe = searchLocalResult('Piola Da Cianci', center).places[0]!;
  await store.remember(cafe);
  await store.remove(address.id);
  const next = createRecentPlaces();
  await next.initialize(db);
  const [shown] = next.getSnapshot().places;
  assert.equal(shown?.id, cafe.id);
  assert.equal(shown?.website, null);
  assert.ok(shown?.savedSnapshot && shown.conflictingContacts);
  assert.deepEqual(shown.attributions, cafe.attributions);
  assert.ok(!next.getSnapshot().places.some(p => p.id === address.id));
});

test('disabling wins over an in-flight write and rejects late inputs immediately', async () => {
  const store = createRecentPlaces(), db = memory();
  await store.initialize(db);
  await store.setEnabled(true);
  let release!: () => void;
  const set = db.setItem;
  db.setItem = async (key, value) => {
    await new Promise<void>(resolve => { release = resolve; });
    await set(key, value);
  };
  const writing = store.remember(address);
  await Promise.resolve();
  const disabling = store.setEnabled(false);
  assert.deepEqual(store.getSnapshot(), { ready: true, enabled: false, places: [] });
  await store.remember(address);
  release();
  await Promise.all([writing, disabling]);
  assert.equal(db.raw(), null);
  assert.equal(db.writes.length, 3);
});

test('failed deletion stays visible for retry and unreadable preferences pause collection until reset', async () => {
  for (const raw of ['{', '{"version":1,"places":[]}', '{"version":1,"enabled":"yes","places":[]}']) {
    const store = createRecentPlaces(), db = memory(raw);
    await store.initialize(db);
    await store.remember(address);
    await store.setEnabled(true);
    assert.equal(store.getSnapshot().error, 'read');
    assert.equal(db.raw(), raw);
    await store.clear();
    assert.equal(db.raw(), null);
    await store.setEnabled(true);
    await store.remember(address);
    const remove = db.removeItem;
    db.removeItem = async () => { throw new Error('IO'); };
    await store.setEnabled(false);
    assert.equal(store.getSnapshot().error, 'write');
    assert.deepEqual(store.getSnapshot().places, []);
    db.removeItem = remove;
    await store.retry();
    assert.equal(db.raw(), null);
    assert.equal(store.getSnapshot().error, undefined);
  }
});
