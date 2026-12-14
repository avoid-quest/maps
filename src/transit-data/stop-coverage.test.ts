import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { composeBoard } from './board';
import { indexFeed } from './realtime';
import { INITIAL_REFRESH_STATE } from './refresh-policy';
import { stopCoverageNotice } from './stop-coverage';
import { fixturePackage, fixtureReader, rome } from './test-support/fixture';
import { createBunDriver } from './test-support/sqlite-driver';
import { checkDatabase, createSqlReader, importPackage, readMeta } from './timetable-db';

const options = { refresh: INITIAL_REFRESH_STATE, updatesConfigured: false };

// Most services end weeks before the package. The metro calendar continues.
function limitedService() {
  const pkg = fixturePackage();
  pkg.services[0]![3] = '20261108'; // Sunday, including a 25:30 tram
  pkg.services[2]![3] = '20261106'; // Friday
  pkg.services.push(['METRO', 127, '20261020', '20261130', [], []]);
  pkg.trips.service[pkg.trips.trip_id.indexOf('MET1')] = pkg.services.length - 1;
  return pkg;
}

test('calendar coverage follows the stop, and keeps the last overnight departures', async () => {
  const reader = fixtureReader(limitedService());
  for (const [date, time] of [['20261101', '13:00'], ['20261102', '07:55'], ['20261108', '08:00'], ['20261109', '01:15']] as const) {
    const board = await composeBoard(reader, 'A', rome(date, time), options);
    assert.equal(board.schedule.coverage, 'covered');
    assert.deepEqual(board.notices, []);
    if (time === '01:15') assert.equal(board.rows[0]?.gtt.tripId, 'TLATE');
  }
  const at = rome('20261109', '08:00');
  const expired = await composeBoard(reader, 'A', at, options);
  assert.equal(expired.schedule.coverage, 'partial');
  assert.deepEqual(expired.rows, []);
  assert.equal(expired.notices[0]?.code, 'schedule-partial');
  assert.match(expired.notices[0]!.text, /08\/11\/2026.*fermata/);
  const metro = await composeBoard(reader, 'M1', at, options);
  assert.equal(metro.schedule.coverage, 'covered');
  assert.equal(metro.rows[0]?.line, 'M1');
  assert.deepEqual(metro.notices, []);
  const outside = await composeBoard(reader, 'A', rome('20261202', '08:00'), options);
  assert.equal(outside.schedule.coverage, 'outside');
  assert.deepEqual(outside.notices.map(n => n.code), ['schedule-outside-coverage']);
});

test('a later exception keeps a line covered and a filter checks only its own calendar', async () => {
  const pkg = limitedService();
  const line = pkg.trips.trip_id.indexOf('L1');
  pkg.services.push(['EXTRA', 0, '', '', ['20261102', '20261116'], []]);
  pkg.trips.service[line] = pkg.services.length - 1;
  const reader = fixtureReader(pkg);
  const at = rome('20261109', '08:00');
  assert.deepEqual((await composeBoard(reader, 'A', at, options)).notices, [], 'one ended line of two is not a majority');
  assert.deepEqual((await composeBoard(reader, 'A', at, { ...options, line: '10' })).notices, []);
  assert.match((await composeBoard(reader, 'A', at, { ...options, line: '4' })).notices[0]!.text, /linea 4/);
  assert.equal((await composeBoard(reader, 'A', rome('20261116', '08:00'), options)).rows[0]?.line, '10');
});

test('calendar bounds group route variants, skip drop-off visits and ignore removed dates', async () => {
  const pkg = limitedService();
  const drop = pkg.trips.trip_id.indexOf('DROP1');
  pkg.routes.push(['4B', 'U', 0, '4', 'Tram 4']);
  pkg.trips.route[drop] = pkg.routes.length - 1;
  pkg.services.push(['SPECIAL', 0, '', '', ['20261116'], ['20261130']]);
  pkg.trips.service[drop] = pkg.services.length - 1;
  // Only weekdays, ending on Friday. No alarm during a quiet weekend.
  pkg.trips.service[pkg.trips.trip_id.indexOf('L1')] = 2;
  const reader = fixtureReader(pkg);
  assert.deepEqual(await reader.boardingCalendarEnds('A'), new Map([['4', '20261116'], ['10', '20261106']]));
  assert.deepEqual(await reader.boardingCalendarEnds('B'), new Map([['4', '20261108'], ['10', '20261106']]));
  assert.deepEqual((await composeBoard(reader, 'B', rome('20261108', '08:00'), { ...options, line: '10' })).notices, []);
  const at = rome('20261109', '08:00');
  assert.equal((await composeBoard(reader, 'A', at, options)).schedule.coverage, 'covered');
  assert.equal((await composeBoard(reader, 'B', at, options)).schedule.coverage, 'partial');
});

