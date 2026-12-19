import test from 'node:test';
import assert from 'node:assert/strict';
import board472 from '../../tests/fixtures/mato/board-472.json';
import { parseStopBoard } from './mato-transit';
import { CACHE_MAX_AGE_MS, createTransitCache, TRANSIT_CACHE_KEY } from './transit-cache';

const T = Date.parse('2026-12-15T08:00:00Z');
const board = (fetchedAt: number, id = 'gtt:472') => {
  const value = parseStopBoard(board472.data as never, fetchedAt);
  return { ...value, stop: { ...value.stop, id } };
};
function memory() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: async (key: string, value: string) => { values.set(key, value); },
    removeItem: async (key: string) => { values.delete(key); },
  };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test('boards survive a restart for 6 hours; a stop list an earlier version stored is not read back', async () => {
  let now = T;
  const disk = memory();
  const cache = createTransitCache({ now: () => now, writeDelayMs: 0 });
  await cache.load(disk);
  cache.putBoard(board(now));
  await settle();
  const raw = disk.values.get(TRANSIT_CACHE_KEY)!;
  assert.deepEqual(Object.keys(JSON.parse(raw)), ['version', 'boards']);
  // What a version that kept viewed areas wrote is dropped at the next write.
  disk.values.set(TRANSIT_CACHE_KEY, JSON.stringify({ ...JSON.parse(raw), areas: [{ fetchedAt: now, stops: [board(now).stop] }] }));
  const restarted = createTransitCache({ now: () => now, writeDelayMs: 0 });
  await restarted.load(disk);
  assert.equal(restarted.board('gtt:472')?.departures.length, 27);
  restarted.putBoard(board(now, 'gtt:471'));
  await settle();
  assert.ok(!disk.values.get(TRANSIT_CACHE_KEY)!.includes('areas'));
  now = T + CACHE_MAX_AGE_MS + 1;
  assert.equal(restarted.board('gtt:472'), undefined);
  const later = createTransitCache({ now: () => now });
  await later.load(disk);
  assert.equal(later.board('gtt:472'), undefined, 'expired answers are not loaded');
});

test('at most 20 boards are kept, oldest dropped first', async () => {
  const cache = createTransitCache({ now: () => T, writeDelayMs: 0 });
  for (let index = 0; index < 22; index++) cache.putBoard(board(T, `gtt:${index}`));
  assert.equal(cache.board('gtt:0'), undefined);
  assert.equal(cache.board('gtt:1'), undefined);
  assert.ok(cache.board('gtt:21'));
});

test('a damaged or edited store is ignored, never partly shown', async () => {
  for (const raw of ['{', '{"version":2}', JSON.stringify({ version: 1, boards: [{ ...board(T), departures: [{ id: 1 }] }] })]) {
    const disk = memory(); disk.values.set(TRANSIT_CACHE_KEY, raw);
    const cache = createTransitCache({ now: () => T });
    await cache.load(disk);
    assert.equal(cache.board('gtt:472'), undefined, raw.slice(0, 20));
  }
});

test('a refreshed board reaches storage at most every 5 minutes; clearing removes everything', async () => {
  let now = T;
  const disk = memory();
  let writes = 0;
  const cache = createTransitCache({ now: () => now, writeDelayMs: 0 });
  await cache.load({ ...disk, setItem: async (key, value) => { writes++; await disk.setItem(key, value); } });
  cache.putBoard(board(now)); await settle();
  for (let step = 1; step <= 4; step++) { now += 30_000; cache.putBoard(board(now)); await settle(); }
  assert.equal(writes, 1);
  now += 5 * 60_000; cache.putBoard(board(now)); await settle();
  assert.equal(writes, 2);
  await cache.clear();
  assert.equal(disk.values.has(TRANSIT_CACHE_KEY), false);
  assert.equal(cache.board('gtt:472'), undefined);
});
