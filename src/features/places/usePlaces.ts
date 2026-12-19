import { useCallback, useEffect, useMemo, useState } from 'react';
import { Keyboard } from 'react-native';
import type { Place } from '../../domain/types';
import { loadSavedPlaces, removeSavedPlace, renameSavedPin, savePlace, updateSavedDetails } from '../../services';
import { separatePinNames, type PersonalNotes, type PinNames, type PlaceRole, type SavedPlace } from '../../services/pin-names';
import type { PersonalChange } from '../../services/saved-place';
import { disputedPin } from '../../services/branch-review';
import { createFeatureContext } from '../app/feature-context';
import type { AppFeedback } from '../app/feedback';
import { topTask } from '../app/task-model';
import { useTaskTransitions, type TaskModel } from '../app/useTaskModel';
import type { DeviceLocation } from '../map/useDeviceLocation';
import type { MapCamera } from '../map/useMapCamera';

export interface Places {
  /** Places saved on this device. */
  saved: Place[];
  /** null until the local privacy filter is available. */
  pinNames: PinNames | null;
  /** Home or work, private notes and lists by place id. null until the saved list is read. */
  notes: PersonalNotes | null;
  /** The saved places marked as home and work. */
  roles: Partial<Record<PlaceRole, Place>>;
  readFailed: boolean;
  reload(): void;
  /** The private text being edited: a pin's name, or a saved place's note or list. */
  editing: PrivateEdit | null;
  edit(target: PrivateEdit | null): void;
  renamePin(id: string, value: string): Promise<void>;
  /** Rejects when the device cannot store the change. */
  updateDetails(id: string, change: PersonalChange): Promise<void>;
  /** Reads the list again after a restored backup. */
  refresh(): Promise<void>;
  isSaved(id: string): boolean;
  toggleSaved(place: Place): Promise<void>;
  /** Shows a place's details and focuses it, replacing other detail tasks. */
  openPlace(place: Place): void;
}

export interface PrivateEdit { id: string; field: 'name' | 'note' | 'list' }

export function usePlaces({ tasks, camera, location, feedback }: {
  tasks: TaskModel; camera: MapCamera; location: DeviceLocation; feedback: AppFeedback;
}): Places {
  const [rows, setSaved] = useState<SavedPlace[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const { saved, names, notes } = useMemo(() => separatePinNames(rows ?? []), [rows]);
  const roles = useMemo(() => {
    const found: Partial<Record<PlaceRole, Place>> = {};
    for (const place of saved) {
      const role = notes.get(place.id)?.role;
      if (role) found[role] = place;
    }
    return found;
  }, [saved, notes]);
  const [editing, edit] = useState<PrivateEdit | null>(null);
  useTaskTransitions(tasks, (_, next) => {
    const top = topTask(next);
    if (editing && (top.kind !== 'place' || top.place.id !== editing.id)) {
      Keyboard.dismiss();
      edit(null);
    }
  });
  const { report } = feedback;
  const reload = useCallback(() => {
    setReadFailed(false);
    loadSavedPlaces()
      .then(setSaved)
      .catch(() => {
        setReadFailed(true);
        report('Luoghi salvati non disponibili. La ricerca resta locale per proteggere i nomi privati.');
      });
  }, [report]);
  useEffect(reload, [reload]);
  const isSaved = useCallback((id: string) => saved.some(item => item.id === id), [saved]);
  const renamePin = useCallback(async (id: string, value: string) => {
    setSaved(await renameSavedPin(id, value));
  }, []);
  const updateDetails = useCallback(async (id: string, change: PersonalChange) => {
    setSaved(await updateSavedDetails(id, change));
  }, []);
  const refresh = useCallback(async () => { setSaved(await loadSavedPlaces()); }, []);
  const toggleSaved = useCallback(async (place: Place) => {
    try {
      setSaved(await (saved.some(item => item.id === place.id) ? removeSavedPlace(place.id) : savePlace(place)));
    } catch {
      report('Salvataggio non riuscito. Riprova.');
    }
  }, [saved, report]);
  const { dispatch } = tasks;
  const openPlace = useCallback((place: Place) => {
    // An explicit choice outranks a pending location fix.
    location.cancel();
    Keyboard.dismiss();
    dispatch({ type: 'openPlace', place });
    if (disputedPin(place)) camera.touch();
    else camera.focus(place.coordinate, place);
  }, [camera, location, dispatch]);
  return { saved, pinNames: rows ? names : null, notes: rows ? notes : null, roles, readFailed: !rows && readFailed, reload,
    editing, edit, renamePin, updateDetails, refresh, isSaved, toggleSaved, openPlace };
}

export const [PlacesProvider, usePlacesContext] = createFeatureContext<Places>('Places');
