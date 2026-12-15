import test from 'node:test';
import assert from 'node:assert/strict';
import type { SavedTravelSnapshot } from '../../services/saved-travel';
import { hasSavedTravel, savedSections, showJourney, showStops } from './saved-travel-panel';

const empty: SavedTravelSnapshot = {
  journeys: [], stops: [], journeyStatus: 'ready', stopsStatus: 'ready', journeyFailure: null, stopsFailure: null,
};

test('empty travel sections leave room for saved places, while unavailable records stay recoverable', () => {
  assert.equal(hasSavedTravel(empty), false);
  assert.equal(hasSavedTravel({ ...empty, journeyStatus: 'loading' }), true);
  assert.equal(hasSavedTravel({ ...empty, stopsStatus: 'unavailable' }), true);
  assert.equal(showJourney({ ...empty, journeyFailure: 'storage-unavailable' }), true);
  assert.equal(showStops({ ...empty, stopsFailure: 'stop-unavailable' }), true);
  const snapshot = { ...empty, stops: [{ saved: { id: 'a', name: 'Alfa', code: '101', coordinate: { latitude: 45, longitude: 7 }, datasetVersion: '1' }, current: { id: 'a', name: 'Alfa', code: '101', coordinate: { latitude: 45, longitude: 7 }, lines: [] } }] };
  assert.equal(showJourney(snapshot), false);
  assert.equal(showStops(snapshot), true);
  assert.equal(hasSavedTravel(snapshot), true);
});

test('a saved journey cannot hide the first place or every saved stop on a small screen', () => {
  const travel = { ...empty, journeyStatus: 'loading', stopsStatus: 'unavailable' } as const;
  assert.equal(savedSections(travel, 1).current, 'places');
  assert.equal(savedSections(travel, 1, 'stops').current, 'stops');
  assert.equal(savedSections(travel, 1, 'journey').current, 'journey');
  assert.equal(savedSections(travel, 0, 'places').current, 'stops', 'unreadable collections remain recoverable');
  assert.equal(savedSections(empty, 1, 'stops').current, 'places');
  assert.equal(savedSections(empty, 1).options.length, 1);
  assert.deepEqual(savedSections(empty, 0), { current: undefined, options: [] });
});