test('failed coverage lookup retains rows, retries on refresh and shares a lookup across filters', async () => {
  const pkg = limitedService();
  pkg.patterns[2]![0][0] = 0;
  const reader = fixtureReader(pkg);
  const dates = reader.boardingCalendarEnds;
  let queries = 0;
  reader.boardingCalendarEnds = async id => {
    if (++queries === 1) throw new Error('Temporary SQLite error');
    return dates(id);
  };
  const at = rome('20261109', '08:00');
  const first = await composeBoard(reader, 'A', at, options);
  assert.equal(first.rows[0]?.line, 'M1');
  assert.equal(first.schedule.coverage, 'unknown');
  assert.equal(first.notices[0]?.code, 'schedule-unknown');
  const [whole, filtered] = await Promise.all([
    stopCoverageNotice(reader, 'A', undefined, at),
    stopCoverageNotice(reader, 'A', 'M1', at),
  ]);
  assert.equal(whole?.coverage, 'partial');
  assert.equal(filtered, undefined);
  const next = await composeBoard(reader, 'A', at, options);
  assert.deepEqual(next.rows, first.rows);
  assert.equal(next.schedule.coverage, 'partial');
  assert.equal(queries, 2);
});

test('partial schedules retain usable rows, agree after SQLite import and reset with a new reader', async () => {
  const pkg = limitedService();
  // A third public line serves A as well as both lines with ended calendars.
  pkg.patterns[2]![0][0] = 0;
  const reader = fixtureReader(pkg);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gtt-coverage-'));
  const db = await createBunDriver(directory).open('candidate.db');
  const at = rome('20261109', '08:00');
  try {
    await importPackage(db, pkg, reader.meta);
    const sql = createSqlReader(db, await readMeta(db));
    for (const stop of ['A', 'B', 'C', 'D', 'E', 'F0']) {
      assert.deepEqual(await sql.boardingCalendarEnds(stop), await reader.boardingCalendarEnds(stop), stop);
    }
    assert.deepEqual(await sql.boardingCalendarEnds('D'), new Map(), 'no departure at the terminal');
    const first = await composeBoard(reader, 'A', at, options);
    const next = await composeBoard(sql, 'A', at, options);
    assert.deepEqual(next, first);
    assert.match(first.notices[0]!.text, /2 linee su 3/);
    assert.equal(first.rows[0]?.line, 'M1');
    assert.equal(first.schedule.coverage, 'partial');
    const snapshot = indexFeed({
      header: { gtfsRealtimeVersion: '2.0', timestamp: at / 1000 },
      entity: [{ id: 'm', tripUpdate: {
        trip: { tripId: 'MET1', startDate: '20261109' }, timestamp: at / 1000,
        stopTimeUpdate: [{ stopSequence: 1, departure: { delay: 90 } }],
      } }],
    }, at);
    const live = await composeBoard(sql, 'A', at, { ...options, realtime: { snapshot } });
    assert.equal(live.schedule.coverage, 'partial');
    assert.equal(live.rows[0]?.realtimeState, 'realtime-with-source-time');
    assert.equal(live.rows[0]?.predictedAt, rome('20261109', '08:05') + 90_000);
    assert.equal((await composeBoard(fixtureReader(), 'A', at, options)).schedule.coverage, 'covered');
    // Databases installed by older builds keep working without a migration or reimport.
    await db.exec(`DROP INDEX service_last_addition;
      DROP INDEX trip_by_pattern;
      CREATE INDEX trip_by_pattern ON trip (pattern_id, service_id, start_seconds);`);
    await checkDatabase(db);
    const existing = createSqlReader(db, await readMeta(db));
    assert.deepEqual(await composeBoard(existing, 'A', at, options), first);
  } finally {
    await db.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
