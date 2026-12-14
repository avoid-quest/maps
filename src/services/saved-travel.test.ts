import test from 'node:test';
import assert from 'node:assert/strict';
import type { Stop } from '../domain/types';
import { departureAt, fetchedAt, from, journey, routedRoad, stopA, stopB, to } from './saved-travel.test-support';
import {
  createSavedTravel, datasetLabel, JOURNEY_STORAGE_KEY, STOPS_STORAGE_KEY, MAX_JOURNEY_BYTES, MAX_STOPS_BYTES, MAX_SAVED_STOPS,
  type SavedJourneyInput, encodeJourney, readJourney, MAX_SAVED_JOURNEYS, MAX_JOURNEYS_BYTES,
} from './saved-travel';

const savedAt = fetchedAt + 90_000;
const installed = new Map([stopA, stopB].map(stop => [stop.id, stop]));
const options = { now: () => savedAt, getStop: (id: string) => installed.get(id), datasetVersion: '20261011' };

function roadJourney(): SavedJourneyInput {
  const input = journey('walking-preview');
  input.query.mode = 'walk';
  input.plan = {
    id: 'walking-preview', mode: 'walk', distanceMeters: 600, durationSeconds: 500,
    walkingDurationSeconds: 500, walkingDistanceMeters: 600, waitingDurationSeconds: 0, transferCount: 0,
    geometry: [from, to], fetchedAt, source: 'FOSSGIS / OpenStreetMap', warnings: ['Anteprima senza guida vocale.'],
    legs: [{
      id: 'walking-leg', mode: 'walk', from: 'Partenza', to: 'Destinazione', transitLeg: false, interlineWithPreviousLeg: false,
      timingStatus: 'unknown', realTime: false, durationSeconds: 500, distanceMeters: 600, geometry: [from, to],
      steps: [{ instruction: 'Prosegui dritto', distanceMeters: 600, coordinate: from }],
    }],
  };
  return input;
}
test('a saved or swapped device endpoint is historical on both sides of old and compact journeys', () => {
  for (const entry of [journey(), routedRoad(20)]) {
    for (const field of ['originLabel', 'destinationLabel'] as const) {
      const saved = readJourney(encodeJourney({ ...entry, [field]: 'La tua posizione', savedAt }));
      assert.equal(saved[field], 'Posizione al salvataggio');
      assert.deepEqual(saved.query, entry.query);
    }
  }
});

function memory(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const calls: { method: 'get' | 'set' | 'remove'; key: string }[] = [];
  return {
    values, calls,
    getItem: async (key: string) => { calls.push({ method: 'get', key }); return values.get(key) ?? null; },
    setItem: async (key: string, value: string) => { calls.push({ method: 'set', key }); values.set(key, value); },
    removeItem: async (key: string) => { calls.push({ method: 'remove', key }); values.delete(key); },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const journeyBytes = (input = journey()) => JSON.stringify({ version: 1, journey: { ...input, savedAt } });
const stopBytes = () => JSON.stringify({ version: 1, stops: [{ id: stopA.id, code: stopA.code, name: stopA.name, coordinate: stopA.coordinate, datasetVersion: '20261011' }] });

test('one explicit selected plan round-trips query, original age and all timing states', async () => {
  const disk = memory(); const store = createSavedTravel(options);
  await store.initialize(disk);
  assert.equal(disk.calls.filter(call => call.method !== 'get').length, 0);
  const input = journey();
  assert.equal(await store.saveJourney(input), true);
  const first = store.getSnapshot().journeys[0]!;
  assert.equal(first.savedAt, savedAt);
  assert.equal(first.plan.fetchedAt, fetchedAt);
  assert.deepEqual(first.query, input.query);
  assert.deepEqual(first.plan.legs.map(leg => leg.timingStatus), ['prediction', 'cancelled', 'unknown', 'scheduled']);
  assert.deepEqual(first.plan.legs.map(leg => leg.realTime), [true, false, false, false]);
  const restored = createSavedTravel({ ...options, now: () => savedAt + 86_400_000 });
  await restored.initialize(disk);
  assert.deepEqual(restored.getSnapshot().journeys[0], first);
  assert.equal(restored.getSnapshot().journeyStatus, 'ready');
  assert.equal(restored.getSnapshot().journeyFailure, null);
  assert.equal(disk.calls.filter(call => call.method === 'set').length, 1, 'Restore must not rewrite timestamps');
  assert.equal(await restored.saveJourney(journey('replacement')), true);
  assert.equal(restored.getSnapshot().journeys[0]?.plan.id, 'replacement');
  assert.equal(await restored.clearJourneys(), true);
  assert.equal(disk.values.has(JOURNEY_STORAGE_KEY), false);
  assert.equal(restored.getSnapshot().journeys.length, 0);
  const empty = createSavedTravel(options); await empty.initialize(disk);
  assert.equal(empty.getSnapshot().journeys.length, 0);
});

test('road plans and fixed Rome departure/arrival queries survive without inventing fields', async () => {
  const departing = journey(); departing.query.transitTime = { kind: 'depart-at', date: '2026-10-12', time: '08:30' };
  const arriving = journey(); arriving.query.transitTime = { kind: 'arrive-by', date: '2026-10-12', time: '09:30:00' };
  for (const input of [roadJourney(), departing, arriving]) {
    const disk = memory(); const store = createSavedTravel(options); await store.initialize(disk);
    assert.equal(await store.saveJourney(input), true);
    const restored = createSavedTravel(options); await restored.initialize(disk);
    assert.deepEqual(restored.getSnapshot().journeys[0]?.query, input.query);
    assert.equal(restored.getSnapshot().journeys[0]?.plan.departureAt, input.plan.departureAt);
    assert.equal(restored.getSnapshot().journeys[0]?.plan.legs[0]?.steps.length, input.plan.legs[0]!.steps.length);
  }
});

test('opening a saved road cannot carry an unrelated Mezzi date into a new trip', async () => {
  for (const input of [roadJourney(), routedRoad(20, 'bicycle'), routedRoad(20, 'car')]) {
    const when = { kind: 'arrive-by', date: '2026-10-12', time: '09:30' } as const;
    input.query.transitTime = when;
    const legacy = encodeJourney({ ...input, savedAt });
    const disk = memory({ [JOURNEY_STORAGE_KEY]: legacy });
    const store = createSavedTravel(options);
    await store.initialize(disk);
    assert.deepEqual(store.getSnapshot().journeys[0]?.query.transitTime, { kind: 'now' });
    assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), legacy, 'loading old saves never rewrites storage');
    assert.equal(await store.saveJourney(input), true);
    assert.deepEqual(store.getSnapshot().journeys[0]?.query.transitTime, { kind: 'now' });
    assert.doesNotMatch(disk.values.get(JOURNEY_STORAGE_KEY)!, /arrive-by/);
    assert.deepEqual(input.query.transitTime, when, 'comparing modes in the open planner still keeps the time');
  }
});

