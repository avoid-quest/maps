import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Place } from '../domain/types';
import { backupFileName, BackupError, createBackup, MAX_BACKUP_BYTES } from './backup';
import { pointAsPlace } from './coordinate-query';
import { createFavoritesStore } from './favorites-store';
import { createLayerPreferences, DEFAULT_LAYERS } from './layer-preferences';
import { createSavedTravel } from './saved-travel';
import { journey, stopA, stopB } from './saved-travel.test-support';

const cafe: Place = { id: 'osm:N:1', name: 'Caffè di prova', coordinate: { latitude: 45.07, longitude: 7.68 }, source: 'Test', attributions: ['Fonte · CC0'], address: 'Via Roma 1, Torino' };
const office: Place = { ...cafe, id: 'osm:N:2', name: 'Ufficio di prova', coordinate: { latitude: 45.06, longitude: 7.67 } };
const pin = pointAsPlace({ latitude: 45.071234, longitude: 7.681234 }, 'Punto scelto sulla mappa');

/** One phone: its own storage and stores, as the app wires them. */
async function phone() {
  const disk = new Map<string, string>();
  const storage = {
    async getItem(key: string) { return disk.get(key) ?? null; },
    async setItem(key: string, value: string) { disk.set(key, value); },
    async removeItem(key: string) { disk.delete(key); },
  };
  const places = createFavoritesStore(storage, () => {});
  const travel = createSavedTravel();
  const layers = createLayerPreferences();
  await Promise.all([travel.initialize(storage), layers.initialize(storage)]);
  const backup = createBackup({
    places: { load: places.loadSavedPlaces, add: places.importRows },
    travel,
    layers: { current: () => layers.getSnapshot().ready ? layers.getSnapshot().layers : null, replace: layers.replace },
  }, () => new Date('2026-12-19T09:30:00Z'));
  return { disk, places, travel, layers, backup };
}

test('a backup restores saved places with what was written about them, stops, journeys and layers on another phone', async () => {
  const old = await phone();
  await old.places.savePlace(cafe);
  await old.places.savePlace(office);
  await old.places.savePlace(pin);
  await old.places.updateSavedDetails(cafe.id, { role: 'home', note: 'Citofono 12\nsecondo piano', list: 'Da provare' });
  await old.places.updateSavedDetails(office.id, { role: 'work' });
  await old.places.renameSavedPin(pin.id, 'Ingresso nord');
  assert.ok(await old.travel.saveStop(stopA, '36'));
  assert.ok(await old.travel.saveStop(stopB));
  assert.ok(await old.travel.saveJourney(journey()));
  assert.ok(await old.layers.setLayer('cameras', true));
  assert.ok(await old.layers.setLayer('parking', true));
  const { text, counts } = await old.backup.exportText();
  assert.deepEqual(counts, { places: 3, stops: 2, journeys: 1 });
  const file = JSON.parse(text);
  assert.deepEqual([file.format, file.version, file.createdAt], ['avoid-maps-backup', 1, '2026-12-19T09:30:00.000Z']);
  assert.ok(file.places.every((place: object) => !('savedSnapshot' in place) && !('distanceMeters' in place)));

  const fresh = await phone();
  assert.deepEqual(await fresh.backup.importText(text), { places: 3, updated: 0, stops: 2, journeys: 1, layers: true, incomplete: false });
  assert.deepEqual(await fresh.places.loadSavedPlaces(), await old.places.loadSavedPlaces());
  assert.deepEqual(fresh.travel.exportAll(), old.travel.exportAll());
  // Parcheggi asks a server while it is on: the file carries the choice, but only the user switches it on.
  assert.equal(JSON.parse(text).layers.parking, true);
  assert.deepEqual(fresh.layers.getSnapshot().layers, { ...DEFAULT_LAYERS, cameras: true });
  // A second restore of the same file changes nothing.
  const bytes = new Map(fresh.disk);
  assert.deepEqual(await fresh.backup.importText(text), { places: 0, updated: 0, stops: 0, journeys: 0, layers: false, incomplete: false });
  assert.deepEqual(fresh.disk, bytes);
});

test('a restore adds to what is on the phone and never replaces it', async () => {
  const old = await phone();
  await old.places.savePlace(cafe);
  await old.places.savePlace(office);
  await old.places.updateSavedDetails(cafe.id, { role: 'home', note: 'Nota della copia', list: 'Vecchia' });
  await old.places.updateSavedDetails(office.id, { note: 'Portineria' });
  await old.travel.saveStop(stopA, '36');
  const { text } = await old.backup.exportText();

  const current = await phone();
  const other: Place = { ...cafe, id: 'osm:N:9', name: 'Casa nuova' };
  await current.places.savePlace(other);
  await current.places.savePlace({ ...cafe, name: 'Caffè rinominato' });
  await current.places.updateSavedDetails(other.id, { role: 'home' });
  await current.places.updateSavedDetails(cafe.id, { note: 'Nota di oggi' });
  await current.travel.saveStop(stopA);
  await current.layers.setLayer('water', true);
  const stored = JSON.stringify(current.travel.exportAll());
  assert.deepEqual(await current.backup.importText(text), { places: 1, updated: 1, stops: 0, journeys: 0, layers: false, incomplete: false });
  assert.deepEqual(current.layers.getSnapshot().layers, { ...DEFAULT_LAYERS, water: true }, 'layers chosen on this phone stay as they are');
  const saved = await current.places.loadSavedPlaces();
  // Existing rows keep their order, name and note; the copy fills only what was missing, and home stays where it is.
  assert.deepEqual(saved.map(item => [item.id, item.name, item.role, item.note, item.list]), [
    [cafe.id, 'Caffè rinominato', undefined, 'Nota di oggi', 'Vecchia'],
    [other.id, 'Casa nuova', 'home', undefined, undefined],
    [office.id, 'Ufficio di prova', undefined, 'Portineria', undefined],
  ]);
  assert.equal(JSON.stringify(current.travel.exportAll()), stored, 'the saved stop keeps its own line choice');
});

