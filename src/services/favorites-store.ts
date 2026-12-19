import type { Place } from '../domain/types';
import { ServiceError } from './network';
import type { SavedPlace } from './pin-names';
import { withinBytes } from './saved-travel';
import { keepPersonal, mergedRows, personalRows, renamedPinRows, savedPlace, savedPlaces, withoutPlace, type PersonalChange } from './saved-place';

/** The list is one stored value, and Android cannot read back one near 2 MB. */
const MAX_SAVED_BYTES = 1_500_000;

const KEY = '@avoid-maps/favorites-v1';
interface Storage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<unknown>;
}

export function createFavoritesStore(storage: Storage, onFailure: (state: 'read-failed' | 'write-failed') => void) {
  // Reads join the same queue as writes. A slow startup read cannot publish an
  // older list after a successful save, and a failed operation never poisons the queue.
  let pending = Promise.resolve();
  function enqueue<T>(operation: () => Promise<T>) {
    const task = pending.then(operation);
    pending = task.then(() => undefined, () => undefined);
    return task;
  }

  async function readRows(): Promise<unknown[]> {
    try {
      const raw = await storage.getItem(KEY);
      if (raw === null) return [];
      const rows: unknown = JSON.parse(raw);
      if (Array.isArray(rows)) return rows;
    } catch { /* Do not forward storage errors or JSON excerpts. */ }
    onFailure('read-failed');
    throw new ServiceError('Impossibile leggere i luoghi salvati sul dispositivo.');
  }

  function mutate(change: (rows: unknown[]) => unknown[] | undefined): Promise<SavedPlace[]> {
    return enqueue(async () => {
      const rows = await readRows();
      // Keep every unrelated v1 row, including unknown fields and entries we
      // cannot show. Never persist the filtered list used by search and the UI.
      const next = change(rows);
      if (!next) throw new ServiceError('Nome o segnaposto non valido.', 'invalid');
      if (next === rows) return savedPlaces(rows);
      const value = JSON.stringify(next);
      // A removal always goes through; anything else is refused while the list can still be read back.
      if (next.length >= rows.length) {
        try { withinBytes(value, MAX_SAVED_BYTES); } catch { throw new ServiceError('Troppi luoghi salvati per questo dispositivo.', 'invalid'); }
      }
      try {
        await storage.setItem(KEY, value);
      } catch {
        onFailure('write-failed');
        throw new ServiceError('Impossibile salvare i luoghi sul dispositivo.');
      }
      return savedPlaces(next);
    });
  }

  return {
    loadSavedPlaces: () => enqueue(async () => savedPlaces(await readRows())),
    savePlace(value: Place) {
      const place = savedPlace(value, 'write');
      if (!place) return Promise.reject(new ServiceError('Dati del luogo non validi.', 'invalid'));
      return mutate(rows => [keepPersonal(rows, place), ...withoutPlace(rows, place.id)]);
    },
    removeSavedPlace(id: string) {
      if (typeof id !== 'string' || !id.trim()) return Promise.reject(new ServiceError('Luogo non valido.', 'invalid'));
      return mutate(rows => {
        const next = withoutPlace(rows, id);
        return next.length === rows.length ? rows : next;
      });
    },
    renameSavedPin(id: string, value: string) {
      return mutate(rows => renamedPinRows(rows, id, value));
    },
    /** Home or work, a private note, a list. They never leave the favourites row. */
    updateSavedDetails(id: string, change: PersonalChange) {
      return mutate(rows => personalRows(rows, id, change));
    },
    /**
     * Adds rows from a backup. A place already saved keeps its row and position, and gains only
     * the personal fields it lacks; nothing stored is removed or overwritten.
     */
    importRows(incoming: readonly unknown[]) {
      return mutate(rows => mergedRows(rows, incoming));
    },
  };
}
