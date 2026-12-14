import type { Coordinate } from '../../domain/types';
import { FRESH_LOCATION_MS, STREET_ACCURACY_METERS, type CurrentLocation } from '../../platform/location-request';
import { toCoordinate } from './coordinates';

export const DISTANCE_FIX_MAX_AGE_MS = 5 * 60_000;

/** Accuracy is an uncertainty radius in metres, never a promise that the device is at the centre. */
export interface BrowsingFix {
  coordinate: Coordinate;
  accuracy: number | null;
  fixedAt: number;
}

export function browsingFix(position: CurrentLocation): BrowsingFix {
  const { accuracy } = position;
  return {
    coordinate: toCoordinate(position.coordinate),
    fixedAt: position.timestamp,
    accuracy: accuracy && accuracy > 0 && Number.isFinite(accuracy) ? accuracy : null,
  };
}

export function isCurrentFix(fix: BrowsingFix | null, now: number): fix is BrowsingFix {
  return !!fix && now >= fix.fixedAt && now - fix.fixedAt < DISTANCE_FIX_MAX_AGE_MS;
}

/** Street-level estimates only. A coarse permission can be kilometres off. */
export function usableForDistances(fix: BrowsingFix | null, now: number): boolean {
  return isCurrentFix(fix, now) && fix.accuracy !== null && fix.accuracy > 0 && fix.accuracy <= STREET_ACCURACY_METERS;
}

/** A chosen route starts from a recent sample, never the older dot shown while browsing. */
export function usableForOrigin(fix: BrowsingFix, now: number): boolean {
  return usableForDistances(fix, now) && now - fix.fixedAt < FRESH_LOCATION_MS;
}

export const IMPRECISE_ORIGIN = 'Posizione imprecisa. Scegli la partenza sulla mappa o cercala.';
export function originUnavailableMessage(fix: BrowsingFix, now: number): string {
  return usableForDistances(fix, now)
    ? 'Posizione non aggiornata. Riprova oppure scegli la partenza sulla mappa.'
    : IMPRECISE_ORIGIN;
}

/** Keep the likely area visible on a compact map instead of zooming into an arbitrary street. */
export function locationZoom(fix: BrowsingFix): number {
  const radius = fix.accuracy ?? 2500;
  const metresPerWorld = 40_075_016 * Math.cos(fix.coordinate.latitude * Math.PI / 180);
  return Math.max(3, Math.min(15, Math.log2(metresPerWorld * 100 / (512 * Math.max(1, radius)))));
}
