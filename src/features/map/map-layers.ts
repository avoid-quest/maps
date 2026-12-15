import type { CircleLayerSpecification, LineLayerSpecification, SymbolLayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { FeatureCollection, LineString } from 'geojson';
import type { Place, Stop } from '../../domain/types';
import type { MapColors } from '../../theme';
import type { SearchRow } from '../search/search-rows';
import { toMapCoordinate } from './coordinates';
import type { MapCoordinate, MapMarker, MapRoute } from './MapCanvas.types';
import { lineLayout, markerLabelLayout, type OverlayPaint } from './map-overlay-style';
import { markerZooms } from './marker-spacing';
import { markerHit } from './map-selection';

export const placeMarker = (place: Place): MapMarker => ({ id: place.id, coordinate: toMapCoordinate(place.coordinate), kind: 'place', label: place.name });
export const stopMarker = (stop: Stop): MapMarker => ({ id: stop.id, coordinate: toMapCoordinate(stop.coordinate), kind: 'stop', label: stop.name });

/** Search can put matching platforms after a square or a station. Give
 * the first row the first visible pin, also when a code doubles as a line. */
export function resultMarkers(rows: readonly SearchRow[]) {
  const seen = new Set<string>();
  const pins: MapMarker[] = [];
  for (const row of rows) {
    if (row.kind === 'section') continue;
    const pin = row.kind === 'place' ? placeMarker(row.place) : stopMarker(row.stop);
    if (!seen.has(pin.id)) pins.push(pin);
    seen.add(pin.id);
  }
  return pins;
}

/** Sibling pins stay actionable in detail views. Draw the selection last, above its neighbours. */
export function taskMarkers(listed: MapMarker[], selected: Place | null, board: Stop | null, keepSiblings = false): MapMarker[] {
  const markers = !keepSiblings && (selected || board) ? [] : listed.filter(item => item.id !== selected?.id && item.id !== board?.id);
  if (selected && !markers.some(item => item.id === selected.id)) markers.push(placeMarker(selected));
  if (board && !markers.some(item => item.id === board.id)) markers.push(stopMarker(board));
  return markers;
}

/** One shared feature schema across Android and web. Keep names on a few leading results. */
export function markerData(markers: readonly MapMarker[], selected?: string): GeoJSON.FeatureCollection<GeoJSON.Point> {
  // Give close transfers opposite sides, even if MapLibre could just fit
  // both labels between the stops. The actual dots never move.
  const boardings = markers.filter(marker => marker.kind === 'boarding').sort((a, b) => a.coordinate[0] - b.coordinate[0]);
  const origin = markers.find(marker => marker.kind === 'origin');
  function west(marker: MapMarker) {
    if (boardings.length === 1) return !!origin && marker.coordinate[0] < origin.coordinate[0];
    return boardings.indexOf(marker) < Math.floor(boardings.length / 2);
  }
  const levels = markerZooms(markers, selected);
  const ranked = markers.map((marker, index): GeoJSON.Feature<GeoJSON.Point> => ({
    type: 'Feature', id: marker.id, geometry: { type: 'Point', coordinates: marker.coordinate },
    properties: {
      id: marker.id, kind: marker.kind, selected: marker.id === selected,
      label: marker.label ?? '', prominent: index < 6, minZoom: levels?.[index] ?? 0,
      showLabel: marker.kind !== 'boarding' && (marker.id === selected || marker.kind === 'origin' || (!selected && index < 5)),
      ...(marker.kind === 'boarding' ? { west: west(marker) } : {}),
      above: !!marker.labelAbove,
    },
  }));
  return { type: 'FeatureCollection', features: ranked };
}

type MarkerHits = Parameters<typeof markerHit>[0];

/** The padded touch area often includes another dot closer than the one
 * belonging to the text under the finger. Only a genuine choice needs a
 * second query. A single dot and its own label share the same id. */
export function markerLabelLayer(features: MarkerHits) {
  const boarding = features.find(feature => feature.properties?.kind === 'boarding');
  if (boarding) return features.some(feature => feature.properties?.kind === 'boarding' &&
    feature.properties.id !== boarding.properties?.id) ? 'boarding-line' : undefined;
  const labelled = features.find(feature => feature.properties?.showLabel);
  return labelled && features.some(feature => feature.properties?.id !== labelled.properties?.id) ? 'place-label' : undefined;
}

/** An exact hit on the line text outranks a nearby dot, including after a
 * rotation. At the origin, the boarding is the only actionable point. */
export function visibleMarkerHit(features: MarkerHits, at: MapCoordinate, labels: MarkerHits = []) {
  const boarding = features.filter(feature => feature.properties?.kind === 'boarding');
  const candidates = boarding.length ? boarding : features;
  const touched = labels.filter(label => candidates.some(pin => pin.properties?.id === label.properties?.id));
  return markerHit(touched.length ? touched : candidates, at);
}

/** Keep the stop at its real position, behind the endpoints. Let the
 * endpoint names take priority in a crowded view. */
export function markerLayers(paint: OverlayPaint, colors: MapColors): (CircleLayerSpecification | SymbolLayerSpecification)[] {
  return [
    {
      id: 'boarding-circle', type: 'circle', source: 'places', filter: ['==', ['get', 'kind'], 'boarding'],
      paint: {
        'circle-radius': 4.5, 'circle-color': colors.routeCasing,
        'circle-stroke-width': 2.5, 'circle-stroke-color': colors.routeLine,
      },
    },
    { id: 'place-circles', type: 'circle', source: 'places', filter: ['all', ['!=', ['get', 'kind'], 'boarding'], ['>=', ['zoom'], ['get', 'minZoom']]], paint: paint.markers },
    {
      id: 'boarding-line', type: 'symbol', source: 'places', filter: ['==', ['get', 'kind'], 'boarding'],
      layout: {
        'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'],
        'text-size': ['step', ['length', ['get', 'label']], 15, 5, 13],
        'text-anchor': ['case', ['get', 'west'], 'right', 'left'], 'text-radial-offset': 1.05, 'text-padding': 2,
      },
      paint: { 'text-color': colors.routeLine, 'text-halo-color': colors.routeCasing, 'text-halo-width': 2.5 },
    },
    {
      id: 'place-label', type: 'symbol', source: 'places', filter: ['all', ['==', ['get', 'showLabel'], true], ['>=', ['zoom'], ['get', 'minZoom']]],
      layout: markerLabelLayout,
      paint: paint.markerLabel,
    },
  ];
}

/** Keep the camera's full geometry, but draw each supplied trace independently. */
export function journeyData(route?: MapRoute | null): FeatureCollection<LineString> {
  const traces = !route ? [] : route.type === 'LineString' ? [route.coordinates] : route.coordinates;
  return {
    type: 'FeatureCollection',
    features: traces.map((coordinates, index) => ({
      type: 'Feature', geometry: { type: 'LineString', coordinates },
      properties: { walking: route?.type === 'MultiLineString' && route.walking[index] === true },
    })),
  };
}

export function journeyLayers(paint: OverlayPaint): LineLayerSpecification[] {
  return [
    { id: 'journey-casing', type: 'line', source: 'journey', paint: paint.routeCasing, layout: lineLayout },
    { id: 'journey-line', type: 'line', source: 'journey', filter: ['==', ['get', 'walking'], false], paint: paint.routeLine, layout: lineLayout },
    {
      id: 'journey-walk', type: 'line', source: 'journey', filter: ['==', ['get', 'walking'], true], layout: lineLayout,
      paint: { ...paint.routeLine, 'line-width': 4, 'line-dasharray': [0.6, 2.4] },
    },
  ];
}
