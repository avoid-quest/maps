import type { Coordinate, RoutePlan, TransitTime, TravelMode } from './types';

/** Road plans ignore the time control last used in Mezzi. */
export function routeQueryKey({ from, to, mode, transitTime }: {
  from: Coordinate; to: Coordinate; mode: TravelMode; transitTime?: TransitTime;
}): string {
  const time = mode === 'transit' && transitTime?.kind !== 'now' ? transitTime : undefined;
  return JSON.stringify([from.latitude, from.longitude, to.latitude, to.longitude, mode,
    time?.kind ?? 'now', time && 'date' in time ? time.date : '', time && 'time' in time ? time.time : '']);
}

/** Refreshing a road may change its geometry. A different transit departure
 * for the very same query is a separate trip. */
export function journeyKeyForPlan(queryKey: string, plan: Pick<RoutePlan, 'id' | 'mode'>) {
  return plan.mode === 'transit' ? queryKey + ':' + plan.id : queryKey;
}

/** Endpoints become fixed coordinates when a plan is saved, including a
 * device position swapped into the destination field. */
export const ORIGIN_LABELS = {
  unset: 'Scegli sulla mappa',
  device: 'La tua posizione',
  initial: 'Posizione iniziale',
  savedDevice: 'Posizione al salvataggio',
  map: 'Punto sulla mappa',
  replan: 'La tua posizione alla richiesta di aggiornamento',
} as const;

export function savedEndpointLabel(value: string) {
  return value === ORIGIN_LABELS.device ? ORIGIN_LABELS.savedDevice : value;
}