test('long routed roads fit the saved journey and restore exact identity, path, steps and source age', async () => {
  for (const mode of ['car', 'bicycle', 'walk'] as const) {
    const input = routedRoad(5_000, mode);
    const disk = memory(); const store = createSavedTravel(options); await store.initialize(disk);
    assert.ok(Buffer.byteLength(journeyBytes(input)) > MAX_JOURNEY_BYTES);
    assert.equal(await store.saveJourney(input), true);
    const raw = disk.values.get(JOURNEY_STORAGE_KEY)!;
    assert.ok(Buffer.byteLength(raw) < MAX_JOURNEY_BYTES / 2);
    const restored = createSavedTravel(options); await restored.initialize(disk);
    const saved = restored.getSnapshot().journeys[0]!;
    assert.deepEqual(saved, store.getSnapshot().journeys[0]);
    assert.equal(saved.plan.id, input.plan.id);
    assert.equal(saved.plan.legs[0]!.id, input.plan.legs[0]!.id);
    assert.deepEqual(saved.plan.geometry, input.plan.geometry);
    assert.deepEqual(saved.plan.legs[0]!.steps, input.plan.legs[0]!.steps);
    assert.equal(saved.plan.fetchedAt, fetchedAt);
    assert.equal(saved.savedAt, savedAt);
    assert.equal(disk.calls.filter(call => call.method === 'set').length, 1);
  }
});

test('old road records are read without migration and only exact road duplicates can change format', async () => {
  const original = routedRoad(5); const raw = journeyBytes(original);
  const disk = memory({ [JOURNEY_STORAGE_KEY]: raw }); const store = createSavedTravel(options); await store.initialize(disk);
  assert.equal(store.getSnapshot().journeys[0]?.plan.id, original.plan.id);
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), raw);
  assert.ok(disk.calls.every(call => call.method === 'get'));
  const distinctPath = routedRoad(5); distinctPath.plan.legs[0]!.geometry = [from, ...distinctPath.plan.geometry.slice(1)];
  const distinctLeg = routedRoad(5); distinctLeg.plan.legs[0]!.id = 'another-leg';
  const customId = routedRoad(5); customId.plan.id = customId.plan.legs[0]!.id = 'another-route';
  for (const input of [distinctPath, distinctLeg, customId, journey()]) {
    assert.equal(await store.saveJourney(input), true);
    const stored = JSON.parse(disk.values.get(JOURNEY_STORAGE_KEY)!);
    const first = stored.version === 3 ? JSON.parse(stored.journeys[0]) : stored;
    assert.equal(first.version, 1);
    const restored = createSavedTravel(options); await restored.initialize(disk);
    assert.deepEqual(restored.getSnapshot().journeys[0], store.getSnapshot().journeys[0]);
  }
});

test('version 2 defines exact longitude-first road identities independently of the current router', async () => {
  const saved = roadJourney(); const leg = saved.plan.legs[0]!;
  saved.query.from = { longitude: -122.4345687, latitude: 37.76 };
  saved.query.to = { longitude: -122.45, latitude: 37.73 };
  leg.steps[0]!.coordinate = saved.query.from;
  const plan = {
    ...saved.plan, id: undefined, geometry: [[-122.4345687, 37.76], [-122.45, 37.73]],
    legs: [{ ...leg, id: undefined, geometry: undefined }],
  };
  const raw = JSON.stringify({ version: 2, journey: { ...saved, savedAt, plan } });
  const disk = memory({ [JOURNEY_STORAGE_KEY]: raw });
  const restored = createSavedTravel(options); await restored.initialize(disk);
  const route = restored.getSnapshot().journeys[0]!.plan;
  assert.equal(route.id, 'road:walk:[[-122.4345687,37.76],[-122.45,37.73]]');
  assert.equal(route.legs[0]!.id, route.id);
  assert.deepEqual(route.geometry, [saved.query.from, saved.query.to]);
  assert.deepEqual(route.legs[0]!.geometry, route.geometry);
  assert.ok(disk.calls.every(call => call.method === 'get'));
});

test('invalid or ambiguous compact roads stay unavailable without altering their stored bytes', async () => {
  const disk = memory(); const store = createSavedTravel(options); await store.initialize(disk);
  assert.equal(await store.saveJourney(routedRoad(5)), true);
  const raw = disk.values.get(JOURNEY_STORAGE_KEY)!;
  const { journey: saved } = JSON.parse(raw);
  const { plan } = saved; const [leg] = plan.legs;
  for (const change of [
    { geometry: [[7, 45], [7, 91]] }, { geometry: [[7, 45], [7, '45']] }, { geometry: [[7, 45]] },
    { geometry: Array(10_000).fill([7, 45]) }, { legs: [leg, leg] }, { mode: 'transit' }, { id: 'ambiguous' },
    { legs: [{ ...leg, id: 'ambiguous' }] }, { legs: [{ ...leg, geometry: [] }] },
    { legs: [{ ...leg, mode: 'walk' }] }, { legs: [{ ...leg, transitLeg: true }] }, { fetchedAt: -1 },
  ]) {
    const corrupt = JSON.stringify({ version: 2, journey: { ...saved, plan: { ...plan, ...change } } });
    const sample = memory({ [JOURNEY_STORAGE_KEY]: corrupt });
    const restored = createSavedTravel(options); await restored.initialize(sample);
    assert.equal(restored.getSnapshot().journeyStatus, 'unavailable');
    assert.equal(restored.getSnapshot().journeys.length, 0);
    assert.equal(sample.values.get(JOURNEY_STORAGE_KEY), corrupt);
  }
});

