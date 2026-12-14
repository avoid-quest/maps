import test from 'node:test';
import assert from 'node:assert/strict';
import { featureFilter, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import type { Place, Stop } from '../../domain/types';
import { mapColorsFor, mapStyleFor } from '../../theme/map-style';
import { journeyData, journeyLayers, markerData, markerLayers, markerLabelLayer, placeMarker, resultMarkers, stopMarker, taskMarkers, visibleMarkerHit } from './map-layers';
import { overlayPaint } from './map-overlay-style';

const place: Place = { id: 'p', name: 'Caffè', coordinate: { latitude: 45.07, longitude: 7.68 }, source: 'Test', attributions: [] };
const other: Place = { ...place, id: 'q', name: 'Museo' };
const stop: Stop = { id: 's', code: 's', name: 'Porta Nuova', coordinate: { latitude: 45.06, longitude: 7.67 }, lines: [] };

test('list pins show only while nothing is selected', () => {
  const listed = [placeMarker(place), placeMarker(other)];
  assert.deepEqual(taskMarkers(listed, null, null).map(item => item.id), ['p', 'q']);
  assert.deepEqual(taskMarkers(listed, other, null), [placeMarker(other)]);
  assert.deepEqual(taskMarkers([], null, stop), [stopMarker(stop)]);
  assert.deepEqual(taskMarkers([], place, stop).map(item => item.kind), ['place', 'stop'], 'A journey stop keeps its destination pin');
  assert.deepEqual(stopMarker(stop).coordinate, [7.67, 45.06], 'Map coordinates are longitude first');
});

test('a map selection keeps siblings available, draws the selected marker last and never duplicates it', () => {
  const listed = [placeMarker(place), placeMarker(other)];
  assert.deepEqual(taskMarkers(listed, place, null, true).map(marker => marker.id), ['q', 'p']);
  assert.deepEqual(taskMarkers(listed, null, stop, true).map(marker => marker.id), ['p', 'q', 's']);
});

test('a restaurant label opens that restaurant even over the closer dot of a neighbouring result', () => {
  const cafe = placeMarker(place);
  const pastry = { ...placeMarker(other), coordinate: [7.6801, 45.0698] as [number, number] };
  const features = markerData([cafe, pastry]).features;
  assert.equal(markerLabelLayer(features), 'place-label');
  assert.equal(visibleMarkerHit(features, pastry.coordinate), 'q', 'a dot tap still chooses the nearest');
  assert.equal(visibleMarkerHit(features, pastry.coordinate, [features[0]!]), 'p');
  assert.equal(visibleMarkerHit(features, pastry.coordinate, [markerData([stopMarker(stop)]).features[0]!]), 'q');
  assert.equal(markerLabelLayer([features[0]!, features[0]!]), undefined);
  assert.equal(markerLabelLayer(markerData([cafe, pastry], 'another').features), undefined);
});

test('boarding labels can yield to endpoint names without losing their actual tap location', () => {
  const start = { ...placeMarker(place), kind: 'origin' as const, label: 'Partenza' };
  const boarding = { ...start, kind: 'boarding' as const, id: 'boarding:18', label: '18' };
  const train = { ...boarding, coordinate: stopMarker(stop).coordinate, id: 'station', label: 'SFM' };
  const destination = { ...placeMarker(other), coordinate: [7.6, 45.18] as [number, number] };
  const pins = markerData([{ ...start, labelAbove: true }, destination, boarding, train], destination.id).features;
  assert.deepEqual(pins.map(pin => pin.properties?.showLabel), [true, true, false, false]);
  assert.deepEqual(pins.map(pin => pin.properties?.above), [true, false, false, false]);
  assert.deepEqual(pins.slice(2).map(pin => pin.properties?.west), [false, true]);
  assert.ok(!markerData([start, destination], destination.id).features[0]!.properties?.above, 'road route labels remain unchanged');
  assert.equal(visibleMarkerHit(pins, start.coordinate), 'boarding:18');
  assert.equal(visibleMarkerHit(pins, train.coordinate), 'station');
  assert.equal(markerLabelLayer(pins), 'boarding-line');
  assert.ok(!markerLabelLayer([pins[2]!, pins[2]!, pins[0]!]), 'one line and its own dot need no second lookup');
  assert.equal(visibleMarkerHit(pins, train.coordinate, [pins[2]!]), 'boarding:18', 'the tapped line wins over a closer station dot');
  assert.equal(visibleMarkerHit(pins, train.coordinate, [pins[1]!]), 'station', 'an unrelated label cannot enter the choice');
  const colors = mapColorsFor('dark');
  const layers = markerLayers(overlayPaint(colors), colors);
  const order = layers.map(layer => layer.id);
  assert.ok(order.indexOf('boarding-circle') < order.indexOf('place-circles'));
  assert.ok(order.indexOf('boarding-line') < order.indexOf('place-label'));
  const symbol = layers.find(layer => layer.id === 'boarding-line');
  assert.ok(symbol?.type === 'symbol');
  assert.notEqual(symbol.layout?.['text-allow-overlap'], true);
  assert.deepEqual(symbol.layout?.['text-anchor'], ['case', ['get', 'west'], 'right', 'left']);
});

test('MapLibre draws dashed transit walks and solid rides and road routes in both themes', () => {
  const walk = [[7.68, 45.07], [7.69, 45.06]];
  const ride = [[7.691, 45.058], [7.70, 45.05]];
  const journey = journeyData({ type: 'MultiLineString', coordinates: [walk, ride], walking: [true, false] });
  const road = journeyData({ type: 'LineString', coordinates: walk });
  assert.deepEqual(journey.features.map(feature => feature.geometry.coordinates), [walk, ride], 'no invented connection');
  assert.deepEqual(journeyData(null).features, []);
  for (const scheme of ['light', 'dark'] as const) {
    const base = mapStyleFor(scheme);
    const colors = mapColorsFor(scheme);
    const paint = overlayPaint(colors);
    const lines = journeyLayers(paint);
    const source = { type: 'geojson', data: journey };
    assert.deepEqual(validateStyleMin({
      ...base, sources: { ...base.sources, journey: source, places: source },
      layers: [...base.layers, ...lines, ...markerLayers(paint, colors)],
    } as never), []);
    const active = [...journey.features, ...road.features].map(feature => lines.filter(layer =>
      featureFilter(layer.filter, layer.id).filter({ zoom: 14 }, { type: 'LineString', properties: feature.properties! })
    ).map(layer => layer.id));
    assert.deepEqual(active, [
      ['journey-casing', 'journey-walk'], ['journey-casing', 'journey-line'], ['journey-casing', 'journey-line'],
    ]);
    assert.deepEqual(lines.filter(layer => layer.paint?.['line-dasharray']).map(layer => layer.id), ['journey-walk']);
  }
});

test('marker priority follows mixed search rows without duplicating a stop shared by a line and a code', () => {
  const markers = resultMarkers([
    { kind: 'section', key: 'places', title: 'Luoghi' },
    { kind: 'place', key: 'first', place },
    { kind: 'stop', key: 'code', stop },
    { kind: 'stop', key: 'line', stop, line: '4' },
    { kind: 'place', key: 'further', place: other },
  ]);
  assert.deepEqual(markers, [placeMarker(place), stopMarker(stop), placeMarker(other)]);
});

test('native zoom reveals neighbours without removing pins, moving them or exposing invisible labels', () => {
  const colors = mapColorsFor('light');
  const layers = markerLayers(overlayPaint(colors), colors);
  const filter = (id: string) => featureFilter(layers.find(layer => layer.id === id)!.filter, id);
  const circle = filter('place-circles'), label = filter('place-label');
  const markers = Array.from({ length: 60 }, (_, i) => placeMarker({
    ...place, id: String(i), coordinate: { longitude: 7.68 + (i % 10) * 0.0004, latitude: 45.07 + Math.floor(i / 10) * 0.0004 },
  }));
  for (const selected of [undefined, '38']) {
    const data = markerData(markers, selected).features;
    assert.deepEqual(data.map(f => f.geometry.coordinates), markers.map(m => m.coordinate));
    let previous: string[] = [];
    for (let zoom = 9; zoom <= 18; zoom++) {
      const shown = data.filter(f => {
        const feature = { type: 'Point' as const, properties: f.properties! };
        const dot = circle.filter({ zoom }, feature);
        if (label.filter({ zoom }, feature)) assert.ok(dot);
        return dot;
      }).map(f => f.properties!.id as string);
      assert.ok(shown.includes(selected ?? '0'));
      assert.ok(previous.every(id => shown.includes(id)));
      if (zoom === 14) assert.ok(shown.length > 3 && shown.length < data.length / 2);
      previous = shown;
    }
    assert.equal(previous.length, data.length);
  }
  const trip = markerData([...markers, { ...markers[0]!, id: 'walk', kind: 'boarding' }]);
  assert.ok(trip.features.every(f => f.properties!.minZoom === 0));
});
