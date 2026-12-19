import type { Place, PlaceFieldCorrection } from '../domain/types';
import { validCoordinate } from './geo';
import { branchContacts } from './branch-review';
import { OSM_SOURCE } from './osm-source';
import { placePhone, placeWebsite, webAddress } from './place-contacts';
import { canonicalPin, pinName, placeList, placeNote, placeRole, type PlaceNotes, type PlaceRole, type SavedPlace } from './pin-names';

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const confidence = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && value >= 0 && value <= 1);
function timestamp(value: unknown): value is string {
  if (!text(value) || !/^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const date = value.slice(0, 10);
  const midnight = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(midnight.getTime()) && midnight.toISOString().slice(0, 10) === date;
}

function correction(value: unknown, number: Place['phone']): PlaceFieldCorrection | undefined {
  if (!record(value) || value.field !== 'phone' || !text(value.originalValue) || !number
    || placePhone(value.value) !== number || !text(value.url) || !webAddress(value.url) || !/^https:\/\//i.test(value.url)
    || !timestamp(value.checkedAt) || !text(value.reason)) return;
  return { field: 'phone', originalValue: value.originalValue, value: number,
    url: value.url, checkedAt: value.checkedAt, reason: value.reason };
}

function source(value: unknown): Record<string, unknown> | undefined {
  if (!record(value) || !text(value.dataset) || !text(value.license)) return;
  const entry: Record<string, unknown> = { dataset: value.dataset, license: value.license };
  for (const key of ['property', 'record_id', 'provider', 'resource', 'version', 'between']) {
    if (value[key] === null || typeof value[key] === 'string') entry[key] = value[key];
  }
  if (value.update_time === null || timestamp(value.update_time)) entry.update_time = value.update_time;
  if (confidence(value.confidence)) entry.confidence = value.confidence;
  return entry;
}

/** Rebuild a displayable snapshot. A damaged optional field must not hide an otherwise usable place. */
export function savedPlace(value: unknown, purpose: 'read' | 'write' = 'read'): Place | undefined {
  if (!record(value) || !text(value.id) || !text(value.name) || !text(value.source)
    || !record(value.coordinate) || !Array.isArray(value.attributions)) return;
  const { latitude, longitude } = value.coordinate;
  if (typeof latitude !== 'number' || typeof longitude !== 'number' || !validCoordinate({ latitude, longitude })) return;
  const place: Place = {
    id: value.id, name: value.name, coordinate: { latitude, longitude },
    source: value.source, attributions: value.attributions.filter(text),
  };
  const kind = value.kind;
  if (kind === 'place' || kind === 'address' || kind === 'street' || kind === 'area') place.kind = kind;
  for (const key of ['category', 'address', 'operatingStatus'] as const) {
    if (value[key] === null || text(value[key])) place[key] = value[key];
  }
  const website = value.website === null ? null : placeWebsite(value.website);
  const phone = value.phone === null ? null : placePhone(value.phone);
  if (website !== undefined) place.website = website;
  if (phone !== undefined) place.phone = phone;
  if (text(value.openingHours) && value.openingHours.length <= 2048) place.openingHours = value.openingHours;
  if (record(value.amenity)) {
    const { access, fee, dispensing, unnamed } = value.amenity;
    const tags: NonNullable<Place['amenity']> = {};
    if (unnamed === true) tags.unnamed = true;
    if (access === 'yes' || access === 'designated' || access === 'permissive') tags.access = access;
    if (fee === 'yes' || fee === 'no') tags.fee = fee;
    if (dispensing === 'yes' || dispensing === 'no') tags.dispensing = dispensing;
    if (Object.keys(tags).length) place.amenity = tags;
  }
  if (value.conflictingContacts === true) place.conflictingContacts = true;
  if (confidence(value.confidence)) place.confidence = value.confidence;
  if (timestamp(value.dataUpdatedAt)) place.dataUpdatedAt = value.dataUpdatedAt;
  if (Array.isArray(value.provenance)) place.provenance = value.provenance.map(source).filter(item => item !== undefined);
  if (Array.isArray(value.fieldCorrections)) {
    place.fieldCorrections = value.fieldCorrections.map(item => correction(item, place.phone)).filter(item => item !== undefined);
  }
  const reviewed = branchContacts(place);
  // Both the Android task and the favourites list decode snapshots here.
  // Recompute the flag from source data, even if a stored row says otherwise.
  if (purpose === 'read' && (!reviewed.kind || reviewed.kind === 'place') &&
      ((reviewed.id.startsWith('overture:') && reviewed.source.includes('Overture')) ||
       (reviewed.id.startsWith('osm:') && reviewed.source.includes(OSM_SOURCE) &&
         (reviewed.phone || reviewed.website || reviewed.openingHours)))) reviewed.savedSnapshot = true;
  // Distances refer to an earlier search or position. The list recomputes them.
  return reviewed;
}

const PERSONAL_FIELDS = ['pinName', 'role', 'note', 'list'] as const;

/** A damaged personal field is dropped on its own; the place and its other notes stay. */
function personalNotes(row: Record<string, unknown>): PlaceNotes {
  const role = placeRole(row.role), note = placeNote(row.note), list = placeList(row.list);
  return { ...(role ? { role } : {}), ...(note ? { note } : {}), ...(list ? { list } : {}) };
}

export function savedPlaces(rows: readonly unknown[]): SavedPlace[] {
  const places = new Map<string, SavedPlace>();
  const roles = new Set<PlaceRole>();
  for (const row of rows) {
    const place = savedPlace(row);
    if (!place || places.has(place.id)) continue;
    const name = canonicalPin(place) && record(row) ? pinName(row.pinName) : undefined;
    const notes = record(row) ? personalNotes(row) : {};
    // One home and one work: a second claim from a damaged or merged list is ignored.
    if (notes.role && roles.has(notes.role)) delete notes.role;
    if (notes.role) roles.add(notes.role);
    places.set(place.id, { ...place, ...(name ? { pinName: name } : {}), ...notes });
  }
  return [...places.values()];
}

/** Saving a place that is already saved refreshes its snapshot and keeps what the user wrote about it. */
export function keepPersonal(rows: readonly unknown[], place: Place): Record<string, unknown> {
  const old = rows.find(row => record(row) && row.id === place.id);
  if (!record(old)) return { ...place };
  return { ...place, ...Object.fromEntries(PERSONAL_FIELDS.filter(key => key in old).map(key => [key, old[key]])) };
}

export interface PersonalChange { role?: PlaceRole | null; note?: string | null; list?: string | null }

/** Edit a saved row in place. Home and work each belong to one place: claiming one releases the other row. */
export function personalRows(rows: readonly unknown[], id: string, change: PersonalChange): unknown[] | undefined {
  const index = rows.findIndex(row => record(row) && row.id === id && savedPlace(row));
  const old = rows[index];
  if (!record(old)) return;
  const updated = { ...old };
  for (const [key, parse] of [['note', placeNote], ['list', placeList]] as const) {
    const value = change[key];
    if (value === undefined) continue;
    const text = value === null || !value.trim() ? null : parse(value);
    if (text === undefined) return;
    if (text) updated[key] = text; else delete updated[key];
  }
  const next = rows.slice();
  if (change.role === null) delete updated.role;
  else if (change.role) {
    if (!placeRole(change.role)) return;
    updated.role = change.role;
    rows.forEach((row, other) => {
      if (other === index || !record(row) || row.role !== change.role) return;
      const released = { ...row };
      delete released.role;
      next[other] = released;
    });
  }
  next[index] = updated;
  return next;
}

/** Edit in place so the user's position in the list and unknown fields
 * survive the change. Never recreate a pin removed by an earlier write. */
export function renamedPinRows(rows: readonly unknown[], id: string, value: string): unknown[] | undefined {
  const name = pinName(value);
  if (!name && value.trim()) return;
  const index = rows.findIndex(row => {
    if (!record(row) || row.id !== id) return false;
    const place = savedPlace(row);
    return place && canonicalPin(place);
  });
  const old = rows[index];
  if (!record(old)) return;
  const updated = { ...old };
  if (name) updated.pinName = name;
  else delete updated.pinName;
  const next = rows.slice();
  next[index] = updated;
  return next;
}

/** Only an explicit change to this ID may remove an existing record, even if it is unreadable. */
export function withoutPlace(rows: readonly unknown[], id: string): unknown[] {
  return rows.filter(row => !record(row) || row.id !== id);
}

/** A backup can hold a long history of places; beyond this the list is no longer usable on a phone. */
export const MAX_SAVED_ROWS = 2000;

/**
 * Adds validated rows from a backup after the current ones. A place already saved keeps its row
 * and position and gains only the personal fields it lacks; the current home and work win. Returns
 * the same array when nothing changes and undefined when the result would be too long.
 */
export function mergedRows(rows: readonly unknown[], incoming: readonly unknown[]): unknown[] | undefined {
  const next = rows.slice();
  const positions = new Map<string, number>();
  rows.forEach((row, index) => { if (record(row) && typeof row.id === 'string' && !positions.has(row.id)) positions.set(row.id, index); });
  const roles = new Set(rows.flatMap(row => record(row) && placeRole(row.role) ? [row.role] : []));
  const added: unknown[] = [];
  let changed = false;
  for (const row of incoming) {
    const place = savedPlace(row, 'write');
    if (!place || !record(row)) continue;
    const name = canonicalPin(place) ? pinName(row.pinName) : undefined;
    const notes = personalNotes(row);
    if (notes.role && roles.has(notes.role)) delete notes.role;
    const at = positions.get(place.id);
    if (at === undefined) {
      positions.set(place.id, -1);
      added.push({ ...place, ...(name ? { pinName: name } : {}), ...notes });
    } else if (at >= 0) {
      const old = next[at] as Record<string, unknown>;
      const gained = Object.entries({ pinName: name, ...notes }).filter(([key, value]) => value && !(key in old));
      if (!gained.length) continue;
      next[at] = { ...old, ...Object.fromEntries(gained) };
    } else continue;
    if (notes.role) roles.add(notes.role);
    changed = true;
  }
  if (!changed) return rows as unknown[];
  return next.length + added.length > MAX_SAVED_ROWS ? undefined : [...next, ...added];
}
