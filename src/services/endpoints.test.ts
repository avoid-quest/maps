import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfig, qaEndpoint } from '../../app.config';
import { matoGraphqlUrl, overrideEndpoints, PROVIDER_ORIGINS, providerUrl, resolveEndpoints } from './endpoints';
import { createRoadRoutePlanner, roadRouteURL } from './routing';
import { createTransitousClient } from './transitous';

const FROM = { latitude: 45.0621, longitude: 7.6782 };
const TO = { latitude: 45.0712, longitude: 7.6857 };

/** URLs requested by a real client, answered with a minimal error body. */
async function requestedUrls(run: () => Promise<unknown>): Promise<string[]> {
  const original = global.fetch; const urls: string[] = [];
  global.fetch = (async (input: RequestInfo | URL) => { urls.push(String(input)); return new Response('{}', { status: 503 }); }) as typeof fetch;
  try { await run().catch(() => undefined); } finally { global.fetch = original; }
  return urls;
}

test('release builds keep the providers they used before the endpoint seam', async () => {
  assert.deepEqual(resolveEndpoints(), {
    photon: 'https://photon.komoot.io',
    fossgis: 'https://routing.openstreetmap.de',
    mato: 'https://mapi.5t.torino.it',
    transitous: 'https://api.transitous.org',
    overpass: 'https://ovp.dresel.systems',
    torino5t: 'https://opendata.5t.torino.it',
  });
  assert.equal(matoGraphqlUrl(), 'https://mapi.5t.torino.it/routing/v1/routers/mat/index/graphql');
  assert.equal(roadRouteURL(FROM, TO, 'bicycle'),
    'https://routing.openstreetmap.de/routed-bike/route/v1/driving/7.6782,45.0621;7.6857,45.0712?steps=true&overview=full&geometries=geojson&alternatives=false');

  assert.equal(providerUrl('photon', '/api/?q=x'), 'https://photon.komoot.io/api/?q=x');
  // Clients with module-level request queues are checked through the mock's request log
  // (tests/android-qa/mock/contract.test.ts): same path and query under the provider prefix.
  const transitous = createTransitousClient({ userAgent: 'test', queue: request => request() });
  assert.deepEqual(await requestedUrls(() => transitous.searchStops('Lingotto')),
    ['https://api.transitous.org/api/v1/geocode?text=Lingotto&type=STOP&numResults=8&min=44.9%2C7.4&max=45.3%2C7.95']);
  assert.deepEqual(await requestedUrls(() => createRoadRoutePlanner(null)({ from: FROM, to: TO, mode: 'car' })),
    ['https://routing.openstreetmap.de/routed-car/route/v1/driving/7.6782,45.0621;7.6857,45.0712?steps=true&overview=full&geometries=geojson&alternatives=false']);
});

test('a QA origin moves every provider under its own path prefix and can be restored', () => {
  const restore = overrideEndpoints('http://127.0.0.1:8787/');
  try {
    assert.deepEqual(Object.keys(resolveEndpoints('http://10.0.2.2:8787')), Object.keys(PROVIDER_ORIGINS));
    assert.equal(providerUrl('photon', '/api/?q=x'), 'http://127.0.0.1:8787/photon/api/?q=x');
    assert.equal(matoGraphqlUrl(), 'http://127.0.0.1:8787/mato/routing/v1/routers/mat/index/graphql');
    assert.equal(roadRouteURL(FROM, TO, 'walk').split('?')[0], 'http://127.0.0.1:8787/fossgis/routed-foot/route/v1/driving/7.6782,45.0621;7.6857,45.0712');
  } finally { restore(); }
  assert.equal(providerUrl('transitous', '/api/v6/trip'), 'https://api.transitous.org/api/v6/trip');
  for (const invalid of ['10.0.2.2:8787', 'http://10.0.2.2:8787/mock', 'http://user@10.0.2.2']) assert.throws(() => resolveEndpoints(invalid));
});

test('only a QA build environment changes the label, package, extra and plugins', () => {
  const release = createConfig({ AVOID_MAPS_VARIANT: 'production' });
  assert.equal(release.name, 'avoid maps');
  assert.equal(release.android?.package, 'quest.avoid.maps');
  assert.deepEqual(release.extra, { diagnosticsRevision: 'development' });
  assert.ok(!JSON.stringify(release.plugins).includes('withQaEndpoint'));
  assert.deepEqual(createConfig({ AVOID_MAPS_VARIANT: 'production', AVOID_MAPS_QA_ENDPOINT: '' }), release);

  const qa = createConfig({ AVOID_MAPS_VARIANT: 'production', AVOID_MAPS_QA_ENDPOINT: 'http://10.0.2.2:8787/' });
  assert.equal(qa.name, 'avoid maps qa');
  assert.equal(qa.android?.package, 'quest.avoid.maps.qa');
  assert.equal(qa.extra?.qaEndpoint, 'http://10.0.2.2:8787');
  assert.deepEqual(qa.plugins?.at(-1), ['./plugins/withQaEndpoint', { endpoint: 'http://10.0.2.2:8787' }]);
  const { name: _n, android: _a, extra: _e, plugins: _p, ...sharedQa } = qa;
  const { name: _rn, android: _ra, extra: _re, plugins: _rp, ...sharedRelease } = release;
  assert.deepEqual(sharedQa, sharedRelease);
  assert.deepEqual({ ...qa.android, package: release.android?.package }, release.android);

  // Guidance trace rows (coordinates in logcat) exist only in a QA build that asks for them.
  assert.equal(qa.extra?.guidanceTrace, undefined);
  assert.deepEqual(createConfig({ AVOID_MAPS_VARIANT: 'production', AVOID_MAPS_GUIDANCE_TRACE: '1' }), release);
  assert.equal(createConfig({ AVOID_MAPS_VARIANT: 'production', AVOID_MAPS_QA_ENDPOINT: 'http://10.0.2.2:8787', AVOID_MAPS_GUIDANCE_TRACE: '1' }).extra?.guidanceTrace, true);

  assert.throws(() => createConfig({ AVOID_MAPS_VARIANT: 'development', AVOID_MAPS_QA_ENDPOINT: 'http://10.0.2.2:8787' }), /development variant/);
  assert.equal(qaEndpoint('https://qa.example.org'), 'https://qa.example.org');
  for (const invalid of ['http://192.168.1.10:8787', 'http://10.0.2.2:8787/path', '10.0.2.2']) assert.throws(() => qaEndpoint(invalid));
});
