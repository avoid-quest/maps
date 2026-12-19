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
  assert.equal(data.sites.length, data.counts.sites);
  assert.ok(data.sites.length > 100 && data.sites.some((row: unknown[]) => row[3] === 'detention'));
  const places = new Set<string>();
  for (const row of data.sites) {
    assert.equal(row.length, data.siteFields.length);
    const [id, x, y, kind, name, operator, edited] = row as [string, number, number, string, string | null, string | null, string | null];
    assert.ok(/^(node|way|relation)\/\d+$/.test(id) && !places.has(id)); places.add(id);
    assert.ok(inside(x, y) && ['police', 'military', 'prison', 'detention'].includes(kind));
    for (const value of [name, operator]) assert.ok(value === null || (value.trim() === value && value.length > 0 && value.length <= 80));
    assert.ok(edited === null || /^\d{4}-\d{2}-\d{2}$/.test(edited));
  }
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
      // Sites: an office mapped as a point and as its building, a military area with a building inside, a prison, a detention centre, one outside.
      node(60, 7.7, 45.05, { amenity: 'police', name: 'Commissariato di prova', operator: 'Polizia di Stato' }),
      { type: 'way', id: 61, timestamp: '2026-03-04T05:06:07Z', center: { lon: 7.7001, lat: 45.0501 }, tags: { amenity: 'police', name: 'Commissariato di prova', building: 'yes' } },
      { type: 'way', id: 62, timestamp: '2026-03-04T05:06:07Z', center: { lon: 7.71, lat: 45.05 }, tags: { landuse: 'military' } },
      { type: 'way', id: 63, center: { lon: 7.7105, lat: 45.0504 }, tags: { building: 'barracks', name: 'Caserma di prova' } },
      { type: 'relation', id: 64, center: { lon: 7.72, lat: 45.05 }, tags: { amenity: 'prison', name: 'Casa circondariale di prova' }, members: [] },
      { type: 'way', id: 65, center: { lon: 7.73, lat: 45.05 }, tags: { amenity: 'prison', 'prison:for': 'migrant' } },
      { type: 'way', id: 66, center: { lon: 9.9, lat: 45.05 }, tags: { amenity: 'police' } },
      { type: 'way', id: 67, center: { lon: 7.74, lat: 45.05 }, tags: { military: 'bunker' } },
      // Not merged: two barracks side by side with no area around them, and two unnamed police objects.
      { type: 'way', id: 68, center: { lon: 7.75, lat: 45.05 }, tags: { building: 'barracks', name: 'Caserma A' } },
      { type: 'way', id: 69, center: { lon: 7.7505, lat: 45.05 }, tags: { military: 'barracks', name: 'Caserma B' } },
      node(70, 7.76, 45.05, { amenity: 'police' }),
      node(71, 7.7601, 45.05, { amenity: 'police' }),
    ],
  } as OverpassExport, '2026-12-19', 'a'.repeat(64));
  assert.deepEqual(result.counts, { cameras: 1, plateReaders: 1, speed: 2, redLight: 2, zones: 1, sites: 8 });
  assert.deepEqual(result.sites, [
    ['node/60', 7700000, 45050000, 'police', 'Commissariato di prova', 'Polizia di Stato', '2026-01-02'],
    ['node/70', 7760000, 45050000, 'police', null, null, '2026-01-02'],
    ['node/71', 7760100, 45050000, 'police', null, null, '2026-01-02'],
    ['relation/64', 7720000, 45050000, 'prison', 'Casa circondariale di prova', null, null],
    ['way/62', 7710000, 45050000, 'military', null, null, '2026-03-04'],
    ['way/65', 7730000, 45050000, 'detention', null, null, null],
    ['way/68', 7750000, 45050000, 'military', 'Caserma A', null, null],
    ['way/69', 7750500, 45050000, 'military', 'Caserma B', null, null],
  ], 'one point per site: the area stands for the buildings inside it, the point for its own building, and nothing else is merged');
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
