import { useCallback } from 'react';
import type { Coordinate } from '../../domain/types';
import { createFeatureContext } from '../app/feature-context';
import { topTask } from '../app/task-model';
import type { TaskModel } from '../app/useTaskModel';
import { originUnavailableMessage, usableForOrigin } from './browsing-fix';
import type { DeviceLocation } from './useDeviceLocation';
import type { MapCamera } from './useMapCamera';

export interface MapModel {
  camera: MapCamera;
  location: DeviceLocation;
  /** Recentring must not silently replace an already chosen origin. */
  locate(target?: 'origin'): Promise<void>;
  /** Searches the visible area explicitly, closing detail tasks. */
  searchArea(): void;
  /** A user pan: cancels pending location intent and, without an origin, starts origin picking. */
  userPanned(coordinate: Coordinate, zoom?: number): void;
}

export function useMapModel({ tasks, camera, location }: { tasks: TaskModel; camera: MapCamera; location: DeviceLocation }): MapModel {
  const { dispatch, getState } = tasks;
  const locate = useCallback(async (target?: 'origin') => {
    camera.touch();
    const top = topTask(getState());
    const planning = top.kind === 'planner' && !top.mapPick && (target === 'origin' || (!top.origin.ready && !top.editing));
    if (planning) dispatch({ type: 'locateOrigin' });
    location.setMessage('');
    // The location hook centres the camera on the first fix, even one that arrives after the
    // permission dialog suspended this request. An explicit origin needs a precise grant.
    const outcome = await location.acquire({ recenter: true, precise: planning });
    if (!outcome) return;
    if ('coordinate' in outcome) {
      if (planning && !usableForOrigin(outcome, Date.now())) {
        dispatch({ type: 'originLocateFailed' });
        location.setMessage(originUnavailableMessage(outcome, Date.now()));
      } else if (planning) dispatch({ type: 'originLocated', coordinate: outcome.coordinate });
    } else {
      if (planning) dispatch({ type: 'originLocateFailed' });
      location.setMessage(outcome.error instanceof Error ? outcome.error.message : 'Posizione non disponibile. Puoi continuare a esplorare la mappa.');
    }
  }, [camera, location, getState, dispatch]);
  const searchArea = useCallback(() => {
    location.cancel();
    camera.searchHere();
    dispatch({ type: 'closeDetails' });
  }, [camera, location, dispatch]);
  const userPanned = useCallback((coordinate: Coordinate, zoom?: number) => {
    camera.userMoved(coordinate, zoom);
    location.cancel();
    const planner = topTask(getState());
    if (planner.kind === 'planner' && !planner.origin.ready && !planner.editing && !planner.mapPick) dispatch({ type: 'pickOrigin' });
  }, [camera, location, getState, dispatch]);
  return { camera, location, locate, searchArea, userPanned };
}

export const [MapProvider, useMapContext] = createFeatureContext<MapModel>('Map');
