import { Directory, Paths } from 'expo-file-system';
import { isLegacyTimetableFile } from './legacy-timetable-files';

/** Removes the timetable databases and packages an earlier version left in app storage.
 * Expo SQLite kept its databases in files/SQLite. A failure is retried on a later launch. */
export async function removeLegacyTimetable(): Promise<void> {
  try {
    const packages = new Directory(Paths.document, 'gtt-packages');
    if (packages.exists) packages.delete();
    const databases = new Directory(Paths.document, 'SQLite');
    if (!databases.exists) return;
    for (const entry of databases.list()) {
      if (isLegacyTimetableFile(entry.name)) entry.delete();
    }
    if (databases.list().length === 0) databases.delete();
  } catch {
    // Storage is left as it was; the next launch tries again.
  }
}
