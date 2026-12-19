import assert from 'node:assert/strict';
import test from 'node:test';
import type { Place } from '../domain/types';
import { placeCategoryLabel } from '../features/places/category-label';
import { sourceLines, websiteLabel } from '../features/places/place-detail-model';
import { createFavoritesStore } from './favorites-store';
import { pointAsPlace } from './coordinate-query';
import { separatePinNames } from './pin-names';
import { savedPlace } from './saved-place';
import { geoUri } from '../features/app/external-link';
import { placeShareText } from '../features/places/place-sharing';
import { ServiceError } from './network';

const key = '@avoid-maps/favorites-v1';
function place(id: string): Place {
  return {
    id, name: 'Caffè di prova', coordinate: { latitude: 45.07, longitude: 7.68 },
    source: 'Test', attributions: ['Fonte · CC0'],
  };
}
function fixture(initial: string | null = null) {
  const failures: string[] = [];
  const disk = {
    raw: initial, writes: 0,
    async getItem(input: string) { assert.equal(input, key); return disk.raw; },
    async setItem(input: string, value: string) {
      assert.equal(input, key);
      disk.writes++;
      disk.raw = value;
    },
  };
  const open = () => createFavoritesStore(disk, state => failures.push(state));
  return { disk, failures, open, ...open() };
}

test('a saved place with damaged optional fields remains usable in results, details and directions', async () => {
  const damaged = {
    ...place('a'), category: 13, website: 6, address: { text: 'a' }, phone: ['011000'],
    kind: 'unknown', confidence: 999, dataUpdatedAt: '2026-13-03', operatingStatus: false, distanceMeters: -1,
    provenance: [null, [], { dataset: {}, license: 'CC0' }, { dataset: 'Fonte', license: 'CC0', property: {}, update_time: '2026-02-31' }],
    fieldCorrections: [null, { field: 'phone', url: 'javascript:1' }],
    attributions: [false, null, {}, 'Fonte · CC0', 'Altra fonte'],
  };
  const saved = fixture(JSON.stringify([damaged, place('b')]));
  const [first, second] = await saved.loadSavedPlaces();
  assert.ok(first);
  assert.deepEqual(second, place('b'));
  assert.deepEqual(first, {
    ...place('a'), attributions: ['Fonte · CC0', 'Altra fonte'],
    provenance: [{ dataset: 'Fonte', license: 'CC0' }], fieldCorrections: [],
  });
  assert.equal(placeCategoryLabel(first.category), 'Luogo');
  assert.deepEqual(sourceLines(first), ['Fonte · CC0 · data non indicata', 'Altra fonte']);
  assert.equal(saved.disk.writes, 0);
});

test('a private pin name survives a restart but never enters Place, task snapshots or shared links', async () => {
  const pin = pointAsPlace({ latitude: 45.0703, longitude: 7.6869 });
  const rows = [null, place('a'), { ...pin, extension: 7 }, { future: true }, place('b')];
  const store = fixture(JSON.stringify(rows));
  await store.renameSavedPin(pin.id, '   Portico   ovest  ');
  assert.deepEqual(JSON.parse(store.disk.raw!), [null, place('a'), { ...pin, extension: 7, pinName: 'Portico ovest' }, { future: true }, place('b')]);
  const loaded = await store.open().loadSavedPlaces();
  const { saved, names } = separatePinNames(loaded);
  assert.equal(names.get(pin.id), 'Portico ovest');
  assert.deepEqual(saved, [place('a'), pin, place('b')]);
  assert.deepEqual(savedPlace(loaded[1]), pin);
  assert.equal(placeShareText(loaded[1]!), placeShareText(pin));
  assert.equal(geoUri(loaded[1]!), geoUri(pin));
  await store.renameSavedPin(pin.id, '🚌 Pensilina');
  assert.equal((await store.loadSavedPlaces())[1]!.pinName, '🚌 Pensilina');
  await store.renameSavedPin(pin.id, ' ');
  assert.deepEqual(JSON.parse(store.disk.raw!), rows);
  assert.equal(separatePinNames(await store.loadSavedPlaces()).names.size, 0);
});