test('damaged or foreign files change nothing, and what a file could not add is reported', async () => {
  const device = await phone();
  await device.places.savePlace(cafe);
  await device.places.updateSavedDetails(cafe.id, { role: 'home', note: 'Chiavi sotto il vaso', list: 'Privata' });

  const bytes = new Map(device.disk);
  const failure = async (text: string) => device.backup.importText(text).then(() => 'imported', (error: unknown) => error instanceof BackupError ? error.reason : 'other');
  assert.equal(await failure('{'), 'unreadable');
  assert.equal(await failure('[]'), 'unreadable');
  assert.equal(await failure(JSON.stringify({ format: 'something-else', version: 1 })), 'unreadable');
  assert.equal(await failure(JSON.stringify({ format: 'avoid-maps-backup', version: 2, places: [] })), 'unsupported');
  assert.equal(await failure(' '.repeat(MAX_BACKUP_BYTES + 1)), 'too-large');
  assert.deepEqual(device.disk, bytes);
  // Damaged entries are skipped one by one; a valid one beside them still arrives.
  const mixed = { format: 'avoid-maps-backup', version: 1, places: [null, { id: 'x' }, { ...office, note: 'x'.repeat(400), role: 'boss' }], stops: [{ id: 'nope' }, stopB], journeys: ['{'], layers: { cameras: 'yes' } };
  assert.deepEqual(await device.backup.importText(JSON.stringify(mixed)), { places: 1, updated: 0, stops: 1, journeys: 0, layers: false, incomplete: true });
  assert.deepEqual((await device.places.loadSavedPlaces()).map(item => [item.id, item.role, item.note]), [[cafe.id, 'home', 'Chiavi sotto il vaso'], [office.id, undefined, undefined]]);
  // One damaged place beside sound stops is reported as well, and so are layer choices that do not read.
  const other = await phone();
  assert.deepEqual(await other.backup.importText(JSON.stringify({ format: 'avoid-maps-backup', version: 1, places: [cafe, { id: 'x' }], stops: [stopB] })),
    { places: 1, updated: 0, stops: 1, journeys: 0, layers: false, incomplete: true });
  assert.equal((await other.backup.importText(JSON.stringify({ format: 'avoid-maps-backup', version: 1, layers: { cameras: 'yes' } }))).incomplete, true);
  assert.equal((await other.backup.importText(JSON.stringify({ format: 'avoid-maps-backup', version: 1, places: [cafe], stops: [stopB] }))).incomplete, false);
  // More text than Android could read back as one value: refused whole, nothing lost.
  const heavy = Array.from({ length: 2000 }, (_, index) => ({ ...cafe, id: `osm:N:${index + 100}`, address: 'V'.repeat(500), note: 'n'.repeat(280) }));
  const kept = new Map(device.disk);
  assert.equal(await failure(JSON.stringify({ format: 'avoid-maps-backup', version: 1, places: heavy })), 'storage');
  assert.deepEqual(device.disk, kept);
});

test('a long list of places comes back whole: what was exported can be restored', async () => {
  const old = await phone();
  const pins = Array.from({ length: 2100 }, (_, index) => ({ ...cafe, id: `osm:N:${index + 100}` }));
  await old.places.importRows(pins);
  const { text, counts } = await old.backup.exportText();
  assert.equal(counts.places, 2100);
  const fresh = await phone();
  assert.deepEqual(await fresh.backup.importText(text), { places: 2100, updated: 0, stops: 0, journeys: 0, layers: false, incomplete: false });
});

test('a copy is refused while saved stops or journeys cannot be read', async () => {
  const travel = createSavedTravel();
  const backup = createBackup({ places: { load: async () => [], add: async () => [] }, travel, layers: { current: () => null, replace: async () => false } });
  await assert.rejects(backup.exportText(), (error: unknown) => error instanceof BackupError && error.reason === 'storage');
});

test('the file is named for the day in Turin', () => {
  assert.equal(backupFileName(new Date('2026-12-19T09:30:00Z')), 'avoid-maps-2026-12-19.json');
  assert.equal(backupFileName(new Date('2026-12-19T23:30:00Z')), 'avoid-maps-2026-12-20.json');
});
