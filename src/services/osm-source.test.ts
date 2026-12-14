import assert from 'node:assert/strict';
import test from 'node:test';
import { osmId, osmProvenance, OSM_CREDIT, OSM_SOURCE } from './osm-source';
import { savedPlace } from './saved-place';

test('packed IDs are lossless for large nodes, ways and relations with the same numeric ID', () => {
  const base = 4_735_799_592 * 3;
  assert.deepEqual([0, 1, 2].map(type => osmId(base + type)), ['osm:N:4735799592', 'osm:W:4735799592', 'osm:R:4735799592']);
  assert.equal(osmProvenance(base + 1, 1493370912, 'shop:supermarket', null)[0]!.record_id, 'way/4735799592');
});

test('the object edit, administrative boundary and extract date remain distinct in saved records', () => {
  const provenance = osmProvenance(4735799592 * 3, 1493370912, 'point', 43992);
  assert.deepEqual(provenance.map(row => [row.record_id, row.resource, row.update_time]), [
    ['node/4735799592', 'point', '2017-04-28T09:15:12.000Z'],
    ['relation/43992', 'boundary:administrative', '2026-11-11T14:32:25.000Z'],
  ]);
  assert.equal(provenance[0]!.version, '2026-12-12T00:00:00Z');
  assert.equal(provenance[0]!.license, 'ODbL-1.0');
  assert.equal(OSM_CREDIT, '© OpenStreetMap contributors · ODbL');
  const saved = savedPlace({
    id: 'osm:N:4735799592', name: 'Via Nizza 224', source: OSM_SOURCE, attributions: [OSM_CREDIT],
    coordinate: { longitude: 7.668207, latitude: 45.035138 }, provenance,
  });
  assert.deepEqual(saved?.provenance, provenance);
  assert.equal(osmProvenance(4735799592 * 3, 1493370912, 'point', null).length, 1);
});
