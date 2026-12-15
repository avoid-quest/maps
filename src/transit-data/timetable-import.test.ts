import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeBoard } from './board';
import { validatePackage } from './package-format';
import { INITIAL_REFRESH_STATE } from './refresh-policy';
import { createSqlReader, importPackage, readMeta, validateDatabase } from './timetable-db';
import { fixturePackage, fixtureReader, rome } from './test-support/fixture';
import { createBunDriver } from './test-support/sqlite-driver';

test('bounded SQLite imports preserve names, IDs, timings, repeated stops and shared lines', async () => {
  const pkg = fixturePackage();
  pkg.stops[0]![1] = '0001';
  pkg.stops[0]![2] = 'Piazza d’Alba — "capolinea"\n🚌';
  pkg.stops[0]![3] = 45.0703125;
  pkg.headsigns[0] = "L'Orto'); DROP TABLE trip; --";
  pkg.headsigns[3] = 'Destinazione lunga '.repeat(16);
  pkg.vectors[0]![1] = [15, 0, 30, 24];
  const memory = fixtureReader(validatePackage(pkg));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gtt-import-'));
  const db = await createBunDriver(directory).open('candidate.db');
  try {
    let writes = 0;
    const run = db.run;
    db.run = async (sql, params = []) => {
      writes++;
      assert.equal(params.length, 1, 'one bound parameter per batch');
      assert.ok(typeof params[0] === 'string' && params[0].length < 256 * 1024, 'repeated long fields stay in small batches');
      assert.ok(!sql.includes(pkg.headsigns[0]!), 'the timetable never becomes executable SQL');
      await run(sql, params);
    };
    await importPackage(db, pkg, memory.meta);
    assert.ok(writes < 40, 'thousands of trips only need a few native calls');
    await validateDatabase(db, pkg);
    const sql = createSqlReader(db, await readMeta(db));
    assert.deepEqual(sql.meta, memory.meta);
    assert.equal(sql.meta.maxTripSeconds, 540 + 24);
    assert.equal(sql.meta.maxEventSeconds, 25 * 3600 + 1800 + 540 + 24);
    assert.deepEqual(await sql.stop('A'), await memory.stop('A'));
    assert.deepEqual(await sql.stopVisits('A'), await memory.stopVisits('A'));
    assert.deepEqual(await sql.vectors([0, 1, 2]), await memory.vectors([0, 1, 2]));
    const ids = ['T1', 'FQ', 'FQX', 'X02049', 'X04999'];
    assert.deepEqual(await sql.trips(ids), await memory.trips(ids));
    const lines = await memory.stopRoutes();
    assert.equal(lines.get('F0')?.length, 50, 'all lines sharing a pattern are kept');
    assert.deepEqual(await sql.stopRoutes(), lines);
    assert.deepEqual(await memory.stopRoutes(), lines);
    const patterns = await sql.boardingPatterns();
    assert.deepEqual(patterns, await memory.boardingPatterns());
    assert.deepEqual(patterns.find(row => row.routeId === '10U')?.stopIds, ['A', 'B', 'A'], 'repeated boarding visits survive');
    assert.deepEqual(patterns.find(row => row.routeId === '4U' && row.headsign === 'GAMMA')?.stopIds, ['A'], 'exclude no-pickup and terminal visits');
    const lookup = (start: number) => ({ routeId: '4U', direction: 0, shapeId: '4A', start });
    const arrival = lookup(8 * 3600); const departure = lookup(8 * 3600 + 15);
    for (const identities of [[], [arrival], [departure], [arrival, departure]]) {
      const actual = await memory.tripsByIdentity(identities);
      assert.deepEqual(actual.map(trip => trip.tripId), identities.length ? ['T1'] : []);
      assert.deepEqual(await sql.tripsByIdentity(identities), actual);
    }
  } finally {
    await db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('equal-time departures stay in the same order and within the row limit when the reader changes', async () => {
  const pkg = fixturePackage();
  pkg.trips.trip_id[0] = 'Z9';
  pkg.trips.start[1] = pkg.trips.start[0]!;
  pkg.trips.start[pkg.trips.trip_id.indexOf('DROP1')] = pkg.trips.start[0]!;
  pkg.headsigns[4] = 'ALFA';
  const reader = fixtureReader(pkg);
  const at = rome('20261021', '07:55');
  const options = { refresh: INITIAL_REFRESH_STATE, limit: 2 };
  const first = await composeBoard(reader, 'A', at, options);
  const next = await composeBoard({
    ...reader,
    tripsForPatterns: async (...args) => (await reader.tripsForPatterns(...args)).reverse(),
  }, 'A', at, options);
  assert.deepEqual(first.rows.map(row => row.gtt.tripId), ['DROP1', 'T2']);
  assert.deepEqual(next.rows, first.rows);
});
