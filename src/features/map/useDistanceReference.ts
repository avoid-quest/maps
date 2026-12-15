import { useMemo } from 'react';
import type { Coordinate } from '../../domain/types';
import { distanceReference, type DistanceReference } from './distance-reference';
import { useMapContext } from './useMapModel';

/** The reference for list distances: the device when its fix is fresh, else the centre the map shows now. */
export function useDistanceReference(context: 'map' | 'search' = 'map', center?: Coordinate): DistanceReference {
  const { location, camera } = useMapContext();
  // The location owner expires the fix once. Hundreds of rows need no individual interval.
  const { coordinate, fixedAt, accuracy } = location;
  const searchCenter = context === 'search' ? center ?? camera.searchCenter : undefined;
  const viewCenter = searchCenter ?? camera.viewCenter;
  return useMemo(() => distanceReference({ device: coordinate, fixedAt, accuracy, now: Date.now(), mapCenter: viewCenter, searchCenter }), [coordinate, fixedAt, accuracy, viewCenter, searchCenter]);
}
