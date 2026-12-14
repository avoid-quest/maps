import assert from 'node:assert/strict';
import test from 'node:test';
import type { Place } from '../domain/types';
import { initialTaskState, taskReducer, topTask } from '../features/app/task-model';
import { encodeTask, resumeTask } from '../features/app/task-resume';
import { placeHours, sourceLines } from '../features/places/place-detail-model';
import { includeSavedPlaces } from '../features/search/saved-matches';
import { createFavoritesStore } from './favorites-store';
import { osmVenues } from './osm-venues';
import { placeCatalog } from './place-catalog';
import { dialNumber, placeWebsite } from './place-contacts';
import { prepareIndex } from './place-index';
import { reviewSavedContacts } from './saved-contacts';
import { savedPlace } from './saved-place';
import { enrichMapPlace, planQuery, searchLocalResult } from './search';

const old = placeCatalog.materialize('overture:b94d93f9-c1a3-4a8b-bd88-43c40bce9f95')!;
const restored = (place: Place) => savedPlace(JSON.parse(JSON.stringify(place)))!;
function assertUnavailable(place: Place, ready = true) {
  const review = reviewSavedContacts(place, ready);
  assert.ok(review.unavailable);
  assert.equal(dialNumber(review.details.phone), undefined);
  assert.equal(placeWebsite(review.details.website), undefined);
  assert.equal(placeHours(review.details), null);
}

test('reopening a v1 favourite hides a disputed website, keeps its phone and adds attributed hours without rewriting it', async () => {
  const before = JSON.stringify([{ ...old, savedSnapshot: false }]);
  let raw = before;
  const store = createFavoritesStore({
    getItem: async () => raw, setItem: async (_, value) => { raw = value; },
  }, () => assert.fail('storage failure'));
  const [place] = await store.loadSavedPlaces();
  assert.ok(place?.website && !place.openingHours);
  assertUnavailable(place, false);
  await prepareIndex();
  const { details } = reviewSavedContacts(place, true);
  assert.equal(details.website, null);
  assert.equal(details.conflictingContacts, true);
  assert.equal(dialNumber(details.phone), dialNumber(old.phone));
  assert.equal(details.openingHours, 'Mo-Su 12:00-01:00');
  const current = searchLocalResult(old.name, old.coordinate).places[0]!;
  assert.equal(current.id, old.id);
  assert.deepEqual(sourceLines(details), sourceLines(current));
  assert.deepEqual(placeHours(details), placeHours(current));
  assert.equal(raw, before);
  assert.equal(place.name, old.name);
  assert.deepEqual(place.coordinate, old.coordinate);
  assert.ok(place.website, 'the display check did not modify the saved object');
  assert.equal(reviewSavedContacts(current, false).details, current, 'fresh results need no extra lookup');
  await store.savePlace(place);
  assert.ok(!('savedSnapshot' in JSON.parse(raw)[0]), 'the review applies to decoded snapshots only');
});

test('a saved suggestion and a restored task cannot bring back a conflicting call action', async () => {
  await prepareIndex();
  const restaurant = restored(placeCatalog.materialize('overture:0ad9a57a-6fb3-4d5f-b7ae-502b391f54ad')!);
  assert.ok(dialNumber(restaurant.phone));
  const empty = { ...searchLocalResult('', old.coordinate), places: [] };
  const suggestion = includeSavedPlaces(empty, [restaurant], planQuery(restaurant.name), old.coordinate).places[0]!;
  assert.equal(suggestion.id, restaurant.id);
  const state = taskReducer(initialTaskState, { type: 'openPlace', place: { ...restaurant, savedSnapshot: undefined } });
  const task = topTask(resumeTask(encodeTask({
    state, view: { center: old.coordinate, searchCenter: old.coordinate, zoom: 15, areaChanged: false },
    pages: [], query: '', editor: '', preview: () => null, filters: [],
  }))!.state);
  assert.ok(task.kind === 'place');
  for (const place of [restaurant, suggestion, task.place]) {
    const { details } = reviewSavedContacts(place, true);
    assert.ok(details.conflictingContacts);
    assert.equal(dialNumber(details.phone), undefined);
  }
});

test('a matching title or shared ID cannot move a saved branch or change its contacts', async () => {
  await prepareIndex();
  const current = searchLocalResult(old.name, old.coordinate).places[0]!;
  const changedPair = current.provenance!.map(row => row.record_id === 'node/5610302928' ? { ...row, record_id: 'node/1' } : row);
  for (const change of [
    { id: 'overture:missing' }, { name: 'Da Cianci' }, { address: 'Largo 4 Marzo 9A, Torino' },
    { coordinate: { ...old.coordinate, latitude: old.coordinate.latitude + 0.0001 } },
    { provenance: changedPair }, { provenance: [] },
  ]) assertUnavailable(restored({ ...current, ...change }));
  const disputed = restored(placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33')!);
  assertUnavailable(disputed);
  const other = restored({ ...current, phone: '011 1234567', website: 'https://other.example/' });
  const { details } = reviewSavedContacts(other, true);
  assert.equal(details.phone, null);
  assert.equal(details.website, null);
  assert.ok(details.conflictingContacts);
});

test('a map alias, a contributor ID, a non-Latin title and an unnamed facility keep their own identity', async () => {
  await prepareIndex();
  const selected = { latitude: 45.07327, longitude: 7.68275 };
  const tap = restored(enrichMapPlace({ name: 'Da Cianci', id: 'map:1', coordinate: selected, source: 'OpenFreeMap', attributions: [] }));
  const { details } = reviewSavedContacts(tap, true);
  assert.ok(details.conflictingContacts && details.openingHours);
  assert.deepEqual(tap.coordinate, selected);
  assert.equal(tap.name, 'Da Cianci');
  const mapped = osmVenues().materialize('osm:N:5610302928')!;
  const contributor = reviewSavedContacts(restored(mapped), true);
  assert.ok(contributor.details.conflictingContacts);
  assert.equal(contributor.details.website, null);
  assert.equal(contributor.details.openingHours, mapped.openingHours);
  for (const item of [placeCatalog.materialize('overture:a2010d21-8a38-4d9a-a5fd-87d160c6ad47')!,
    osmVenues().materialize('osm:N:6648118486')!]) {
    const result = reviewSavedContacts(restored(item), true);
    assert.ok(!result.unavailable);
    assert.equal(result.details.openingHours, item.openingHours);
    assert.equal(dialNumber(result.details.phone), dialNumber(item.phone));
  }
});
