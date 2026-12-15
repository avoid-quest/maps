import assert from 'node:assert/strict';
import test from 'node:test';
import { isLegacyTimetableFile } from './legacy-timetable-files';

test('only the timetable files earlier versions created are removed after an upgrade', () => {
  for (const name of [
    'gtt-registry.db', 'gtt-remap.db', 'gtt-0123456789abcdef-1.db', 'gtt-0123456789abcdef-12.db',
    'gtt-registry.db-wal', 'gtt-remap.db-shm', 'gtt-0123456789abcdef-1.db-journal',
  ]) assert.equal(isLegacyTimetableFile(name), true, name);
  for (const name of [
    'gtt-registry.db.bak', 'gtt-0123456789ABCDEF-1.db', 'gtt-0123-1.db', 'xgtt-remap.db', 'gtt-remap.sqlite',
    'mbgl-offline.db', 'RKStorage', 'gtt-registry', 'gtt-.db',
  ]) assert.equal(isLegacyTimetableFile(name), false, name);
});
