import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { geoUri } from './external-link';
import { geoLink } from './geo-link';

const point = { latitude: 45.0703, longitude: 7.6869 };

test('geo links open an unlabelled point at the actual target, never the placeholder or an untrusted label', () => {
  for (const uri of [
    'geo:45.0703,7.6869', 'geo:45.0703,7.6869?z=16',
    'geo:0,0?q=45.0703%2C7.6869(Castello)', 'geo:0,0?q=45.0703,7.6869%20(Pin)&z=15',
    'geo:40,9?z=12&q=45.0703,7.6869', geoUri({ name: 'Caffè (Torino) & Co', coordinate: point }),
  ]) assert.deepEqual(geoLink(uri), { point }, uri);
  assert.deepEqual(geoLink('geo:-33.8688,151.2093'), { point: { latitude: -33.8688, longitude: 151.2093 } });
});

test('a received search keeps only the address and an optional explicit map area', () => {
  assert.deepEqual(geoLink('geo:0,0?q=Via+Nizza+224'), { query: 'Via Nizza 224' });
  assert.deepEqual(geoLink('geo:0,0?q=Via%20Po%2C%204%2C%2010124%20Torino'), { query: 'Via Po, 4, 10124 Torino' });
  assert.deepEqual(geoLink('geo:45.0703,7.6869?z=12&q=Caff%C3%A8'), { query: 'Caffè', center: point });
});

test('bad links, embedded URIs, hidden parameters and broken pins never become a name search', () => {
  for (const uri of [
    '', 'tel:112', 'intent:geo:45,7', 'https://example.org', 'geo:', 'geo://45,7',
    'geo:90,7', 'geo:0,-181', 'geo:NaN,7', 'geo:45,7?z=oops', 'geo:45,7?z=1&z=2',
    'geo:0,0?daddr=Via+Po', 'geo:0,0?q', 'geo:0,0?q=', 'geo:0,0?q=Via+Po&token=x',
    'geo:0,0?q=Via+Po#private', 'geo:0,0?q=Via+Po%3Ftoken%3Dabc', 'geo:0,0?q=Via+Po&q=Via+Roma',
    'geo:0,0?q=%zz', 'geo:0,0?q=Via%250APo', 'geo:0,0?q=Via%0APo', 'geo:0,0?q=Via%E2%80%AEpo',
    'geo:0,0?q=https%3A%2F%2Fexample.org', 'geo:0,0?q=maps.example.org', 'geo:0,0?q=geo%3A45%2C7',
    'geo:0,0?q=91,7(Milano)', 'geo:0,0?q=0,181', 'geo:0,0?q=45.0703,', 'geo:0,0?q=45.0703,7.6x',
    'geo:0,0?q=45,7(First)(Second)', 'geo:0,0?q=45,7(First', 'geo:0,0?q=45,7(First)+44,6(Second)',
    'geo:0,0?q=' + 'A'.repeat(161), 'geo:45,7?q=45,7(' + 'A'.repeat(1024) + ')',
  ]) assert.equal(geoLink(uri), undefined, uri);
});

test('Android intake waits for readiness, protects tasks and guidance, and keeps imported searches local', { timeout: 15_000 }, () => {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'test-support/mount-geo-links.mjs')], {
    encoding: 'utf8', timeout: 12_000,
  });
  assert.equal(result.status, 0, [result.error, result.stdout, result.stderr].filter(Boolean).join('\n'));
});
