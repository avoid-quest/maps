import assert from 'node:assert/strict';
import { test } from 'node:test';
import { savedPlace } from './saved-place';
import { cameraFacts, cameraTitle, enforcementTitle, isWatchPlace, watchData, watchFeature, watchFreshness, watchPlace, type WatchCamera } from './surveillance';

const camera: WatchCamera = {
  id: 1, coordinate: { latitude: 45.07, longitude: 7.68 }, plateReader: false, type: 'fixed', directions: [90, 270], mount: 'pole',
  zone: 'street', scope: 'public', operator: 'Comune di Torino', name: null, surveyed: '2025-08-02', edited: '2025-08-03',
};

test('a camera is described only by what was mapped', () => {
  assert.deepEqual(cameraFacts(camera), [
    'Fissa, su palo', 'Rivolta verso est e ovest · portata e ampiezza non note', 'Riprende: spazio pubblico · strada', 'Gestore indicato: Comune di Torino',
  ]);
  assert.deepEqual(cameraFacts({ ...camera, type: null, directions: null, mount: null, zone: null, scope: null, operator: null }), ['Direzione non mappata']);
  assert.deepEqual(cameraFacts({ ...camera, type: 'dome', directions: null, mount: null, zone: null, scope: null, operator: null }), ['Dome, orientabile'], 'a dome is not given a direction or a circle');
  assert.equal(cameraTitle({ ...camera, plateReader: true }), 'Lettore di targhe');
  assert.deepEqual(watchFreshness(camera).slice(0, 2), ['Verificata sul posto il 02/08/2025', 'Ultima modifica su OpenStreetMap: 03/08/2025']);
  assert.equal(watchFreshness({ surveyed: null, edited: null })[0], 'Nessuna verifica sul posto registrata');
});

test('a layer object opens as a place the sheet understands and is found again by its id', () => {
  const data = watchData();
  assert.deepEqual([data.cameras.length, data.enforcement.length, data.zones.length],
    [data.counts.cameras + data.counts.plateReaders, data.counts.speed + data.counts.redLight, data.counts.zones]);
  const first = data.cameras[0]!, device = data.enforcement.find(item => item.kind === 'speed' && item.maxspeed)!, zone = data.zones[0]!;
  const tapped = { latitude: 45.0701, longitude: 7.6801 };
  for (const [feature, category] of [
    [{ kind: 'camera', camera: first }, first.plateReader ? 'plate_reader' : 'surveillance_camera'],
    [{ kind: 'enforcement', device }, 'speed_camera'], [{ kind: 'zone', zone }, 'limited_traffic_zone'],
  ] as const) {
    const place = watchPlace(feature, tapped);
    assert.ok(isWatchPlace(place));
    assert.equal(place.category, category);
    assert.deepEqual(watchFeature(place.id), feature);
    // Android restores an open sheet through the saved-place decoder.
    assert.deepEqual(savedPlace(JSON.parse(JSON.stringify(place)), 'write'), place);
  }
  assert.deepEqual(watchPlace({ kind: 'zone', zone }, tapped).coordinate, tapped, 'a zone is selected where it was touched');
  assert.equal(enforcementTitle(device), `Autovelox · ${device.maxspeed} km/h`);
  assert.equal(enforcementTitle({ ...device, kind: 'red', maxspeed: null }), 'Controllo al semaforo');
  assert.equal(watchFeature('watch:camera:0'), null);
  assert.equal(watchFeature('osm:N:1'), null);
  assert.ok(!isWatchPlace({ id: 'osm:N:1' }));
});
