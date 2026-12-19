import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';
import licenses from '../data/licenses.json';
import { acceptableUpdate, BOUNDS, build, directions, QUERY, rings, type OverpassExport, type ZoneRow } from '../services/surveillance-build';

const data = JSON.parse(readFileSync(new URL('../data/osm-surveillance.json', import.meta.url), 'utf8'));

test('the bundled surveillance extract names its source, licence and selection', () => {
  assert.equal(data.schemaVersion, 1);
  assert.equal(data.license, 'ODbL-1.0');
  assert.match(data.attribution, /OpenStreetMap contributors/);
  assert.equal(data.query, QUERY);
  assert.deepEqual(data.bounds, BOUNDS);
  assert.match(data.inputSha256, /^[a-f0-9]{64}$/);
  assert.match(data.osmBase, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(data.selection, /not evidence of absence/);
  const notice = licenses.find(item => item.id === 'Avoid Maps data changes')!.text;
  for (const value of ['osm-surveillance.json', 'docs/development/osm-surveillance.md', data.retrievedAt]) assert.ok(notice.includes(value), value);
  assert.ok(licenses.some(item => item.id === data.license));
});

test('every row is inside the rectangle, typed, and free of mapper identity', () => {
  const [west, south, east, north] = data.bounds;
  const inside = (x: number, y: number) => x >= west * 1e6 && x <= east * 1e6 && y >= south * 1e6 && y <= north * 1e6;
  assert.equal(data.cameras.length, data.counts.cameras + data.counts.plateReaders);
  assert.equal(data.enforcement.length, data.counts.speed + data.counts.redLight);
  assert.equal(data.zones.length, data.counts.zones);
  const ids = new Set<number>();
  for (const row of data.cameras) {
    assert.equal(row.length, data.cameraFields.length);
    const [id, x, y, plate, type, bearings, , , , , , surveyed, edited] = row;
    assert.ok(Number.isSafeInteger(id) && !ids.has(id)); ids.add(id);
    assert.ok(inside(x, y) && (plate === 0 || plate === 1) && [null, 'fixed', 'dome', 'panning'].includes(type));
    assert.ok(bearings === null || (bearings.length > 0 && bearings.every((value: number) => Number.isInteger(value) && value >= 0 && value < 360)));
    for (const day of [surveyed, edited]) assert.ok(day === null || /^\d{4}-\d{2}-\d{2}$/.test(day));
  }
  for (const row of data.enforcement) {
    assert.equal(row.length, data.enforcementFields.length);
    const [id, x, y, kind, limit] = row;
    assert.ok(!ids.has(id), 'a device is listed once, never also as a camera'); ids.add(id);
    assert.ok(inside(x, y) && (kind === 'speed' || kind === 'red') && (limit === null || (limit >= 5 && limit <= 150)));
    assert.ok(kind === 'speed' || limit === null);
  }
  for (const zone of data.zones) {
    assert.match(zone.id, /^(relation|way)\/\d+$/);
    assert.ok(zone.outer.length > 0);
    for (const ring of [...zone.outer, ...zone.inner]) {
      assert.ok(ring.length >= 4 && ring.every(([x, y]: [number, number]) => Number.isInteger(x) && Number.isInteger(y)));
      assert.deepEqual(ring[0], ring.at(-1));
    }
  }
  const text = JSON.stringify(data);
  for (const key of ['"user"', '"uid"', '"changeset"', 'mapillary', 'fixme']) assert.ok(!text.includes(key), key);
});

test('the generator keeps only what is mapped and never guesses', () => {
  assert.deepEqual(directions('90'), [90]);
  assert.deepEqual(directions('NE;360;12.6'), [45, 0, 13]);
  assert.deepEqual(directions('forward'), null);
  assert.deepEqual(directions('400;-5;'), null);
  assert.deepEqual(directions(undefined), null);
  // Two ways that meet at both ends close a ring in either order and direction.
  assert.deepEqual(rings([[[0, 0], [1, 0], [1, 1]], [[0, 0], [0, 1], [1, 1]]]), [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]);
  assert.deepEqual(rings([[[0, 0], [1, 0], [1, 1]]]), [], 'an open chain is dropped, never closed by a guess');

  const node = (id: number, lon: number, lat: number, tags: Record<string, string>) => ({ type: 'node' as const, id, lon, lat, tags, timestamp: '2026-01-02T03:04:05Z', user: 'mapper', uid: 7 });
  const result = build({
    osm3s: { timestamp_osm_base: '2026-12-19T00:00:00Z' },
    elements: [
      node(1, 7.68, 45.07, { man_made: 'surveillance', 'camera:type': 'fixed', 'camera:direction': '90', 'camera:mount': 'wall', operator: 'Comune di Torino', 'survey:date': '2025-08-02' }),
      node(2, 7.681, 45.07, { man_made: 'surveillance', surveillance: 'indoor' }),
      node(3, 7.682, 45.07, { man_made: 'surveillance', 'surveillance:type': 'ALPR', 'camera:type': 'guess', 'camera:mount': 'drone', name: 'ZTL di prova' }),
      node(4, 7.683, 45.07, { highway: 'speed_camera', maxspeed: '50', direction: 'forward' }),
      node(5, 7.684, 45.07, { man_made: 'surveillance', enforcement: 'red_light_camera', fixme: 'posizione' }),
      node(6, 7.685, 45.07, {}),
      node(7, 7.686, 45.07, { highway: 'traffic_signals' }),
      node(8, 9.9, 45.07, { man_made: 'surveillance' }),
      { type: 'relation', id: 20, tags: { type: 'enforcement', enforcement: 'maxspeed', maxspeed: '70' }, members: [{ type: 'node', ref: 6, role: 'device' }, { type: 'node', ref: 7, role: 'to' }] },
      { type: 'relation', id: 21, tags: { type: 'enforcement', enforcement: 'traffic_signals' }, members: [{ type: 'node', ref: 7, role: 'to' }] },
      {
        type: 'relation', id: 30, timestamp: '2026-05-30T10:46:49Z',
        tags: { boundary: 'limited_traffic_zone', name: 'ZTL Centrale', alt_name: 'ZTL Torino - Centrale', motor_vehicle: 'permit', 'motor_vehicle:conditional': 'yes @ (Mo-Fr 00:00-07:30,10:30-24:00)', motorcycle: 'yes', website: 'https://example.org/ztl' },
        members: [{ type: 'way', ref: 40, role: 'outer', geometry: [{ lon: 7.68, lat: 45.07 }, { lon: 7.69, lat: 45.07 }, { lon: 7.69, lat: 45.08 }, { lon: 7.68, lat: 45.07 }] }],
      },
      { type: 'way', id: 40, tags: { boundary: 'limited_traffic_zone' }, geometry: [{ lon: 7.68, lat: 45.07 }, { lon: 7.69, lat: 45.07 }, { lon: 7.69, lat: 45.08 }, { lon: 7.68, lat: 45.07 }] },
    ],
  } as OverpassExport, '2026-12-19', 'a'.repeat(64));
  assert.deepEqual(result.counts, { cameras: 1, plateReaders: 1, speed: 2, redLight: 2, zones: 1 });
  assert.deepEqual(result.cameras, [
    [1, 7680000, 45070000, 0, 'fixed', [90], 'wall', null, null, 'Comune di Torino', null, '2025-08-02', '2026-01-02'],
    [3, 7682000, 45070000, 1, null, null, null, null, null, null, 'ZTL di prova', null, '2026-01-02'],
  ]);
  assert.deepEqual(result.enforcement, [
    [4, 7683000, 45070000, 'speed', 50, null, 0, null, '2026-01-02'],
    [5, 7684000, 45070000, 'red', null, null, 1, null, '2026-01-02'],
    [6, 7685000, 45070000, 'speed', 70, null, 0, null, '2026-01-02'],
    [7, 7686000, 45070000, 'red', null, null, 0, null, '2026-01-02'],
  ]);
  assert.deepEqual(result.zones.map(({ outer, ...zone }) => ({ ...zone, rings: outer.length })), [{
    id: 'relation/30', name: 'ZTL Centrale', city: 'Torino', access: 'permit', conditional: ['yes', 'Mo-Fr 00:00-07:30,10:30-24:00'],
    exempt: ['motorcycle'], note: null, website: 'https://example.org/ztl', checked: null, edited: '2026-05-30', inner: [], rings: 1,
  }]);
  assert.ok(!JSON.stringify(result).includes('mapper'));
  // A condition the builder cannot read must not leave the plain value standing as the whole rule.
  const zone = (tags: Record<string, string>) => build({ elements: [{ type: 'way', id: 50, tags: { boundary: 'limited_traffic_zone', ...tags },
    geometry: [{ lon: 7.68, lat: 45.07 }, { lon: 7.69, lat: 45.07 }, { lon: 7.69, lat: 45.08 }, { lon: 7.68, lat: 45.07 }] }] }, '2026-12-19').zones[0]!;
  assert.deepEqual([zone({ motor_vehicle: 'yes' }).access, zone({ motor_vehicle: 'yes' }).conditional], ['yes', null]);
  const unreadable = zone({ motor_vehicle: 'yes', 'motor_vehicle:conditional': 'no @ Mo-Fr 07:30-10:30' });
  assert.deepEqual([unreadable.access, unreadable.conditional], [null, null]);
});

test('a refreshed extract replaces the copy in use only when it is whole', () => {
  const copy = { ...data, inputSha256: undefined };
  assert.ok(acceptableUpdate(copy, data));
  assert.ok(acceptableUpdate({ ...copy, cameras: data.cameras.slice(0, Math.ceil(data.cameras.length * 0.6)) }, data), 'ordinary churn passes');
  // A busy public server can answer with a fraction of the data and a 200.
  assert.ok(!acceptableUpdate({ ...copy, cameras: data.cameras.slice(0, 100) }, data));
  assert.ok(!acceptableUpdate({ ...copy, enforcement: [] }, data));
  assert.ok(!acceptableUpdate({ ...copy, zones: [] }, data));
  assert.ok(!acceptableUpdate({ ...copy, zones: data.zones.slice(1) }, data), 'no zone may vanish, however many remain');
  // An edit that leaves one outline of a zone open drops that ring: the zone would shrink without a word.
  const split = data.zones.findIndex((zone: ZoneRow) => zone.outer.length > 1);
  assert.ok(split >= 0, 'the bundled extract has a zone of more than one outline');
  assert.ok(!acceptableUpdate({ ...copy, zones: data.zones.map((zone: ZoneRow, index: number) => index === split ? { ...zone, outer: zone.outer.slice(1) } : zone) }, data));
  assert.ok(acceptableUpdate({ ...copy, zones: data.zones.map((zone: ZoneRow) => ({ ...zone, id: `${zone.id}0` })) }, data), 'a zone mapped again under a new id is still the zone');
  assert.ok(!acceptableUpdate({ ...copy, osmBase: null }, data), 'an answer without a database date is not an extract');
  assert.ok(!acceptableUpdate({ ...copy, osmBase: 'yesterday' }, data));
  assert.ok(!acceptableUpdate({ ...copy, osmBase: '2020-01-01T00:00:00Z' }, data), 'a mirror behind the copy in use is a step back');
  assert.ok(!acceptableUpdate({ ...copy, schemaVersion: 2 as never }, data));
  assert.ok(!acceptableUpdate({ ...copy, bounds: [0, 0, 1, 1] as never }, data));
});
