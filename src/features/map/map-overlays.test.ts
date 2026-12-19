import assert from 'node:assert/strict';
import test from 'node:test';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { loadedPacks } from '../../services/data-packs';
import { distanceMeters } from '../../services/geo';
import { watchData } from '../../services/surveillance';
import { mapColorsFor, mapStyleFor } from '../../theme/map-style';
import { CYCLEWAY_LAYER, nextStopsWindow, OVERLAY_BEFORE, OVERLAY_ORDER, overlayData, overlayLayers, PRESSABLE_OVERLAYS, STOPS_LAYER_HIDE_ZOOM, STOPS_LAYER_RADIUS_METERS, STOPS_LAYER_SHOW_ZOOM, VIEW_METERS, zoneStates, type MapOverlays } from './map-overlays';

const off: MapOverlays = { saved: [], parking: [], stops: false, water: false, toilets: false, zones: false, enforcement: false, cameras: false, sites: false, cycleways: false, zoneStates: '', revision: 0 };

test('a hidden layer reads no data, and each layer reads only its own pack', () => {
  // Other test files share this process and may have read packs already: compare with the start.
  const before = loadedPacks().join();
  assert.deepEqual(Object.values(overlayData(off)).filter(Boolean), []);
  assert.equal(loadedPacks().join(), before, 'nothing optional is parsed for a map without layers');
  const saved = overlayData({ ...off, saved: [{ id: 'osm:N:1', coordinate: [7.68, 45.07], icon: 'home', label: 'Casa' }] })['overlay-saved'];
  assert.deepEqual(saved?.features.map(feature => feature.properties), [{ id: 'osm:N:1', icon: 'home', label: 'Casa' }]);
  assert.equal(loadedPacks().join(), before);
  const water = overlayData({ ...off, water: true })['overlay-water'];
  assert.ok(water && water.features.length > 1000);
  assert.ok(loadedPacks().includes('osm-pois'));
  assert.deepEqual(loadedPacks().filter(name => !before.split(',').includes(name) && name !== 'osm-pois'), [], 'fountains read only the place pack');
  assert.equal(overlayData({ ...off, water: true })['overlay-water'], water, 'the same object again: nothing is re-sent to the native map');
  assert.match(String(water.features[0]!.properties!.id), /^osm:[NWR]:\d+$/);
});

test('the stops layer windows around the viewport from zoom 13.5 and keeps one stable object while inside', () => {
  const castello = { latitude: 45.0709, longitude: 7.6858 };
  const nearby = { latitude: 45.08, longitude: 7.6858 }; // ~1 km north
  const far = { latitude: 45.105, longitude: 7.6858 }; // ~3.8 km north
  assert.equal(nextStopsWindow(null, false, castello, 16), null);
  assert.equal(nextStopsWindow(null, true, castello, 13), null, 'hidden below show zoom');
  const first = nextStopsWindow(null, true, castello, STOPS_LAYER_SHOW_ZOOM)!;
  assert.deepEqual(first, { center: castello, radiusMeters: STOPS_LAYER_RADIUS_METERS });
  assert.equal(nextStopsWindow(first, true, nearby, 13), first, 'keeps window across hysteresis zoom band and short pans');
  assert.equal(nextStopsWindow(first, true, castello, STOPS_LAYER_HIDE_ZOOM - 0.1), null, 'clears once zoomed well out');
  const moved = nextStopsWindow(first, true, far, 15)!;
  assert.notEqual(moved, first);
  assert.deepEqual(moved.center, far);

  const local = overlayData({ ...off, stops: first })['overlay-stops']!;
  assert.ok(local.features.length > 500 && local.features.length < 4000, String(local.features.length));
  assert.equal(new Set(local.features.map(feature => feature.properties!.id)).size, local.features.length);
  assert.deepEqual(local.features.find(feature => feature.properties!.id === 'stop:gtt:472')?.properties, { id: 'stop:gtt:472', label: '472' });
  assert.equal(local.features.find(feature => feature.properties!.id === 'stop:gtt:8224')?.properties!.label, 'M', 'a metro station has no public code');
  assert.equal(local.features[0]!.id, undefined, 'no duplicate top-level feature id');
  assert.ok(PRESSABLE_OVERLAYS.includes('overlay-stops'));
  assert.equal(overlayData({ ...off, stops: first })['overlay-stops'], local, 'same window reuses the built collection');

  const all = overlayData({ ...off, stops: true })['overlay-stops']!;
  assert.ok(all.features.length > 15_000);
});

test('car parks are drawn only from an answer in hand, labelled with their free spaces', () => {
  assert.equal(overlayData(off)['overlay-parking'], undefined);
  const parking = overlayData({ ...off, parking: [{ id: 'parking:5t:2', coordinate: [7.6836, 45.0636], label: '12' }, { id: 'parking:5t:17', coordinate: [7.6467, 45.0698], label: '?' }] })['overlay-parking']!;
  assert.deepEqual(parking.features.map(feature => feature.properties), [{ id: 'parking:5t:2', label: '12' }, { id: 'parking:5t:17', label: '?' }]);
  assert.ok(PRESSABLE_OVERLAYS.includes('overlay-parking'));
});