test('missing points, oversized records and failed compact saves retain the last committed journey', async () => {
  const disk = memory(); const store = createSavedTravel(options);
  let fail = false;
  await store.initialize({ ...disk, setItem: async (key, value) => {
    if (fail) throw new Error('Storage unavailable');
    return disk.setItem(key, value);
  } });
  assert.equal(await store.saveJourney(routedRoad(10)), true);
  const previous = store.getSnapshot().journeys[0]; const raw = disk.values.get(JOURNEY_STORAGE_KEY);
  const damaged = routedRoad(5);
  const path = damaged.plan.geometry.slice(); delete path[2];
  damaged.plan.legs[0]!.geometry = path;
  assert.equal(await store.saveJourney(damaged), false);
  assert.equal(store.getSnapshot().journeyFailure, 'invalid-data');
  const oversized = routedRoad(5);
  oversized.plan.legs[0]!.steps = Array(135).fill({ instruction: '🚌'.repeat(1_000), distanceMeters: 1 });
  assert.equal(await store.saveJourney(oversized), false);
  assert.equal(store.getSnapshot().journeyFailure, 'too-large');
  assert.equal(disk.calls.filter(call => call.method === 'set').length, 1);
  fail = true;
  assert.equal(await store.saveJourney(routedRoad(5_000)), false);
  assert.equal(store.getSnapshot().journeyFailure, 'storage-unavailable');
  assert.equal(store.getSnapshot().journeys[0], previous);
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), raw);
});

test('allowlists discard nested extra fields and queued save captures an independent immutable input', async () => {
  const disk = memory(); const store = createSavedTravel(options); await store.initialize(disk);
  const input = roadJourney();
  Object.assign(input, { unwanted: 'discard-me' });
  Object.assign(input.query, { unwanted: 'discard-me' });
  Object.assign(input.plan, { unwanted: 'discard-me' });
  Object.assign(input.plan.legs[0]!, { unwanted: 'discard-me' });
  Object.assign(input.plan.legs[0]!.steps[0]!, { maneuver: { type: 'turn', modifier: 'right', unwanted: 'discard-me' }, unwanted: 'discard-me' });
  const saved = store.saveJourney(input);
  input.destinationLabel = 'Changed after click'; input.plan.geometry = [];
  assert.equal(await saved, true);
  assert.equal(store.getSnapshot().journeys[0]?.destinationLabel, 'Fermata pubblica');
  assert.equal(store.getSnapshot().journeys[0]?.plan.geometry.length, 2);
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY)!.includes('discard-me'), false);
  assert.ok(Object.isFrozen(store.getSnapshot().journeys[0]?.plan.legs[0]));
  const raw = JSON.parse(disk.values.get(JOURNEY_STORAGE_KEY)!);
  raw.journey.plan.legs[0].steps[0].unwanted = 'discard-me';
  disk.values.set(JOURNEY_STORAGE_KEY, JSON.stringify(raw));
  const restored = createSavedTravel(options); await restored.initialize(disk);
  assert.equal(JSON.stringify(restored.getSnapshot()).includes('discard-me'), false);
  assert.deepEqual(restored.getSnapshot().journeys[0]?.plan.legs[0]!.steps[0]!.maneuver, { type: 'turn', modifier: 'right' });
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY)!.includes('discard-me'), true, 'Reading must not silently rewrite stored bytes');
});

test('malformed nested schema and inconsistent plans never replace the last saved journey', async () => {
  const corruptions: ((input: SavedJourneyInput) => void)[] = [
    value => { value.query.from = { latitude: NaN, longitude: 7 }; },
    value => { value.query.to.longitude = 181; },
    value => { value.query.mode = 'walk'; },
    value => { value.query.transitTime = { kind: 'depart-at', date: '2026-02-30', time: '08:30' }; },
    value => { value.query.transitTime = { kind: 'depart-at', date: '2026-03-29', time: '02:30' }; },
    value => { value.originLabel = ''; },
    value => { value.plan.fetchedAt = Infinity; },
    value => { value.plan.durationSeconds = -1; },
    value => { value.plan.legs[0]!.realTime = false; },
    value => { value.plan.legs[0]!.arrivalAt = departureAt - 1; },
    value => { value.plan.legs[0]!.durationSeconds = 999; },
    value => { value.plan.legs[0]!.serviceDate = '20260230'; },
    value => { value.plan.legs[0]!.fromStop!.coordinate = { latitude: 91, longitude: 7 }; },
    value => { value.plan.legs[1]!.id = value.plan.legs[0]!.id; },
    value => { value.plan.legs[0]!.interlineWithPreviousLeg = true; },
    value => { value.plan.transferCount = 3.5; },
    value => { value.plan.transferCount = 0; },
    value => { value.plan.legs = []; },
    value => { value.plan.geometry = [null as unknown as typeof from]; },
    value => { value.plan.walkingDurationSeconds = 100_000; },
    value => { value.plan.source = undefined as unknown as string; },
  ];
  for (const corrupt of corruptions) {
    const disk = memory({ [JOURNEY_STORAGE_KEY]: journeyBytes() });
    const original = disk.values.get(JOURNEY_STORAGE_KEY);
    const store = createSavedTravel(options); await store.initialize(disk);
    const input = structuredClone(journey('invalid-replacement')); corrupt(input);
    assert.equal(await store.saveJourney(input), false);
    assert.equal(store.getSnapshot().journeyFailure, 'invalid-data');
    assert.equal(store.getSnapshot().journeys[0]?.plan.id, 'selected-alternative');
    assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), original);
  }
});

test('byte bounds include UTF-8 and collection limits without truncating the existing snapshot', async () => {
  const disk = memory({ [JOURNEY_STORAGE_KEY]: journeyBytes() });
  const store = createSavedTravel(options); await store.initialize(disk);
  const large = journey('🚌'.repeat(131_000));
  const raw = journeyBytes(large);
  assert.ok(raw.length < MAX_JOURNEY_BYTES);
  assert.ok(Buffer.byteLength(raw, 'utf8') > MAX_JOURNEY_BYTES);
  assert.equal(await store.saveJourney(large), false);
  assert.equal(store.getSnapshot().journeyFailure, 'too-large');
  const excessive = journey(); excessive.plan.geometry = Array.from({ length: 20_001 }, () => from);
  assert.equal(await store.saveJourney(excessive), false);
  assert.equal(store.getSnapshot().journeyFailure, 'too-large');
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), journeyBytes());
});

