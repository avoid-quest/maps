/**
 * Earlier versions imported a bundled GTT timetable into SQLite and kept downloaded packages.
 * Transit data now comes live from MATO, so these files are dead weight after an upgrade.
 * Match only the exact names that code created: the registry, the trip remap and each
 * hashed timetable database, with SQLite's journal sidecars.
 */
const LEGACY_DATABASE = /^gtt-(?:registry|remap|[0-9a-f]{16}-\d+)\.db(?:-wal|-shm|-journal)?$/;

export const isLegacyTimetableFile = (name: string) => LEGACY_DATABASE.test(name);

/** Delay after launch, so the cleanup never competes with the first map frame. */
export const LEGACY_CLEANUP_DELAY_MS = 5_000;