test('police, military and prison sites are one badge each, named when the map names them', () => {
  const sites = overlayData({ ...off, sites: true })['overlay-sites']!;
  assert.equal(sites.features.length, watchData().sites.length);
  assert.deepEqual([...new Set(sites.features.map(feature => feature.properties!.icon))].sort(), ['military', 'police', 'prison']);
  assert.ok(sites.features.every(feature => /^watch:site:(node|way|relation)\/\d+$/.test(String(feature.properties!.id)) && typeof feature.properties!.label === 'string'));
  assert.ok(PRESSABLE_OVERLAYS.includes('overlay-sites'));
});

test('cameras are points; a wedge exists only for a mapped direction and has a fixed drawing size', () => {
  const data = overlayData({ ...off, cameras: true });
  const points = data['overlay-cameras']!, views = data['overlay-camera-views']!;
  const { cameras } = watchData();
  assert.equal(points.features.length, cameras.length);
  assert.equal(views.features.length, cameras.reduce((sum, camera) => sum + (camera.directions?.length ?? 0), 0));
  assert.ok(views.features.length < cameras.length / 2, 'most cameras have no mapped direction and get no shape');
  assert.deepEqual([...new Set(points.features.map(feature => feature.properties!.icon))].sort(), ['camera', 'plate']);
  assert.ok(points.features.every(feature => /^watch:camera:\d+$/.test(String(feature.properties!.id))));
  const [centre, ...arc] = views.features[0]!.geometry.coordinates[0]!;
  for (const [longitude, latitude] of arc.slice(0, -1)) {
    const reach = distanceMeters({ longitude: centre![0]!, latitude: centre![1]! }, { longitude: longitude!, latitude: latitude! });
    assert.ok(Math.abs(reach - VIEW_METERS) < 0.5, String(reach));
  }
  assert.deepEqual(arc.at(-1), centre);
});

test('enforcement shows a limit only where one is mapped, and zone outlines say their state in words', () => {
  const devices = overlayData({ ...off, enforcement: true })['overlay-enforcement']!;
  assert.ok(devices.features.some(feature => feature.properties!.icon === 'speed' && feature.properties!.limit === '50'));
  assert.ok(devices.features.some(feature => feature.properties!.icon === 'speed' && feature.properties!.limit === ''));
  assert.ok(devices.features.filter(feature => feature.properties!.icon === 'redlight').every(feature => feature.properties!.limit === ''));

  const { zones } = watchData();
  const morning = zoneStates(zones, new Date('2026-12-14T08:00:00+01:00'));
  const noon = zoneStates(zones, new Date('2026-12-14T12:00:00+01:00'));
  assert.notEqual(morning, noon);
  const label = (states: string) => overlayData({ ...off, zones: true, zoneStates: states })['overlay-zone-lines']!.features
    .find(feature => String(feature.properties!.label).startsWith('ZTL Centrale · Torino'))!.properties!;
  assert.deepEqual([label(morning).label, label(morning).state], ['ZTL Centrale · Torino · permesso richiesto', 'restricted']);
  assert.deepEqual([label(noon).label, label(noon).state], ['ZTL Centrale · Torino · libera ora', 'open']);
  assert.equal(label('').label, 'ZTL Centrale · Torino', 'an unknown state adds no claim');
  const shapes = overlayData({ ...off, zones: true, zoneStates: noon });
  assert.ok(shapes['overlay-zone-areas']!.features.every(feature => feature.geometry.type === 'Polygon'));
  // The municipality's camera gates are drawn with the zones they guard.
  const gates = shapes['overlay-zone-gates']!;
  assert.equal(gates.features.length, 30);
  assert.deepEqual(gates.features.find(feature => feature.properties!.label === 'Carlo Alberto')!.properties, { id: 'watch:gate:1/37', icon: 'plate', label: 'Carlo Alberto' });
  assert.equal(overlayData(off)['overlay-zone-gates'], undefined);
});

test('overlay layers are valid style layers in both themes and sit below the route and task pins', () => {
  for (const scheme of ['light', 'dark'] as const) {
    const base = mapStyleFor(scheme);
    const layers = overlayLayers(mapColorsFor(scheme), scheme);
    const sources = Object.fromEntries(OVERLAY_ORDER.map(id => [id, { type: 'geojson' as const, data: { type: 'FeatureCollection' as const, features: [] } }]));
    const style = { ...base, sources: { ...base.sources, ...sources }, layers: [...base.layers, ...OVERLAY_ORDER.flatMap(id => layers[id])] };
    assert.deepEqual(validateStyleMin(style as never), []);
    for (const id of OVERLAY_ORDER) for (const layer of layers[id]) assert.equal((layer as { source: string }).source, id);
    const images = JSON.stringify(layers).match(/-(light|dark)"/g) ?? [];
    assert.ok(images.length > 0 && images.every(name => name === `-${scheme}"`), 'symbols use the badges of the current theme');
    const cycleway = base.layers.find(layer => layer.id === CYCLEWAY_LAYER);
    assert.equal(cycleway?.type, 'line');
    assert.equal((cycleway as { layout?: { visibility?: string } }).layout?.visibility, 'none', 'cycleways stay hidden until the layer is switched on');
  }
  assert.equal(OVERLAY_BEFORE, 'journey-casing');
  assert.ok(PRESSABLE_OVERLAYS.every(id => OVERLAY_ORDER.includes(id)));
  assert.ok(!(PRESSABLE_OVERLAYS as readonly string[]).includes('overlay-zone-areas'), 'a tap inside a zone still reaches the map and its labels');
});