test('corrupt or unsupported journey bytes remain untouched while valid stops still load', async () => {
  const unsupported = JSON.stringify({ version: 3, journey: { ...journey(), savedAt } });
  for (const raw of ['', '{', '{}', unsupported, '{"version":2,"journey":{}}', '{"version":1,"journey":null}', 'x'.repeat(MAX_JOURNEY_BYTES + 1)]) {
    const disk = memory({ [JOURNEY_STORAGE_KEY]: raw, [STOPS_STORAGE_KEY]: stopBytes() });
    const store = createSavedTravel(options); await store.initialize(disk);
    assert.equal(store.getSnapshot().journeyStatus, 'unavailable');
    assert.equal(store.getSnapshot().stopsStatus, 'ready');
    assert.equal(store.getSnapshot().stops[0]?.current?.id, stopA.id);
    assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), raw);
    assert.equal(disk.calls.filter(call => call.method !== 'get').length, 0);
    assert.equal(await store.saveJourney(journey()), false, 'A new trip must never overwrite an unreadable collection');
    assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), raw);
    assert.equal(await store.clearJourneys(), true);
    assert.equal(await store.saveJourney(journey()), true);
    assert.equal(store.getSnapshot().journeyStatus, 'ready');
  }
});

test('failed reads keep independent outcomes and do not overwrite unreadable bytes', async () => {
  const disk = memory({ [JOURNEY_STORAGE_KEY]: journeyBytes(), [STOPS_STORAGE_KEY]: stopBytes() });
  const store = createSavedTravel(options);
  await store.initialize({ ...disk, getItem: async key => {
    if (key === JOURNEY_STORAGE_KEY) throw new Error('private storage error');
    return disk.getItem(key);
  } });
  assert.equal(store.getSnapshot().journeyFailure, 'storage-unavailable');
  assert.equal(store.getSnapshot().stopsStatus, 'ready');
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), journeyBytes());
  assert.equal(JSON.stringify(store.getSnapshot()).includes('private storage error'), false);
  assert.equal(await store.clearJourneys(), true);
  assert.equal(store.getSnapshot().journeyStatus, 'ready');
  assert.equal(store.getSnapshot().journeyFailure, null);
  assert.equal(disk.values.has(JOURNEY_STORAGE_KEY), false);
});

test('failed save and failed removal preserve committed values and report no success', async () => {
  const disk = memory({ [JOURNEY_STORAGE_KEY]: journeyBytes(), [STOPS_STORAGE_KEY]: stopBytes() });
  const store = createSavedTravel(options);
  await store.initialize({ ...disk, setItem: async () => { throw new Error('full'); }, removeItem: async () => { throw new Error('unavailable'); } });
  assert.equal(await store.saveJourney(journey('replacement')), false);
  assert.equal(await store.clearJourneys(), false);
  assert.equal(store.getSnapshot().journeys[0]?.plan.id, 'selected-alternative');
  assert.equal(store.getSnapshot().journeyFailure, 'storage-unavailable');
  assert.equal(await store.saveStop(stopB.id), false);
  assert.equal(await store.removeStop(stopA.id), false);
  assert.equal(await store.clearStops(), false);
  assert.deepEqual(store.getSnapshot().stops.map(item => item.saved.id), [stopA.id]);
  assert.equal(store.getSnapshot().stopsFailure, 'storage-unavailable');
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), journeyBytes());
  assert.equal(disk.values.get(STOPS_STORAGE_KEY), stopBytes());
});

test('clear wins delayed initialization for both keys without waiting for the reads', async () => {
  const originalJourney = journeyBytes(); const originalStops = stopBytes();
  const disk = memory({ [JOURNEY_STORAGE_KEY]: originalJourney, [STOPS_STORAGE_KEY]: originalStops });
  const journeyRead = deferred<string | null>(); const stopsRead = deferred<string | null>();
  const store = createSavedTravel(options);
  const initialized = store.initialize({ ...disk, getItem: key => key === JOURNEY_STORAGE_KEY ? journeyRead.promise : stopsRead.promise });
  assert.equal(await store.clearJourneys(), true);
  assert.equal(await store.clearStops(), true);
  journeyRead.resolve(originalJourney); stopsRead.resolve(originalStops);
  await initialized;
  assert.equal(store.getSnapshot().journeys.length, 0);
  assert.deepEqual(store.getSnapshot().stops, []);
  assert.equal(store.getSnapshot().journeyStatus, 'ready');
  assert.equal(store.getSnapshot().stopsStatus, 'ready');
  assert.equal(disk.values.size, 0);
});

test('saving waits for availability, never replacing an unread legacy save', async () => {
  for (const fail of [false, true]) {
    const disk = memory({ [JOURNEY_STORAGE_KEY]: journeyBytes() }); const reading = deferred<string | null>();
    const store = createSavedTravel(options);
    const initialized = store.initialize({ ...disk,
      getItem: key => key === JOURNEY_STORAGE_KEY ? reading.promise : disk.getItem(key),
      setItem: async (key, value) => { if (fail) throw new Error('full'); await disk.setItem(key, value); },
    });
    assert.equal(await store.saveJourney(journey('new')), false);
    assert.equal(store.getSnapshot().journeyFailure, 'not-ready');
    reading.resolve(journeyBytes()); await initialized;
    assert.equal(store.getSnapshot().journeys[0]?.plan.id, 'selected-alternative');
    assert.equal(await store.saveJourney(journey('new')), !fail);
    assert.equal(store.getSnapshot().journeys.length, fail ? 1 : 2);
    assert.equal(store.getSnapshot().journeys[0]?.plan.id, fail ? 'selected-alternative' : 'new');
    assert.equal(store.getSnapshot().journeyFailure, fail ? 'storage-unavailable' : null);
  }
});

