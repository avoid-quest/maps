import { useMemo } from 'react';
import type { Coordinate, Place, SearchPolicy } from '../../domain/types';
import type { PinNames } from '../../services/pin-names';
import { endpointStops, stopAsPlace } from '../../services/transit-search';
import { useAppActive } from '../app/useAppActive';
import type { DeviceLocation } from '../map/useDeviceLocation';
import { stopsAfter } from './search-rows';
import { usePlaceResults } from './usePlaceResults';

export interface PlaceLookup {
  center: Coordinate;
  places: Place[];
  policy: SearchPolicy;
  searching: boolean;
  error: string;
  onlineLookup: boolean;
  onlinePaused: boolean;
  warning: string;
  submit(): void;
  retry(): void;
}

/** Prefer addresses and places over incidental stop-name matches unless transit was requested. */
export function usePlaceLookup(query: string, center: Coordinate, active: boolean, saved: readonly Place[], location?: DeviceLocation, resumed = false, pinNames?: PinNames | null): PlaceLookup {
  const appActive = useAppActive(visible => { if (!visible) suspend(); });
  const { center: origin, result, transit, policy, searching, onlineLookup, onlinePaused, error, submit, retry, suspend } = usePlaceResults(query.trim(), center, active && appActive, saved, '', location, resumed, pinNames);
  const places = useMemo(() => {
    const stops = endpointStops(transit).map(stop => stopAsPlace(stop, transit.line?.name));
    const split = Math.min(7, stopsAfter(result.places, transit, query.trim()));
    return [...result.places.slice(0, split), ...stops, ...result.places.slice(split)].slice(0, 10);
  }, [result.places, transit, query]);
  const outside = !places.length && result.coverage.extent === 'outside';
  const warning = [outside && 'Zona fuori copertura. Prova il nome o l’indirizzo del luogo.',
    ...result.warnings].filter(Boolean).join(' ');
  return { center: origin, places, policy, searching, onlineLookup, onlinePaused, error, warning, submit: error ? retry : submit, retry };
}
