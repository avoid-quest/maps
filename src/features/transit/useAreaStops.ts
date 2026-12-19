import { useMemo, useSyncExternalStore } from 'react';
import type { Coordinate, Stop } from '../../domain/types';
import { dataUpdates } from '../../services/data-updates';
import { stopsAround } from '../../services/stop-list';

/** How far around a point stops count as nearby. */
export const AREA_RADIUS_METERS = 1500;
/** Typed text must stop changing before MATO is asked for a line. Tests shorten it. */
export const lookupDelays = { typingMs: 300 };

const revision = () => dataUpdates.getSnapshot().revision;
/** Changes when the phone replaces its stop list, so what was read from it is read again. */
export const useStopListRevision = () => useSyncExternalStore(dataUpdates.subscribe, revision, revision);

/** Stops around a point, nearest first (unless `sorted` is false), from the list on the device: no request is made. */
export function useAreaStops(center: Coordinate | null, radiusMeters = AREA_RADIUS_METERS, sorted = true): Stop[] {
  const list = useStopListRevision();
  const latitude = center?.latitude, longitude = center?.longitude;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `list` stands for the stop list read inside.
  return useMemo(() => latitude === undefined || longitude === undefined ? [] : stopsAround({ latitude, longitude }, radiusMeters, Infinity, sorted), [latitude, longitude, radiusMeters, sorted, list]);
}