test('serialized older writes cannot resurrect a cleared journey, while a later explicit save may', async () => {
  const disk = memory(); const writing = deferred<void>(); const started = deferred<void>();
  const store = createSavedTravel(options);
  let delayed = true;
  await store.initialize({ ...disk, setItem: async (key, value) => {
    if (delayed) { delayed = false; started.resolve(); await writing.promise; }
    await disk.setItem(key, value);
  } });
  const oldSave = store.saveJourney(journey('old')); await started.promise;
  const cleared = store.clearJourneys();
  const seen: (string | undefined)[] = [];
  store.subscribe(() => seen.push(store.getSnapshot().journeys[0]?.plan.id));
  assert.equal(disk.calls.filter(call => call.method === 'remove').length, 0, 'Removal must follow the older write');
  writing.resolve(); assert.equal(await oldSave, true); assert.equal(await cleared, true);
  assert.equal(disk.values.has(JOURNEY_STORAGE_KEY), false);
  assert.equal(store.getSnapshot().journeys.length, 0);
  assert.ok(!seen.includes('old'));
  assert.equal(await store.saveJourney(journey('deliberate-later-save')), true);
  assert.equal(store.getSnapshot().journeys[0]?.plan.id, 'deliberate-later-save');
});

test('a notification from the other key cannot expose an old read while removal is pending', async () => {
  const disk = memory({ [JOURNEY_STORAGE_KEY]: journeyBytes() });
  const reading = deferred<string | null>(); const removing = deferred<void>(); const removalStarted = deferred<void>();
  const store = createSavedTravel(options);
  const initialized = store.initialize({ ...disk,
    getItem: key => key === JOURNEY_STORAGE_KEY ? reading.promise : disk.getItem(key),
    removeItem: async key => { removalStarted.resolve(); await removing.promise; await disk.removeItem(key); },
  });
  const cleared = store.clearJourneys(); await removalStarted.promise;
  reading.resolve(journeyBytes()); await initialized;
  assert.equal(await store.saveStop(stopA.id), true, 'The other key remains independently writable');
  assert.equal(store.getSnapshot().journeys.length, 0, 'An unrelated notification must not reveal the obsolete read');
  removing.resolve(); assert.equal(await cleared, true);
  assert.equal(store.getSnapshot().journeys.length, 0);
});

test('a failed removal after a late read shows the retained record and an honest error', async () => {
  const disk = memory({ [JOURNEY_STORAGE_KEY]: journeyBytes() });
  const reading = deferred<string | null>(); const removing = deferred<void>();
  const store = createSavedTravel(options);
  const initialized = store.initialize({ ...disk,
    getItem: key => key === JOURNEY_STORAGE_KEY ? reading.promise : disk.getItem(key),
    removeItem: async () => { await removing.promise; throw new Error('failed removal'); },
  });
  const cleared = store.clearJourneys();
  reading.resolve(journeyBytes()); await initialized;
  removing.resolve(); assert.equal(await cleared, false);
  assert.equal(store.getSnapshot().journeys[0]?.plan.id, 'selected-alternative');
  assert.equal(store.getSnapshot().journeyFailure, 'storage-unavailable');
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), journeyBytes());
});

test('a queued failure retains the last committed earlier write and queues remain usable', async () => {
  const disk = memory(); let attempts = 0; const store = createSavedTravel(options);
  await store.initialize({ ...disk, setItem: async (key, value) => {
    if (++attempts === 2) throw new Error('full');
    await disk.setItem(key, value);
  } });
  const first = store.saveJourney(journey('first')); const second = store.saveJourney(journey('second'));
  assert.equal(await first, true); assert.equal(await second, false);
  assert.equal(store.getSnapshot().journeys[0]?.plan.id, 'first');
  assert.equal(store.getSnapshot().journeyFailure, 'storage-unavailable');
  assert.equal(await store.saveJourney(journey('third')), true);
  assert.equal(store.getSnapshot().journeys[0]?.plan.id, 'third');
  assert.equal(store.getSnapshot().journeyFailure, null);
});

test('saved stops use exact installed ID/code/coordinates; missing or changed identities remain removable', async () => {
  const disk = memory(); const store = createSavedTravel(options); await store.initialize(disk);
  assert.equal(await store.saveStop(stopA.id), true);
  assert.equal(await store.saveStop(stopB.id), true);
  assert.equal(await store.saveStop(stopA.id), true);
  assert.deepEqual(store.getSnapshot().stops.map(item => item.saved.id), [stopA.id, stopB.id]);
  assert.equal(await store.saveStop(stopA.code), false, 'A public code must not be substituted for an installed ID');
  assert.equal(store.getSnapshot().stopsFailure, 'stop-unavailable');
  const variants: (Stop | undefined)[] = [undefined, { ...stopA, id: 'other' }, { ...stopA, code: '999' }, { ...stopA, coordinate: { ...from, longitude: from.longitude + 0.00001 } }];
  for (const variant of variants) {
    const sampleDisk = memory(Object.fromEntries(disk.values));
    const restored = createSavedTravel({ ...options, getStop: id => id === stopA.id ? variant : installed.get(id), datasetVersion: '20261012' });
    await restored.initialize(sampleDisk);
    assert.equal(restored.getSnapshot().stops[0]!.current, null);
    assert.equal(restored.getSnapshot().stops[1]!.current?.id, stopB.id);
    assert.equal(await restored.removeStop(stopA.id), true);
    assert.deepEqual(restored.getSnapshot().stops.map(item => item.saved.id), [stopB.id]);
  }
  const upgraded = createSavedTravel({ ...options, datasetVersion: '20261012' }); await upgraded.initialize(disk);
  assert.equal(upgraded.getSnapshot().stops[0]!.current?.id, stopA.id, 'An unchanged stop remains usable in a newer package');
  assert.equal(upgraded.getSnapshot().stops[0]!.saved.datasetVersion, '20261011');
});

