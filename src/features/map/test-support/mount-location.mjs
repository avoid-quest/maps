import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { useTaskModel } from '../../app/useTaskModel';
import { distanceFrom, DISTANCE_FIX_MAX_AGE_MS } from '../distance-reference';
import { deferred } from '../../app/active-refresh.test-support';

const originalNow = Date.now;
let now = Date.now();
Date.now = () => now;
let accuracy = 2500;
let age = 59_000;
let active = true;
const sample = async () => ({ timestamp: now - age, coordinate: [7.6869, 45.0703], accuracy });
let authorized = sample;
mock.module('../../../platform/location', () => ({
  getAuthorizedLocation: () => authorized(), getCurrentLocation: sample, locationAuthorized: async () => true,
}));
const { useDeviceLocation } = await import('../useDeviceLocation');
const { useDistanceReference } = await import('../useDistanceReference');
const { useMapModel, MapProvider } = await import('../useMapModel');

const root = createEmptyRoot();
const origin = { latitude: 45.0703, longitude: 7.6869 };
const destination = { id: 'public', name: 'Piazza Castello', coordinate: { ...origin, latitude: 45.07036 }, source: 'Test', attributions: [] };
let tasks, location, map, reference, zoom;
const camera = {
  touch() {}, viewCenter: origin, searchCenter: origin,
  userMoved(coordinate, value) { camera.viewCenter = coordinate; zoom = value; },
  adoptInitialFix(_, value) { zoom = value; }, centerOnFix(_, value) { zoom = value; },
};
function Row() {
  reference = useDistanceReference('search');
  return null;
}
function Harness() {
  tasks = useTaskModel();
  location = useDeviceLocation({ tasks, camera, appActive: active, navigationVisible: false });
  map = useMapModel({ tasks, camera, location });
  return createElement(MapProvider, { value: map }, createElement(Row));
}
const foreground = value => act(async () => { active = value; root.render(createElement(Harness)); });

try {
  await act(async () => root.render(createElement(Harness)));
  assert.equal(location.fixedAt, now - 59_000);
  assert.equal(location.usableForDistances, false);
  assert.ok(zoom < 13, 'a kilometre-scale estimate should not frame a single street');
  assert.match(distanceFrom(reference, destination.coordinate).spoken, /centro della ricerca/);
  await act(async () => {
    tasks.dispatch({ type: 'openPlace', place: destination });
    tasks.dispatch({ type: 'beginRoute', locating: false, viewport: origin });
  });
  await act(async () => { await map.locate('origin'); });
  assert.equal(tasks.getState().details.at(-1).origin.ready, false);
  assert.match(location.message, /imprecisa/);

  accuracy = 20;
  await act(async () => { await map.locate('origin'); });
  assert.equal(location.usableForDistances, true);
  assert.equal(tasks.getState().details.at(-1).origin.ready, false, 'a precise older fallback cannot start a route');
  assert.match(location.message, /non aggiornata/);
  age = 150;
  await act(async () => { await map.locate('origin'); });
  assert.equal(tasks.getState().details.at(-1).origin.ready, true);
  assert.equal(location.message, '');
  assert.equal(zoom, 15);
  assert.equal(location.usableForDistances, true);
  assert.equal(reference.kind, 'device');
  assert.equal(distanceFrom(reference, destination.coordinate).value, 'Qui vicino');
  now += DISTANCE_FIX_MAX_AGE_MS - age;
  await act(async () => root.render(createElement(Harness)));
  assert.equal(location.coordinate, null);
  assert.equal(location.usableForDistances, false);
  assert.equal(reference.kind, 'search');
  assert.equal(tasks.getState().details.at(-1).origin.ready, true, 'the previously settled plan remains usable');

  await act(async () => { tasks.dispatch({ type: 'openTab', tab: 'browse' }); });
  await foreground(false);
  const pending = deferred();
  authorized = () => pending.promise;
  await foreground(true);
  assert.equal(location.locating, true);
  const otherArea = { longitude: 7.66863, latitude: 45.0358 };
  await act(async () => { map.userPanned(otherArea, 16); location.cancel(); });
  await act(async () => { pending.resolve(await sample()); });
  assert.equal(location.locating, false);
  assert.equal(zoom, 16, 'a passive reply cannot recenter after browsing');
  assert.deepEqual(camera.viewCenter, otherArea);
  assert.equal(reference.kind, 'device');
  assert.deepEqual(reference.coordinate, origin, 'nearby lookups and distances still have an authorized sample');

  await foreground(false);
  assert.equal(location.coordinate, null);
  const late = deferred();
  authorized = () => late.promise;
  await foreground(true);
  await foreground(false);
  authorized = async () => null;
  await foreground(true);
  await act(async () => { late.resolve(await sample()); });
  assert.equal(location.coordinate, null, 'a response invalidated by suspension cannot revive a revoked fix');
  assert.equal(location.locating, false);
  assert.equal(location.message, '', 'the passive permission check stays quiet');
  assert.equal(zoom, 16);
} finally {
  await act(async () => root.unmount());
  Date.now = originalNow;
}