test('naming never changes a public listing, fabricates a live origin or resurrects a deleted pin', async () => {
  const pin = pointAsPlace({ latitude: 45.0703, longitude: 7.6869 });
  const wrong = { ...pin, id: 'point:45.010000,7.680000', pinName: 'Wrong' };
  const store = fixture(JSON.stringify([pin, { ...place('a'), pinName: 'Wrong' }, wrong]));
  assert.equal(separatePinNames(await store.loadSavedPlaces()).names.size, 0);
  for (const id of ['a', 'unknown', wrong.id]) await assert.rejects(store.renameSavedPin(id, 'Panchina'), ServiceError);
  for (const name of ['x'.repeat(65), 'La tua posizione', '\u200b', 'Porta\u202ed', 'a\u0000b', 'x\ud800']) {
    await assert.rejects(store.renameSavedPin(pin.id, name), ServiceError);
  }
  assert.equal(store.disk.writes, 0);
  const removed = store.removeSavedPlace(pin.id);
  const rename = store.renameSavedPin(pin.id, 'Panchina');
  await removed;
  await assert.rejects(rename, ServiceError);
  assert.equal((await store.loadSavedPlaces()).some(row => row.id === pin.id), false);
  assert.equal(store.disk.writes, 1);
});

test('saving or removing another place preserves unreadable rows, duplicates, and future fields on disk', async () => {
  const rows = [
    { ...place('a'), extra: { tags: ['old'] }, category: 13 }, null, 'invalid',
    { ...place('b'), attributions: null }, { ...place('c'), coordinate: { latitude: 95, longitude: 0 } },
    { ...place('a'), name: 'Older duplicate' }, place('d'),
  ];
  const saved = fixture(JSON.stringify(rows));
  assert.deepEqual(await saved.loadSavedPlaces(), [place('a'), place('d')]);
  assert.deepEqual(await saved.savePlace(place('e')), [place('e'), place('a'), place('d')]);
  assert.deepEqual(JSON.parse(saved.disk.raw!), [place('e'), ...rows]);
  await saved.removeSavedPlace('e');
  assert.deepEqual(JSON.parse(saved.disk.raw!), rows);
  await saved.removeSavedPlace('a');
  assert.deepEqual(await saved.open().loadSavedPlaces(), [place('d')]);
  assert.deepEqual(JSON.parse(saved.disk.raw!), [rows[1], rows[2], rows[3], rows[4], rows[6]]);
});

test('v1 pins and business contacts, original provenance and reviewed corrections survive a restart', async () => {
  const pin = { ...place('point:45.070000,7.680000'), source: 'Punto sulla mappa', attributions: [] };
  const business: Place = {
    ...place('overture:a'), kind: 'place', category: 'cafe', address: null, confidence: 0.75,
    operatingStatus: null, website: 'example.org/menu?lang=it', phone: '+39 011 000 000',
    dataUpdatedAt: '2026-03-02T00:00:00Z',
    provenance: [{ dataset: 'Fonte', license: 'CC0', property: '/properties/phones',
      update_time: '2026-03-02T00:00:00Z', record_id: '123', confidence: null }],
    fieldCorrections: [{ field: 'phone', originalValue: '011 000', value: '+39 011 000 000',
      url: 'https://example.org/', reason: 'Fonte ufficiale', checkedAt: '2026-07-14T10:00:00Z' }],
  };
  const saved = fixture(JSON.stringify([pin]));
  const input = { ...business, distanceMeters: 321, unrelated: 'transient' };
  assert.deepEqual(await saved.savePlace(input), [business, pin]);
  const loaded = await saved.open().loadSavedPlaces();
  assert.deepEqual(loaded, [business, pin]);
  assert.deepEqual(JSON.parse(saved.disk.raw!), loaded);
  assert.equal(websiteLabel(loaded[0]!.website!), 'example.org/menu?lang=it');
  assert.deepEqual(sourceLines(loaded[0]!), ['Fonte (telefono) · CC0 · aggiornato il 02/03/2026']);
});