test('a saved public line survives restart and new timetables, never substituting a similar line or a moved platform', async () => {
  const disk = memory({ [STOPS_STORAGE_KEY]: stopBytes() });
  let latest = { ...stopA, lines: ['13', '13+', '58/'] };
  const active = { ...options, getStop: (id: string) => id === latest.id ? latest : installed.get(id) };
  const store = createSavedTravel(active);
  await store.initialize(disk);
  assert.equal(store.getSnapshot().stops[0]!.line, undefined, 'an earlier save still opens every line');
  assert.ok(await store.saveStop(latest, '13+'));
  const original = disk.values.get(STOPS_STORAGE_KEY);
  const reload = async () => {
    const reopened = createSavedTravel({ ...active, datasetVersion: '20261012' });
    await reopened.initialize(disk);
    return reopened.getSnapshot().stops[0]!;
  };
  const initial = await reload();
  assert.equal(initial.line, '13+');
  assert.equal(initial.saved.line, '13+');
  latest = { ...latest, name: 'RUBIANA · CENTRO', lines: ['58/', '13+', '13'] };
  assert.equal((await reload()).line, '13+');
  latest = { ...latest, lines: ['13', '58/'] };
  const changed = await reload();
  assert.equal(changed.current?.code, latest.code);
  assert.equal(changed.saved.line, '13+');
  assert.equal(changed.line, undefined, '13+ must not quietly turn into 13');
  assert.equal(await store.saveStop(latest, '13+'), false);
  assert.equal(store.getSnapshot().stopsFailure, 'line-unavailable');
  const shown = latest;
  latest = { ...latest, coordinate: { ...from, longitude: from.longitude + 0.00001 }, lines: ['13+'] };
  const moved = await reload();
  assert.equal(moved.current, null);
  assert.equal(moved.line, undefined);
  assert.equal(await store.saveStop(shown), false, 'a stale tap cannot save a different platform');
  assert.equal(store.getSnapshot().stopsFailure, 'stop-unavailable');
  assert.equal(disk.values.get(STOPS_STORAGE_KEY), original);
  latest = { ...shown, lines: ['13+', '58/'] };
  assert.equal((await reload()).line, '13+', 'rollback restores the old preference without rewriting it');
  assert.ok(await store.saveStop(latest, '58/'));
  assert.equal((await reload()).line, '58/');
  assert.ok(await store.saveStop(latest));
  assert.equal((await reload()).saved.line, undefined, 'removing the filter keeps the saved stop');
  assert.equal(store.getSnapshot().stops.length, 1);
});

test('explicit save replaces a changed same-ID stop; a failed replacement preserves the unavailable shortcut', async () => {
  const originalBytes = stopBytes();
  const disk = memory({ [STOPS_STORAGE_KEY]: originalBytes });
  const current = { ...stopA, code: 'updated-code', coordinate: { ...from, longitude: from.longitude + 0.00001 } };
  let fail = true;
  const store = createSavedTravel({ ...options, getStop: id => id === current.id ? current : undefined, datasetVersion: '20261012' });
  await store.initialize({ ...disk, setItem: async (key, value) => {
    if (fail) throw new Error('Storage unavailable');
    return disk.setItem(key, value);
  } });
  assert.equal(store.getSnapshot().stops[0]!.current, null);
  assert.equal(await store.saveStop(current.id), false);
  assert.equal(disk.values.get(STOPS_STORAGE_KEY), originalBytes);
  assert.equal(store.getSnapshot().stops[0]!.saved.code, stopA.code);
  assert.equal(store.getSnapshot().stops[0]!.current, null);
  fail = false;
  assert.equal(await store.saveStop(current.id), true);
  assert.equal(store.getSnapshot().stops.length, 1);
  assert.equal(store.getSnapshot().stops[0]!.saved.code, current.code);
  assert.deepEqual(store.getSnapshot().stops[0]!.current?.coordinate, current.coordinate);
  const reloaded = createSavedTravel({ ...options, getStop: id => id === current.id ? current : undefined });
  await reloaded.initialize(disk);
  assert.equal(reloaded.getSnapshot().stops[0]!.current?.code, current.code);
});

test('corrupt stop data cannot be silently discarded by adding or removing one stop', async () => {
  for (const raw of ['', '{', '{"version":2,"stops":[]}', '{"version":1,"stops":[{}]}', 'x'.repeat(MAX_STOPS_BYTES + 1)]) {
    const disk = memory({ [STOPS_STORAGE_KEY]: raw, [JOURNEY_STORAGE_KEY]: journeyBytes() });
    const store = createSavedTravel(options); await store.initialize(disk);
    assert.equal(store.getSnapshot().stopsStatus, 'unavailable');
    assert.equal(store.getSnapshot().journeyStatus, 'ready');
    assert.equal(await store.saveStop(stopA.id), false);
    assert.equal(await store.removeStop(stopA.id), false);
    assert.equal(disk.values.get(STOPS_STORAGE_KEY), raw);
    assert.equal(await store.clearStops(), true);
    assert.equal(await store.saveStop(stopA.id), true);
    assert.equal(store.getSnapshot().stops.length, 1);
  }
});

test('stop storage is bounded and queued additions/removals do not lose each other', async () => {
  const disk = memory();
  const getStop = (id: string): Stop => ({ ...stopA, id, code: id });
  const store = createSavedTravel({ ...options, getStop }); await store.initialize(disk);
  const saved = Array.from({ length: MAX_SAVED_STOPS }, (_, index) => store.saveStop(String(index)));
  assert.ok((await Promise.all(saved)).every(Boolean));
  assert.equal(store.getSnapshot().stops.length, MAX_SAVED_STOPS);
  assert.equal(await store.saveStop('extra'), false);
  assert.equal(store.getSnapshot().stopsFailure, 'limit-reached');
  assert.equal(await store.saveStop('0'), true, 'Replacing an existing stop does not consume another slot');
  const remove = store.removeStop('0'); const add = store.saveStop('extra');
  assert.equal(await remove, true); assert.equal(await add, true);
  assert.equal(store.getSnapshot().stops.length, MAX_SAVED_STOPS);
  assert.equal(store.getSnapshot().stops[0]!.saved.id, 'extra');
  assert.ok(Buffer.byteLength(disk.values.get(STOPS_STORAGE_KEY)!, 'utf8') <= MAX_STOPS_BYTES);
});

