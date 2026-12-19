import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Coordinate } from '../domain/types';
import { routeNotices } from './route-notices';
import { watchData, type EnforcementDevice, type TrafficZone, type WatchCamera } from './surveillance';
import { zoneState } from './traffic-zones';

/** A point `east` and `north` metres from a public reference in Turin. */
const origin = { latitude: 45.07, longitude: 7.68 };
const at = (east: number, north: number): Coordinate => ({
  latitude: origin.latitude + north / 111_195, longitude: origin.longitude + east / (111_195 * Math.cos(origin.latitude * Math.PI / 180)),
});
const ring = (points: [number, number][]) => points.map(([east, north]) => { const point = at(east, north); return [point.longitude, point.latitude] as [number, number]; });
const square = (west: number, south: number, east: number, north: number) => ring([[west, south], [east, south], [east, north], [west, north], [west, south]]);
const zone = (id: string, outer: [number, number][][], inner: [number, number][][] = []): TrafficZone => ({
  id, name: id, city: null, access: 'permit', conditional: null, exempt: [], note: null, website: null, checked: null, edited: null, outer, inner,
});
const camera = (id: number, east: number, north: number): WatchCamera => ({
  id, coordinate: at(east, north), plateReader: false, type: null, directions: null, mount: null, zone: null, scope: null, operator: null, name: null, surveyed: null, edited: null,
});
const device = (id: number, east: number, north: number, kind: 'speed' | 'red' = 'speed'): EnforcementDevice => ({
  id, coordinate: at(east, north), kind, maxspeed: 50, directions: null, positionUnverified: false, surveyed: null, edited: null,
});
const none = { cameras: [], enforcement: [], zones: [] };

test('a route into a zone is reported once, with its first point well inside', () => {
  const data = { ...none, zones: [zone('big', [square(200, -300, 800, 300)])] };
  const notices = routeNotices([at(0, 0), at(1000, 0)], data);
  assert.equal(notices.zones.length, 1);
  const [entry] = notices.zones;
  assert.equal(entry!.startsInside, false);
  // 25 m inside the western edge at 200 m, found on the 10 m sampling grid.
  const east = (entry!.entry.longitude - origin.longitude) * 111_195 * Math.cos(origin.latitude * Math.PI / 180);
  assert.ok(east >= 225 && east <= 236, String(east));
  assert.deepEqual(routeNotices([at(0, 0), at(150, 0)], data).zones, []);
});

test('a route along the outline of a zone does not enter it', () => {
  const data = { ...none, zones: [zone('big', [square(200, -300, 800, 300)])] };
  // The boundary street: three metres inside the line for its whole length.
  assert.deepEqual(routeNotices([at(203, -400), at(203, 400)], data).zones, []);
  assert.equal(routeNotices([at(240, -400), at(240, 400)], data).zones.length, 1);
});

test('a narrow zone needs a shallower entry and a hole is not part of the zone', () => {
  const street = { ...none, zones: [zone('street', [square(0, -8, 300, 8)])] };
  assert.equal(routeNotices([at(-50, 0), at(350, 0)], street).zones.length, 1);
  const hollow = { ...none, zones: [zone('hollow', [square(0, -500, 1000, 500)], [square(100, -400, 900, 400)])] };
  // Starts in the hole and ends in it: only the 100 m thick rim is restricted.
  assert.deepEqual(routeNotices([at(300, 0), at(700, 0)], hollow).zones, []);
  const leaving = routeNotices([at(300, 0), at(1200, 0)], hollow).zones;
  assert.equal(leaving.length, 1);
  assert.equal(leaving[0]!.startsInside, false);
});

test('a route that starts inside says so, and zones come in route order', () => {
  const data = { ...none, zones: [zone('second', [square(900, -200, 1400, 200)]), zone('first', [square(-200, -200, 300, 200)])] };
  const notices = routeNotices([at(0, 0), at(1500, 0)], data);
  assert.deepEqual(notices.zones.map(item => [item.zone.id, item.startsInside]), [['first', true], ['second', false]]);
});

test('devices and cameras count by distance from the line, in route order, each once', () => {
  const data = {
    ...none,
    enforcement: [device(1, 900, 20), device(2, 100, -24, 'red'), device(3, 500, 26), device(4, -40, 0)],
    cameras: [camera(10, 600, 30), camera(11, 600, 31), camera(12, 50, 5)],
  };
  const notices = routeNotices([at(0, 0), at(500, 0), at(1000, 0)], data);
  assert.deepEqual(notices.enforcement.map(item => item.device.id), [2, 1]);
  assert.deepEqual(notices.cameras.map(item => item.camera.id), [12, 10]);
  assert.ok(Math.abs(notices.cameras[1]!.alongMeters - 600) < 1);
  // A route that doubles back passes the same camera twice but lists it once.
  assert.deepEqual(routeNotices([at(0, 0), at(200, 0), at(0, 0)], data).cameras.map(item => item.camera.id), [12]);
});

test('too short a line has nothing to report, and the bundled extract answers a real street', () => {
  assert.deepEqual(routeNotices([at(0, 0)], none), { ...none, gates: [] });
  const gates = [{ id: '1/9', name: 'Lontano', coordinate: at(500, 21), heading: null, zone: { id: '1', name: 'ZTL', weekday: null } },
    { id: '1/8', name: 'Sul percorso', coordinate: at(700, 19), heading: 90, zone: { id: '1', name: 'ZTL', weekday: null } }];
  assert.deepEqual(routeNotices([at(0, 0), at(1000, 0)], none, gates).gates.map(item => item.gate.name), ['Sul percorso']);
  const data = watchData();
  // Via Roma, inside the mapped ZTL Centrale of Turin, from Piazza Castello towards Porta Nuova.
  const viaRoma = [{ latitude: 45.0703, longitude: 7.6853 }, { latitude: 45.0640, longitude: 7.6805 }];
  const notices = routeNotices(viaRoma, data);
  assert.deepEqual(notices.zones.map(item => [item.zone.name, item.zone.city, item.startsInside]), [['ZTL Centrale', 'Torino', true]]);
  assert.equal(zoneState(notices.zones[0]!.zone, new Date('2026-12-14T08:00:00+01:00')), 'restricted');
  assert.equal(zoneState(notices.zones[0]!.zone, new Date('2026-12-14T12:00:00+01:00')), 'open');
});
