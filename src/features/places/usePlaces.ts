import { useCallback, useEffect, useMemo, useState } from 'react';
import { Keyboard } from 'react-native';
import type { Place } from '../../domain/types';
import { loadSavedPlaces, removeSavedPlace, renameSavedPin, savePlace } from '../../services';
import { separatePinNames, type PinNames, type SavedPlace } from '../../services/pin-names';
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
  readFailed: boolean;
  reload(): void;
  naming: string | null;
  editPin(id: string | null): void;
  renamePin(id: string, value: string): Promise<void>;
  isSaved(id: string): boolean;
  toggleSaved(place: Place): Promise<void>;
  /** Shows a place's details and focuses it, replacing other detail tasks. */
  openPlace(place: Place): void;
}

export function usePlaces({ tasks, camera, location, feedback }: {
  tasks: TaskModel; camera: MapCamera; location: DeviceLocation; feedback: AppFeedback;
}): Places {
  const [rows, setSaved] = useState<SavedPlace[] | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const { saved, names } = useMemo(() => separatePinNames(rows ?? []), [rows]);
  const [naming, editPin] = useState<string | null>(null);
  useTaskTransitions(tasks, (_, next) => {
    const top = topTask(next);
    if (naming && (top.kind !== 'place' || top.place.id !== naming)) {
      Keyboard.dismiss();
      editPin(null);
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
  return { saved, pinNames: rows ? names : null, readFailed: !rows && readFailed, reload,
    naming, editPin, renamePin, isSaved, toggleSaved, openPlace };
}

export const [PlacesProvider, usePlacesContext] = createFeatureContext<Places>('Places');