test('stable subscriptions, idempotent initialization and observers cannot break persistence', async () => {
  const disk = memory(); const store = createSavedTravel(options);
  const getSnapshot = store.getSnapshot; const subscribe = store.subscribe;
  assert.equal(getSnapshot(), getSnapshot());
  assert.equal(await store.saveJourney(journey()), false);
  assert.equal(getSnapshot().journeyFailure, 'not-ready');
  const first = store.initialize(disk); const second = store.initialize({
    getItem: async () => { throw new Error('Must not initialize a different store'); },
    setItem: disk.setItem, removeItem: disk.removeItem,
  });
  assert.equal(first, second); await first;
  assert.equal(disk.calls.filter(call => call.method === 'get').length, 2);
  assert.equal(getSnapshot(), getSnapshot());
  let observed = 0;
  const unsubscribe = subscribe(() => { observed++; throw new Error('Observer failure'); });
  assert.equal(await store.saveJourney(journey()), true);
  assert.equal(observed, 1); unsubscribe();
  assert.equal(await store.clearJourneys(), true);
  assert.equal(observed, 1);
  assert.equal(store.getSnapshot, getSnapshot); assert.equal(store.subscribe, subscribe);
});

test('failure callbacks contain only fixed states at actual read, parse, write and removal failures', async () => {
  const events: unknown[][] = [];
  const onFailure = (...args: unknown[]) => { events.push(args); };
  const disk = memory({ [JOURNEY_STORAGE_KEY]: 'private malformed record', [STOPS_STORAGE_KEY]: stopBytes() });
  const store = createSavedTravel({ ...options, onFailure });
  await store.initialize({ ...disk, getItem: async key => {
    if (key === STOPS_STORAGE_KEY) throw new Error('private read message with stop identifiers');
    return disk.getItem(key);
  } });
  assert.deepEqual(events.map(event => event[0]).sort(), ['invalid', 'read-failed']);
  assert.ok(events.every(event => event.length === 1 && typeof event[0] === 'string'));
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), 'private malformed record');
  await store.initialize(disk);
  assert.equal(events.length, 2, 'Idempotent initialization cannot duplicate failure events');
  assert.equal(await store.clearJourneys(), true);
  assert.equal(await store.saveJourney(journey()), true);
  assert.equal(await store.clearStops(), true);
  assert.equal(events.length, 2, 'Successful recovery is not a failure');

  const failed = createSavedTravel({ ...options, onFailure });
  await failed.initialize({ ...disk,
    setItem: async () => { throw new Error('private write message with coordinates'); },
    removeItem: async () => { throw new Error('private removal message with a destination'); },
  });
  assert.equal(await failed.saveJourney(journey()), false);
  assert.equal(await failed.saveStop(stopA.id), false);
  assert.equal(await failed.clearJourneys(), false);
  assert.equal(await failed.clearStops(), false);
  assert.deepEqual(events.slice(2), [['write-failed'], ['write-failed'], ['remove-failed'], ['remove-failed']]);
  assert.equal(JSON.stringify(events).includes('private'), false);
  assert.equal(JSON.stringify(events).includes(JOURNEY_STORAGE_KEY), false);
  assert.equal(JSON.stringify(events).includes(stopA.id), false);
});

test('unsupported and oversized persisted data emit invalid without exposing bytes or repeating on rejected edits', async () => {
  for (const raw of ['{"version":3,"journey":{}}', '🚌'.repeat(MAX_JOURNEY_BYTES)]) {
    const events: string[] = [];
    const disk = memory({ [JOURNEY_STORAGE_KEY]: raw, [STOPS_STORAGE_KEY]: '{"version":2,"stops":[]}' });
    const store = createSavedTravel({ ...options, onFailure: state => { events.push(state); } });
    await store.initialize(disk);
    assert.deepEqual(events, ['invalid', 'invalid']);
    assert.equal(await store.saveStop(stopA.id), false);
    assert.equal(await store.removeStop(stopA.id), false);
    assert.deepEqual(events, ['invalid', 'invalid'], 'Rejected mutations do not repeat an earlier failed-read event');
    assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), raw);
  }
});

test('expected validation, capacity, readiness and stale-stop outcomes emit no diagnostic event', async () => {
  const events: string[] = [];
  const disk = memory({ [STOPS_STORAGE_KEY]: stopBytes() });
  const store = createSavedTravel({ ...options,
    getStop: id => /^\d+$/.test(id) ? { ...stopA, id, code: `current-${id}` } : undefined,
    onFailure: state => { events.push(state); },
  });
  assert.equal(await store.saveJourney(journey()), false);
  await store.initialize(disk);
  assert.equal(store.getSnapshot().stops[0]!.current, null);
  assert.equal(await store.saveStop('missing'), false);
  const invalidInput = journey(); invalidInput.destinationLabel = '';
  assert.equal(await store.saveJourney(invalidInput), false);
  assert.equal(await store.saveJourney(journey('🚌'.repeat(131_000))), false);
  for (let index = 0; index < MAX_SAVED_STOPS; index++) assert.equal(await store.saveStop(String(index)), true);
  assert.equal(await store.saveStop(String(MAX_SAVED_STOPS)), false);
  assert.equal(store.getSnapshot().stopsFailure, 'limit-reached');
  assert.deepEqual(events, []);
});

test('throwing failure callbacks cannot change storage outcomes, preserved values or queue recovery', async () => {
  const events: string[] = [];
  const disk = memory({ [JOURNEY_STORAGE_KEY]: journeyBytes(), [STOPS_STORAGE_KEY]: 'invalid saved stops' });
  let fail = true;
  const store = createSavedTravel({ ...options, onFailure: state => {
    events.push(state);
    throw new Error('Callback failed');
  } });
  await store.initialize({ ...disk,
    getItem: async key => { if (fail && key === JOURNEY_STORAGE_KEY) throw new Error('Read failed'); return disk.getItem(key); },
    setItem: async (key, value) => { if (fail) throw new Error('Write failed'); return disk.setItem(key, value); },
    removeItem: async key => { if (fail) throw new Error('Removal failed'); return disk.removeItem(key); },
  });
  assert.equal(store.getSnapshot().journeyFailure, 'storage-unavailable');
  assert.equal(store.getSnapshot().stopsFailure, 'invalid-data');
  assert.equal(await store.saveJourney(journey('replacement')), false);
  assert.equal(await store.clearJourneys(), false);
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), journeyBytes());
  assert.deepEqual(events, ['read-failed', 'invalid', 'remove-failed']);
  fail = false;
  assert.equal(await store.clearJourneys(), true);
  fail = true;
  assert.equal(await store.saveJourney(journey('replacement')), false);
  assert.deepEqual(events, ['read-failed', 'invalid', 'remove-failed', 'write-failed']);
  fail = false;
  assert.equal(await store.saveJourney(journey('replacement')), true);
  assert.equal(store.getSnapshot().journeys[0]?.plan.id, 'replacement');
  assert.equal(await store.clearJourneys(), true);
  assert.equal(await store.clearStops(), true);
  assert.equal(store.getSnapshot().journeys.length, 0);
  assert.deepEqual(store.getSnapshot().stops, []);
  assert.equal(events.length, 4);
});

