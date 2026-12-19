import { memo, useCallback, useMemo, useRef } from 'react';
import { GeoJSONSource, Layer } from '@maplibre/maplibre-react-native';
import type { MapColors } from '../../theme';
import type { ColorScheme } from '../../theme/palette';
import type { MapCoordinate, MapScreenPoint } from './MapCanvas.types';
import { CYCLEWAY_LAYER, OVERLAY_BEFORE, OVERLAY_ORDER, overlayData, overlayLayers, PRESSABLE_OVERLAYS, type MapOverlays, type OverlaySource } from './map-overlays';
import { markerHit } from './map-selection';

const EMPTY = JSON.stringify({ type: 'FeatureCollection', features: [] });
const HITBOX = { left: 12, top: 12, right: 12, bottom: 12 };
const VISIBLE_LAYOUT = { visibility: 'visible' as const };
const HIDDEN_LAYOUT = { visibility: 'none' as const };
// The source component turns an object into text on every render, and a press handler makes it
// render with the map. Thousands of stops are written out once per copy of the data instead.
const written = new WeakMap<object, string>();
function text(shapes: object): string {
  let value = written.get(shapes);
  if (value === undefined) written.set(shapes, value = JSON.stringify(shapes));
  return value;
}

type OverlayPress = (source: OverlaySource, id: string, at: MapCoordinate, point: MapScreenPoint) => void;
type LayerSpec = ReturnType<typeof overlayLayers>[typeof OVERLAY_ORDER[number]][number];

const OverlayLayerSource = memo(function OverlayLayerSource({ source, shapes, layers, pressable, onPressRef }: {
  source: typeof OVERLAY_ORDER[number]; shapes: object; layers: readonly LayerSpec[];
  pressable: boolean; onPressRef: { current: OverlayPress | undefined };
}) {
  const handlePress = useCallback((event: { stopPropagation(): void; nativeEvent: { features: GeoJSON.Feature[]; lngLat: MapCoordinate; point: MapScreenPoint } }) => {
    event.stopPropagation();
    const { features, lngLat, point } = event.nativeEvent;
    const line = features.find(feature => feature.geometry.type !== 'Point')?.properties?.id;
    const id = typeof line === 'string' ? line : markerHit(features, lngLat);
    if (id) onPressRef.current?.(source as OverlaySource, id, lngLat, point);
  }, [source, onPressRef]);
  return <GeoJSONSource id={source} data={text(shapes)} {...(pressable ? { hitbox: HITBOX, onPress: handlePress } : {})}>
    {layers.map(layer => <Layer key={layer.id} {...layer as object} id={layer.id} type={layer.type as never} beforeId={OVERLAY_BEFORE} />)}
  </GeoJSONSource>;
});

/**
 * The optional layers (see map-overlays.ts). A source is mounted only while its layer is on, with
 * data built once outside React, so toggling or updating one layer never re-renders sibling
 * sources. Every layer sits below the planned route and the task pins.
 */
export function MapOverlayLayers({ overlays, colors, scheme, onPress }: {
  overlays: MapOverlays; colors: MapColors; scheme: ColorScheme;
  /** Absent while another task owns map taps: the overlays then let touches through. */
  onPress?: OverlayPress;
}) {
  const onPressRef = useRef(onPress);
  onPressRef.current = onPress;
  const interactive = !!onPress;
  const layers = useMemo(() => overlayLayers(colors, scheme), [colors, scheme]);
  const { saved, parking, stops, water, toilets, zones, enforcement, cameras, sites, zoneStates, revision } = overlays;
  const data = useMemo(() => overlayData({ saved, parking, stops, water, toilets, zones, enforcement, cameras, sites, zoneStates, revision, cycleways: false }),
    [saved, parking, stops, water, toilets, zones, enforcement, cameras, sites, zoneStates, revision]);
  return <>
    {OVERLAY_ORDER.map(source => {
      const shapes = data[source];
      if (!shapes) return null;
      const pressable = interactive && PRESSABLE_OVERLAYS.includes(source as OverlaySource);
      return <OverlayLayerSource key={source} source={source} shapes={shapes} layers={layers[source]} pressable={pressable} onPressRef={onPressRef} />;
    })}
  </>;
}

/**
 * Dedicated cycle paths are already in the basemap tiles: the brand style carries a hidden line
 * layer for them, adopted here so a live theme switch keeps the choice (see GuidanceMapLayers).
 */
export const CyclewayLayer = memo(function CyclewayLayer({ visible }: { visible: boolean }) {
  return <GeoJSONSource id="avoid-cycleway-toggle" data={EMPTY}>
    <Layer id={CYCLEWAY_LAYER} type="line" layout={visible ? VISIBLE_LAYOUT : HIDDEN_LAYOUT} />
  </GeoJSONSource>;
});
