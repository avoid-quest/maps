import { Directory, File } from 'expo-file-system';

export class FileTooLarge extends Error {}

/** Backing out of Android's picker is a choice, not a failure. */
function cancelled(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return /cancel/i.test(`${typeof code === 'string' ? code : ''} ${typeof message === 'string' ? message : ''}`);
}
async function picked<T>(pick: () => Promise<T>): Promise<T | null> {
  try { return await pick(); } catch (error) { if (cancelled(error)) return null; throw error; }
}

/**
 * Asks Android for a folder and writes one new file there. The system picker grants access to that
 * folder only, so the app needs no storage permission. Resolves false when the user backs out.
 */
export async function saveTextFile(name: string, text: string): Promise<boolean> {
  const folder = await picked(() => Directory.pickDirectoryAsync());
  if (!folder) return false;
  folder.createFile(name, 'application/json').write(text);
  return true;
}

/** Android's file picker. Any type is offered: file managers disagree on what a .json file is. Null when the user backs out. */
export async function pickTextFile(maximumBytes: number): Promise<string | null> {
  const choice = await picked(() => File.pickFileAsync(undefined, '*/*'));
  const file = Array.isArray(choice) ? choice[0] : choice;
  if (!file) return null;
  // Never read a huge unrelated file into memory: the caller reports it as too large.
  if (file.size > maximumBytes) throw new FileTooLarge();
  return file.text();
}
