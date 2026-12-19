import { ORIGIN_LABELS } from '../domain/route-endpoints';
import type { Place } from '../domain/types';
import { pointAsPlace } from './coordinate-query';

export type PlaceRole = 'home' | 'work';
/** What the user wrote about a saved place: which one is home or work, a note and a list. */
export interface PlaceNotes { role?: PlaceRole; note?: string; list?: string }
/** A personal name, role, note or list belongs only to the favourites row. Neither the Place
 * we send to other apps nor an itinerary snapshot should carry it. */
export type SavedPlace = Place & { pinName?: string } & PlaceNotes;
export type PinNames = ReadonlyMap<string, string>;
export type PersonalNotes = ReadonlyMap<string, PlaceNotes>;
export const MAX_PIN_NAME = 64;
export const MAX_PLACE_NOTE = 280;
export const MAX_LIST_NAME = 32;
export const ROLE_LABELS: Record<PlaceRole, string> = { home: 'Casa', work: 'Lavoro' };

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

/** Text the user typed for themselves: no control or direction-override characters, within `limit`. */
function privateText(value: unknown, limit: number, lines: boolean): string | undefined {
  if (typeof value !== 'string') return;
  const text = (lines ? value.replace(/\r\n?/g, '\n').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n') : value.replace(/\s+/gu, ' '))
    .trim().normalize('NFC');
  if (!text || text.length > limit || /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/.test(text)) return;
  return text;
}
export const placeNote = (value: unknown) => privateText(value, MAX_PLACE_NOTE, true);
export const placeList = (value: unknown) => privateText(value, MAX_LIST_NAME, false);
export const placeRole = (value: unknown): PlaceRole | undefined => value === 'home' || value === 'work' ? value : undefined;

/** The list and the map get plain places. Everything personal is looked up by id, beside them. */
export function separatePinNames(rows: readonly SavedPlace[]) {
  const names = new Map<string, string>();
  const notes = new Map<string, PlaceNotes>();
  const saved = rows.map(row => {
    if (!row.pinName && !row.role && !row.note && !row.list) return row;
    const { pinName, role, note, list, ...place } = row;
    if (pinName) names.set(place.id, pinName);
    if (role || note || list) notes.set(place.id, { ...(role ? { role } : {}), ...(note ? { note } : {}), ...(list ? { list } : {}) });
    return place;
  });
  return { saved, names, notes };
}

/** List names in use, most used first, for a quick choice. */
export function listNames(notes: PersonalNotes): string[] {
  const counts = new Map<string, number>();
  for (const { list } of notes.values()) if (list) counts.set(list, (counts.get(list) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'it')).map(([name]) => name);
}
