import { ORIGIN_LABELS } from '../domain/route-endpoints';
import type { Place } from '../domain/types';
import { pointAsPlace } from './coordinate-query';

/** A personal name belongs only to the favourites row. Neither the Place
 * we send to other apps nor an itinerary snapshot should carry it. */
export type SavedPlace = Place & { pinName?: string };
export type PinNames = ReadonlyMap<string, string>;
export const MAX_PIN_NAME = 64;

export function canonicalPin(place: Place) {
  return place.id.startsWith('point:') && place.id === pointAsPlace(place.coordinate).id;
}

export function pinName(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const name = value.replace(/\s+/gu, ' ').trim().normalize('NFC');
  if (name.length > MAX_PIN_NAME || /[\u007F-\u009F\u202A-\u202E\u2066-\u2069]/.test(name)
    || !name.replace(/[\s\u200B-\u200F\u2060\uFEFF]/g, '')) return;
  for (const char of name) {
    const code = char.codePointAt(0)!;
    if (code < 32 || (code >= 0xD800 && code <= 0xDFFF)) return;
  }
  // A fixed pin must never look like the device's live position.
  if (Object.values(ORIGIN_LABELS).some(label => label.toLowerCase() === name.toLowerCase())) return;
  return name;
}

export function separatePinNames(rows: readonly SavedPlace[]) {
  const names = new Map<string, string>();
  const saved = rows.map(row => {
    if (!row.pinName) return row;
    const { pinName, ...place } = row;
    names.set(place.id, pinName);
    return place;
  });
  return { saved, names };
}
