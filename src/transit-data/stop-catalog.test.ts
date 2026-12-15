import assert from 'node:assert/strict';
import test from 'node:test';
import { timetableService } from './runtime';
import { adoptCatalog, catalogStop, catalogStopRoutes, catalogStops, catalogVersion, lineDirections, lineType, subscribeCatalog } from './stop-catalog';
import { fixturePackage, fixtureReader } from './test-support/fixture';

test('opening a downloaded board, realtime feed and alerts together reads and publishes the citywide catalog once', async () => {
  const bundled = await timetableService.current();
  const reader = fixtureReader();
  const calls = { stops: 0, lines: 0, routes: 0, patterns: 0, notifications: 0 };
  const tracked = {
    ...reader,
    stops: () => { calls.stops++; return reader.stops(); },
    stopRoutes: () => { calls.lines++; return reader.stopRoutes(); },
    routes: () => { calls.routes++; return reader.routes(); },
    boardingPatterns: () => { calls.patterns++; return reader.boardingPatterns(); },
  };
  const unsubscribe = subscribeCatalog(() => { calls.notifications++; });
  try {
    await Promise.all([adoptCatalog(tracked), adoptCatalog(tracked), adoptCatalog(tracked), adoptCatalog(tracked)]);
    await adoptCatalog(tracked);
    assert.deepEqual(calls, { stops: 1, lines: 1, routes: 1, patterns: 1, notifications: 1 });
    assert.equal(catalogVersion().packageHash, reader.meta.packageHash);
  } finally { unsubscribe(); await adoptCatalog(bundled.reader); }
});

test('downloaded timetables distinguish boarding from alert membership and keep representative directions', async () => {
  const bundled = await timetableService.current();
  const pkg = fixturePackage();
  pkg.trips.direction[pkg.trips.trip_id.indexOf('T2')] = 1;
  pkg.trips.headsign[pkg.trips.trip_id.indexOf('T2')] = 4;
  pkg.patterns[1]![2] = [0, 4, 0, 0]; // Line 10 calls at B for alighting only.
  try {
    await adoptCatalog(fixtureReader(pkg));
    assert.deepEqual(catalogStopRoutes('B'), ['10U', '4U']);
    assert.deepEqual(catalogStop('B')!.lines, ['4']);
    assert.deepEqual(catalogStopRoutes('D'), ['4U']);
    assert.deepEqual(catalogStop('D')!.lines, [], 'the terminal is still searchable but offers no boarding');
    assert.deepEqual(lineDirections(catalogStop('A')!, '4'), [
      { direction: 0, headsign: 'DELTA' }, { direction: 1, headsign: 'GAMMA' },
    ]);
  } finally { await adoptCatalog(bundled.reader); }
});

test('rebuilding a downloaded catalog agrees with the generated bundled stop index for every line', async () => {
  const bundled = await timetableService.current();
  const snapshot = () => catalogStops().map(stop => [
    stop.id, catalogStopRoutes(stop.id), stop.lines.map(line => [line, lineType(line), lineDirections(stop, line)]),
  ]);
  const expected = snapshot();
  try {
    await adoptCatalog({ ...bundled.reader, meta: { ...bundled.meta, packageHash: 'a'.repeat(64), source: 'downloaded' } });
    assert.deepEqual(snapshot(), expected);
  } finally { await adoptCatalog(bundled.reader); }
});

test('a failed shared catalog read is retryable, and a rollback invalidates a pending read even when the same package returns', async () => {
  const bundled = await timetableService.current();
  const reader = fixtureReader();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  try {
    const failing = { ...reader, stops: async () => { throw new Error('SQLITE_BUSY'); } };
    const readers = await Promise.allSettled([adoptCatalog(failing), adoptCatalog(failing)]);
    assert.deepEqual(readers.map(result => result.status), ['rejected', 'rejected']);
    const slow = { ...reader, stops: async () => { await blocked; return reader.stops(); } };
    const stale = adoptCatalog(slow);
    await adoptCatalog(bundled.reader);
    await adoptCatalog(reader);
    assert.equal(catalogVersion().packageHash, reader.meta.packageHash);
    let notifications = 0;
    const unsubscribe = subscribeCatalog(() => { notifications++; });
    try { release(); await stale; } finally { unsubscribe(); }
    assert.equal(notifications, 0, 'a superseded read cannot replace the catalog again');
  } finally { release(); await adoptCatalog(bundled.reader); }
});
