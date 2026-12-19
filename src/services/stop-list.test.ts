import test from 'node:test';
import assert from 'node:assert/strict';
import areaCastello from '../../tests/fixtures/mato/area-castello.json';
import areaPortaNuova from '../../tests/fixtures/mato/area-porta-nuova.json';
import { discardStoredPacks, readPack, storePack } from './data-packs';
import { stopByCode, stopListDay, stopsAround } from './stop-list';
import { acceptableStopList, buildStopList, buildStopListInSlices, type StopListPackage } from './stop-list-build';

/** The stops MATO recorded around Piazza Castello and Porta Nuova, in the shape of its whole-list answer. */
const recorded = { stops: [areaCastello, areaPortaNuova].flatMap(area => area.data.stopsByRadius.edges.map(edge => edge.node.stop)) };
const CASTELLO = { latitude: 45.0709, longitude: 7.6858 };

test('the list keeps public codes, sorted lines and the leading mode, each stop once, without rail', () => {
  const list = buildStopList(recorded, '2026-12-19');
  const ids = list.stops.map(row => row[0]);
  assert.deepEqual(ids, [...new Set(ids)].sort(), 'each stop once, in a stable order');
  const castello = list.stops.find(row => row[0] === 'gtt:472')!;
  assert.deepEqual(castello.slice(0, 6), ['gtt:472', '472', 'CASTELLO', 7684940, 45070630, 'tram'], 'trams outrank buses at a shared stop');
  assert.deepEqual(castello[6].slice(0, 7), ['13', '13+', '15', '55', '56', '3990', 'N04']);
  assert.ok(ids.includes('4:45138') && ids.includes('3:000253'), 'other operators in MATO are listed too');
  assert.ok(!ids.some(id => id.startsWith('2:')), 'rail stays with Transitous');
  assert.ok(buildStopList(recorded, '2026-12-19', ['gtt']).stops.every(row => row[0].startsWith('gtt:')), 'the bundled copy keeps one operator');
  for (const unreadable of [null, {}, { stops: 'x' }, { stops: [] }, { stops: [{ gtfsId: 'gtt:1' }] }]) assert.throws(() => buildStopList(unreadable, '2026-12-19'));
});

test('the phone reads a fetched list a few hundred stops at a time and gets the same list', async () => {
  // Enough stops for several slices: the recorded ones under new identifiers.
  const many = { stops: Array.from({ length: 60 }, (_, copy) => recorded.stops.map(stop => ({ ...stop, gtfsId: `${stop.gtfsId}x${copy}` }))).flat() };
  let pauses = 0;
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms?: number) => { pauses++; return timer(run, ms); }) as typeof setTimeout;
  try {
    assert.deepEqual(await buildStopListInSlices(many, '2026-12-19'), buildStopList(many, '2026-12-19'));
  } finally { globalThis.setTimeout = timer; }
  assert.ok(pauses >= 3, `paused ${pauses} times`);
  await assert.rejects(buildStopListInSlices({ stops: 'x' }, '2026-12-19'));
  // Cancelled between two slices, the read stops instead of finishing the list.
  const leaving = new AbortController();
  const cut = buildStopListInSlices(many, '2026-12-19', leaving.signal);
  leaving.abort();
  await assert.rejects(cut, { name: 'AbortError' });
});

test('a fetched list is refused when it lost a fifth of its stops or GTT’s', () => {
  const full = buildStopList(recorded, '2026-12-19');
  assert.ok(acceptableStopList(full, buildStopList(recorded, '2026-12-12', ['gtt'])), 'the bundled copy grows into every operator');
  assert.ok(!acceptableStopList({ ...full, stops: full.stops.filter(row => !row[0].startsWith('gtt:')) }, full));
  assert.ok(!acceptableStopList({ ...full, stops: full.stops.slice(0, Math.floor(full.stops.length * 0.7)) }, full));
  assert.ok(acceptableStopList({ ...full, stops: full.stops.slice(2) }, full), 'a few stops come and go');
});

test('the bundled list holds every non-rail operator in MATO with a code, a line and a regional position', () => {
  const pack = readPack<StopListPackage>('transit-stops');
  assert.equal(pack.schemaVersion, 1);
  assert.match(pack.retrievedAt, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(pack.stops.length > 15_000 && pack.stops.length < 25_000, String(pack.stops.length));
  const ids = new Set<string>();
  const feeds = new Set<string>();
  for (const [id, code, name, x, y, mode, lines] of pack.stops) {
    assert.match(id, /^[A-Za-z0-9]{1,16}:[A-Za-z0-9_.-]{1,64}$/, id);
    assert.ok(!ids.has(id), id); ids.add(id);
    feeds.add(id.slice(0, id.indexOf(':')));
    assert.ok(code && code.length <= 16 && name.trim() && name.length <= 200, id);
    assert.ok(Number.isInteger(x) && Number.isInteger(y) && x > 6_500_000 && x < 9_300_000 && y > 43_500_000 && y < 46_500_000, id);
    assert.ok(mode === null || ['metro', 'tram', 'bus'].includes(mode), id);
    assert.ok(lines.length > 0 && lines.length <= 200 && lines.every(line => line && line.length <= 32), id);
  }
  assert.ok(feeds.has('gtt') && feeds.size >= 3, [...feeds].join(','));
});

test('nearby stops and a typed code are read from the list on the device, and follow a refreshed list', async () => {
  const near = stopsAround(CASTELLO, 300);
  assert.ok(near.length >= 4 && near.some(stop => stop.id.startsWith('gtt:')));
  assert.ok(stopsAround(CASTELLO, 1500).some(stop => stop.id === '4:45138'), 'other MATO operators are bundled too');
  assert.deepEqual(near.slice(0, 2).map(stop => stop.code).sort(), ['471', '472'], 'nearest first');
  assert.deepEqual(stopsAround(CASTELLO, 1500, Infinity, false).map(stop => stop.id).sort(), stopsAround(CASTELLO, 1500).map(stop => stop.id).sort(), 'unsorted radius lookup keeps the same stops');
  assert.deepEqual(stopsAround(CASTELLO, 300, 1).length, 1);
  assert.deepEqual(stopsAround({ latitude: 41.9, longitude: 12.5 }, 1500), [], 'nothing is invented far from the list');
  assert.deepEqual([stopByCode('472')?.name, stopByCode('472')?.mode], ['CASTELLO', 'tram']);
  assert.equal(stopByCode('999999'), null);
  assert.equal(stopByCode('gtt:472'), null, 'only a public code');
  assert.match(stopListDay(), /^\d{2}\/\d{2}\/\d{4}$/);
  const refreshed = buildStopList({
    stops: [...recorded.stops, { gtfsId: '4:999001', code: '999001', name: 'COLLAUDO', lat: 45.0709, lon: 7.6858, vehicleMode: 'BUS', routes: [{ shortName: 'QA1', mode: 'BUS' }] }],
  }, '2026-12-20');
  try {
    await storePack('transit-stops', refreshed);
    assert.equal(stopListDay(), '20/12/2026');
    assert.ok(stopsAround(CASTELLO, 100).some(stop => stop.id === '4:999001'), 'a refreshed stop list is read at once');
  } finally { discardStoredPacks(['transit-stops']); }
  assert.ok(!stopsAround(CASTELLO, 100).some(stop => stop.id === '4:999001'));
});