test('a package with a blank feed version still records a dataset for saved stops', () => {
  assert.equal(datasetLabel({ feedVersion: '', packageHash: 'a'.repeat(64) }), 'a'.repeat(64));
  assert.equal(datasetLabel({ feedVersion: '20261011', packageHash: 'a'.repeat(64) }), '20261011');
});

test('restoring saved stops defers catalog work until the shortcut is read, keeping identity validation and immutable data', async () => {
  let lookups = 0;
  const store = createSavedTravel({ ...options, getStop: id => { lookups++; return installed.get(id); } });
  await store.initialize(memory({ [STOPS_STORAGE_KEY]: stopBytes() }));
  const entry = store.getSnapshot().stops[0]!;
  assert.equal(lookups, 0, 'reading storage at app launch does not need the transit catalog');
  assert.equal(entry.saved.code, stopA.code);
  assert.ok(Object.isFrozen(entry.saved.coordinate));
  assert.equal(entry.current?.id, stopA.id);
  assert.ok(Object.isFrozen(entry.current?.lines));
  assert.equal(entry.current, entry.current);
  assert.equal(lookups, 1, 'one lookup for this snapshot');
});

test('add a return, another mode and a second departure to a legacy trip without losing a selection', async () => {
  const outbound = journeyBytes();
  const disk = memory({ [JOURNEY_STORAGE_KEY]: outbound });
  const store = createSavedTravel(options); await store.initialize(disk);
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), outbound, 'reading an older trip never migrates storage');
  const returning = roadJourney();
  returning.query = { ...returning.query, from: to, to: from };
  await Promise.all([store.saveJourney(returning), store.saveJourney(roadJourney()), store.saveJourney(journey('later'))]);
  const stored = store.getSnapshot().journeys;
  assert.equal(stored.length, 4);
  const reopened = createSavedTravel(options); await reopened.initialize(disk);
  const saved = reopened.getSnapshot().journeys;
  assert.deepEqual(saved, stored);
  assert.deepEqual(saved.map(item => item.plan.id), ['later', 'walking-preview', 'walking-preview', 'selected-alternative']);
  assert.deepEqual(saved[2]!.query, returning.query);
  assert.equal(await reopened.removeJourney(saved[1]!), true);
  assert.deepEqual(reopened.getSnapshot().journeys, [saved[0]!, saved[2]!, saved[3]!]);
  const refreshed = { ...returning, plan: { ...returning.plan, id: 'alternate road', fetchedAt: savedAt } };
  assert.equal(await reopened.saveJourney(refreshed), true);
  assert.equal(await reopened.removeJourney(saved[2]!), true, 'obsolete confirmation is harmless');
  const final = createSavedTravel(options); await final.initialize(disk);
  assert.deepEqual(final.getSnapshot().journeys.map(item => item.plan.id), ['alternate road', 'later', 'selected-alternative']);
  for (const item of final.getSnapshot().journeys.slice(0, 2)) await final.removeJourney(item);
  assert.equal(final.getSnapshot().journeys.length, 1);
  assert.deepEqual(readJourney(disk.values.get(JOURNEY_STORAGE_KEY)!), saved[3]!);
  await final.removeJourney(final.getSnapshot().journeys[0]!);
  assert.equal(disk.values.has(JOURNEY_STORAGE_KEY), false);
});

test('both collection limits refuse another trip without evicting any saved data', async () => {
  const disk = memory(); const store = createSavedTravel(options); await store.initialize(disk);
  for (let i = 0; i < MAX_SAVED_JOURNEYS; i++) assert.equal(await store.saveJourney(journey(String(i))), true);
  const full = disk.values.get(JOURNEY_STORAGE_KEY);
  assert.equal(await store.saveJourney(journey('one-too-many')), false);
  assert.equal(store.getSnapshot().journeyFailure, 'journeys-full');
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), full);
  assert.equal(await store.saveJourney(journey('0')), true, 'refreshing one saved departure needs no extra slot');
  assert.equal(store.getSnapshot().journeys.length, MAX_SAVED_JOURNEYS);
  await store.clearJourneys();
  const large = (i: number) => journey(String(i) + '🎒'.repeat(60_000));
  for (let i = 0; i < 4; i++) assert.equal(await store.saveJourney(large(i)), true);
  const bytes = disk.values.get(JOURNEY_STORAGE_KEY)!;
  assert.ok(Buffer.byteLength(bytes) <= MAX_JOURNEYS_BYTES);
  assert.equal(await store.saveJourney(large(4)), false);
  assert.equal(store.getSnapshot().journeyFailure, 'journeys-full');
  assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), bytes);
  const reopened = createSavedTravel(options); await reopened.initialize(disk);
  assert.deepEqual(reopened.getSnapshot().journeys, store.getSnapshot().journeys);
});

test('a damaged or duplicate member cannot turn a collection into a partial rewrite', async () => {
  for (const item of ['{', 'null', 2, journeyBytes()]) {
    const bytes = JSON.stringify({ version: 3, journeys: [journeyBytes(), item] });
    const disk = memory({ [JOURNEY_STORAGE_KEY]: bytes });
    const store = createSavedTravel(options); await store.initialize(disk);
    assert.equal(store.getSnapshot().journeyStatus, 'unavailable');
    assert.equal(await store.saveJourney(roadJourney()), false);
    assert.equal(disk.values.get(JOURNEY_STORAGE_KEY), bytes);
  }
});
