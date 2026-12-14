import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import type { Coordinate, Place } from '../domain/types';
import { positionNote } from '../features/places/place-detail-model';
import { disputedPin } from './branch-review';
import { readBundledPlaces } from './place-catalog';
import { parseRoadRoute } from './routing';
import { reviewSavedContacts } from './saved-contacts';
import { disputedEndpoint, savedJourneyRows } from './saved-journey-check';
import { createSavedTravel, JOURNEY_STORAGE_KEY, type SavedJourney } from './saved-travel';

const catalog = readBundledPlaces();
const bertola = catalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33')!;
const mall = catalog.materialize('overture:be5f4da5-a9ca-4b9b-bee6-6d1556182efb')!;
const square = { name: 'Piazza Castello', coordinate: { latitude: 45.0703, longitude: 7.6869 } };

function road(from: Pick<Place, 'name' | 'coordinate'>, to: Pick<Place, 'name' | 'coordinate'>): SavedJourney {
  const coordinates = [from, to].map(({ coordinate }): [number, number] => [coordinate.longitude, coordinate.latitude]);
  const plan = parseRoadRoute({ code: 'Ok', routes: [{
    duration: 600, distance: 750, geometry: { coordinates }, legs: [{ steps: [] }],
  }] }, 'walk');
  return {
    plan, savedAt: plan.fetchedAt, originLabel: from.name, destinationLabel: to.name,
    query: { from: from.coordinate, to: to.coordinate, mode: 'walk', transitTime: { kind: 'now' } },
  };
}

test('a disputed origin or destination keeps the original address, warning and sources for inspection', () => {
  const safe = catalog.materialize('overture:0b49a4a4-af6f-41a8-af33-92f1a40d5c90')!;
  const trips = [road(bertola, square), road(square, mall), road(mall, bertola), road(safe, square)];
  const rows = savedJourneyRows(trips);
  assert.deepEqual(rows.map(row => [row.origin?.id, row.destination?.id]), [
    [bertola.id, undefined], [undefined, mall.id], [mall.id, bertola.id], [undefined, undefined],
  ]);
  for (const [i, row] of rows.entries()) {
    assert.equal(row.journey, trips[i], 'removal must receive the original saved object');
    for (const place of [row.origin, row.destination]) {
      if (!place) continue;
      assert.deepEqual(place, catalog.materialize(place.id));
      assert.ok(positionNote(place)?.includes(place.address!));
      // Older plans contain just a label and coordinates. The recovered raw
      // record has no savedSnapshot flag, even though its pin is unsafe.
      for (const ready of [false, true]) {
        const review = reviewSavedContacts(place, ready);
        assert.ok(review.unavailable);
        assert.equal(review.details.phone, null);
        assert.equal(review.details.website, null);
        assert.equal(review.details.openingHours, undefined);
        assert.deepEqual(review.details.provenance, place.provenance);
      }
    }
  }
});

test('reviewing a legacy itinerary preserves its bytes and lets the user remove it individually', async () => {
  const legacy = JSON.stringify({ version: 1, journey: road(square, bertola) });
  const data = new Map([[JOURNEY_STORAGE_KEY, legacy]]);
  const saved = createSavedTravel();
  await saved.initialize({
    getItem: async key => data.get(key) ?? null,
    setItem: async (key, value) => data.set(key, value),
    removeItem: async key => data.delete(key),
  });
  const [row] = savedJourneyRows(saved.getSnapshot().journeys);
  assert.equal(row?.destination?.id, bertola.id);
  assert.equal(data.get(JOURNEY_STORAGE_KEY), legacy);
  assert.equal(await saved.saveJourney(road(square, mall)), true);
  assert.equal(await saved.removeJourney(row!.journey), true);
  assert.deepEqual(saved.getSnapshot().journeys.map(journey => journey.destinationLabel), [mall.name]);
});

test('all disputed catalog pins match exactly, even when shops share coordinates', () => {
  for (const place of catalog.entries) {
    const { latitude, longitude } = place.coordinate;
    assert.equal(Math.fround(latitude), latitude, 'review the precision gate on package changes');
    assert.equal(Math.fround(longitude), longitude);
    if (!disputedPin(place, catalog.metadata.release)) continue;
    assert.equal(disputedEndpoint(place.name, place.coordinate)?.id, place.id);
  }
  const at: Coordinate = bertola.coordinate;
  assert.equal(disputedEndpoint('Punto sulla mappa', at), undefined);
  assert.equal(disputedEndpoint(bertola.name.toLowerCase(), at), undefined);
  assert.equal(disputedEndpoint(bertola.name, { ...at, latitude: Math.fround(at.latitude + 0.00001) }), undefined);
  assert.equal(disputedEndpoint(bertola.name, { ...at, longitude: Math.fround(at.longitude + 0.00001) }), undefined);
});

test('launch, empty lists and ineligible points do not force the search or civic databases to load', () => {
  const probe = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { disputedEndpoint, savedJourneyRows } from './saved-journey-check';
    assert.deepEqual(savedJourneyRows([]), []);
    assert.equal(disputedEndpoint('Piazza Castello', { latitude: 45.0703, longitude: 7.6869 }), undefined);
    assert.equal(disputedEndpoint('Altro luogo', { latitude: 46, longitude: 8 }), undefined);
    for (const name of ['places.compact', 'places.index', 'osm-civic-checks.index', 'osm-civics', 'osm-streets', 'osm-pois']) {
      assert.equal(require.cache[require.resolve('../data/' + name + '.json')], undefined, name);
    }
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});