test('invalid actions are removed from both old and newly saved snapshots', async () => {
  for (const [website, phone] of [
    ['javascript:1', '123;ext=4'], ['tel:011000', '*21*123#'], ['file:///menu', '+123\n456'],
    ['https://good.example@other.example', '123?body=message'], ['https://example.org/\u202edoc', 'tel:112'],
    ['https:///path', '123,456'], ['example.org/\u0000', '%23123'], ['https://example.org:99999', '++39'],
  ]) {
    const unsafe = { ...place('a'), website, phone };
    const saved = fixture(JSON.stringify([unsafe]));
    assert.deepEqual(await saved.loadSavedPlaces(), [place('a')]);
    assert.deepEqual(await saved.savePlace(unsafe), [place('a')]);
    assert.deepEqual(JSON.parse(saved.disk.raw!), [place('a')]);
  }
});

test('unreadable storage and invalid write inputs never replace the v1 list or expose its contents', async () => {
  const readsFailed = (error: unknown) => error instanceof ServiceError && !error.message.includes('PRIVATE');
  for (const invalid of ['', 'null', '[{"name":"PRIVATE",', '{"future":"PRIVATE"}', '"PRIVATE"']) {
    const saved = fixture(invalid);
    await assert.rejects(saved.loadSavedPlaces(), readsFailed);
    await assert.rejects(saved.savePlace(place('a')), readsFailed);
    await assert.rejects(saved.removeSavedPlace('a'), readsFailed);
    assert.equal(saved.disk.writes, 0);
    assert.equal(saved.disk.raw, invalid);
    assert.deepEqual(saved.failures, ['read-failed', 'read-failed', 'read-failed']);
  }
  const saved = fixture(JSON.stringify([place('a')]));
  await assert.rejects(saved.savePlace({ ...place('a'), coordinate: { latitude: NaN, longitude: 7 } }), ServiceError);
  await assert.rejects(saved.removeSavedPlace(' '), ServiceError);
  assert.equal(saved.disk.writes, 0);
  assert.deepEqual(await saved.loadSavedPlaces(), [place('a')]);
});

test('overlapping changes and reads publish complete snapshots in call order, independent of input mutations', async () => {
  const saved = fixture();
  const first = place('a');
  const pending = saved.savePlace(first);
  first.coordinate.latitude = 0;
  first.attributions.length = 0;
  const results = await Promise.all([
    pending, saved.savePlace(place('b')), saved.loadSavedPlaces(), saved.removeSavedPlace('a'),
    saved.savePlace(place('c')), saved.savePlace(place('b')),
  ]);
  assert.deepEqual(results.map(list => list.map(item => item.id)), [
    ['a'], ['b', 'a'], ['b', 'a'], ['b'], ['c', 'b'], ['b', 'c'],
  ]);
  assert.deepEqual(results[0], [place('a')]);
  assert.deepEqual(await saved.open().loadSavedPlaces(), [place('b'), place('c')]);
});

test('an interrupted read or write leaves the previous list intact and allows the next queued save', async () => {
  for (const action of ['getItem', 'setItem'] as const) {
    const saved = fixture(JSON.stringify([place('a')]));
    const original = saved.disk[action];
    saved.disk[action] = async () => {
      Object.assign(saved.disk, { [action]: original });
      throw new Error('PRIVATE');
    };
    const failed = saved.removeSavedPlace('a');
    const recovered = saved.savePlace(place('b'));
    await assert.rejects(failed, (error: unknown) => error instanceof ServiceError && !error.message.includes('PRIVATE'));
    assert.deepEqual(await recovered, [place('b'), place('a')]);
    assert.deepEqual(saved.failures, [action === 'getItem' ? 'read-failed' : 'write-failed']);
    assert.deepEqual(await saved.open().loadSavedPlaces(), [place('b'), place('a')]);
  }
});

test('home and work belong to one place each; notes and lists are edited in place and survive a new save', async () => {
  const { disk, savePlace, updateSavedDetails, loadSavedPlaces, removeSavedPlace } = fixture();
  await savePlace(place('a'));
  await savePlace(place('b'));
  await updateSavedDetails('a', { role: 'home', note: '  Citofono 12  \r\n\r\n\r\n\r\n secondo piano ', list: ' Da   provare ' });
  await updateSavedDetails('b', { role: 'work' });
  const view = async () => (await loadSavedPlaces()).map(item => [item.id, item.role, item.note, item.list]);
  assert.deepEqual(await view(), [['b', 'work', undefined, undefined], ['a', 'home', 'Citofono 12\n\nsecondo piano', 'Da provare']]);
  // Claiming home elsewhere releases it from the first place and nothing else changes.
  await updateSavedDetails('b', { role: 'home' });
  assert.deepEqual(await view(), [['b', 'home', undefined, undefined], ['a', undefined, 'Citofono 12\n\nsecondo piano', 'Da provare']]);
  await updateSavedDetails('b', { role: null });
  await updateSavedDetails('a', { note: '', list: null });
  assert.deepEqual(await view(), [['b', undefined, undefined, undefined], ['a', undefined, undefined, undefined]]);
  assert.ok(!disk.raw!.includes('note') && !disk.raw!.includes('role') && !disk.raw!.includes('list'), 'cleared fields leave the row');

  await updateSavedDetails('a', { role: 'work', note: 'Portineria' });
  const writes = disk.writes;
  for (const change of [{ note: 'x'.repeat(281) }, { list: 'x'.repeat(33) }, { note: 'a\u202Eb' }, { role: 'boss' as never }]) {
    await assert.rejects(updateSavedDetails('a', change), ServiceError);
  }
  await assert.rejects(updateSavedDetails('missing', { note: 'x' }), ServiceError);
  assert.equal(disk.writes, writes, 'an invalid change writes nothing');
  // Saving the same place again refreshes its snapshot and keeps what was written about it.
  await savePlace({ ...place('a'), name: 'Nome nuovo' });
  assert.deepEqual((await loadSavedPlaces()).map(item => [item.id, item.name, item.role, item.note]), [['a', 'Nome nuovo', 'work', 'Portineria'], ['b', 'Caffè di prova', undefined, undefined]]);
  await removeSavedPlace('a');
  await savePlace(place('a'));
  assert.deepEqual((await view())[0], ['a', undefined, undefined, undefined], 'removing a save discards its notes');
});

test('what the user wrote stays out of the place given to the list, sharing and other apps', async () => {
  const { savePlace, updateSavedDetails, loadSavedPlaces } = fixture();
  await savePlace(place('a'));
  await updateSavedDetails('a', { role: 'home', note: 'Chiavi sotto il vaso', list: 'Privata' });
  // A damaged or duplicated role in storage never yields two homes.
  const rows = await loadSavedPlaces();
  const { saved, names, notes } = separatePinNames(rows);
  assert.equal(names.size, 0);
  assert.deepEqual([...notes], [['a', { role: 'home', note: 'Chiavi sotto il vaso', list: 'Privata' }]]);
  assert.deepEqual(Object.keys(saved[0]!).sort(), ['attributions', 'coordinate', 'id', 'name', 'source']);
  const outside = placeShareText(saved[0]!) + geoUri(saved[0]!) + JSON.stringify(savedPlace(saved[0]!));
  for (const secret of ['Chiavi', 'Privata', 'home']) assert.ok(!outside.includes(secret), secret);
  const twoHomes = fixture(JSON.stringify([{ ...place('a'), role: 'home' }, { ...place('b'), role: 'home', note: 7, list: ['x'] }]));
  assert.deepEqual((await twoHomes.loadSavedPlaces()).map(item => [item.id, item.role, item.note, item.list]), [['a', 'home', undefined, undefined], ['b', undefined, undefined, undefined]]);
});
