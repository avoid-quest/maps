import { journeyData, journeyLayers, markerData, markerLayers, markerLabelLayer, visibleMarkerHit } from './map-layers';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, LayerSpecification, Map as WebMap, SourceSpecification, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useTheme, type MapColors } from '../../theme';
import { diagnostics } from '../../services/diagnostics';
import type { MapCanvasProps, MapCoordinate } from './MapCanvas.types';
import { endpointLabel, MAP_LABEL_LAYERS, renderedLabel } from './map-selection';
import { createInitialView, createOnceFraming, createRouteFraming, RESULT_MAX_ZOOM } from './map-presentation';
import { overlayPaint } from './map-overlay-style';

const APP_SOURCES = ['local-coverage', 'journey', 'places', 'position'] as const;
const empty = (): SourceSpecification => ({ type: 'geojson', data: { type: 'FeatureCollection', features: [] } });

/** App layers drawn above the basemap, rebuilt with the current appearance's colours. */
function appLayers(colors: MapColors): LayerSpecification[] {
  const paint = overlayPaint(colors);
  return [
    { id: 'local-coverage-fill', type: 'fill', source: 'local-coverage', paint: paint.coverageFill },
    { id: 'local-coverage-line', type: 'line', source: 'local-coverage', paint: paint.coverageLine },
    ...journeyLayers(paint),
    ...markerLayers(paint, colors),
    { id: 'position-dot', type: 'circle', source: 'position', paint: paint.position },
  ];
}

/** A basemap with the app's sources (keeping their current data) and freshly coloured app layers. */
function withAppLayers(base: StyleSpecification, colors: MapColors, previous?: StyleSpecification): StyleSpecification {
  const sources = { ...base.sources };
  for (const id of APP_SOURCES) sources[id] = previous?.sources[id] ?? empty();
  return { ...base, sources, layers: [...base.layers.filter(layer => !APP_SOURCES.some(id => 'source' in layer && layer.source === id)), ...appLayers(colors)] };
}

export default function MapCanvas(props: MapCanvasProps) {
  const theme = useTheme();
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<WebMap | null>(null);
  const latest = useRef(props); latest.current = props;
  const themeRef = useRef(theme); themeRef.current = theme;
  const initialMove = useRef(createInitialView());
  const framing = useRef(createRouteFraming());
  const resultFraming = useRef(createOnceFraming());
  const initialView = useRef({ center: props.center, zoom: props.zoom ?? 14.5 });
  const appliedScheme = useRef(theme.scheme);
  const [longitude, latitude] = props.center;
  const zoom = props.zoom ?? 14.5;
  const followLocation = props.followLocation;
  const cameraRevision = props.cameraRevision;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [mapSize, setMapSize] = useState({ width: 0, height: 0 });

  /**
   * GL JS adds fitBounds padding to the map's own padding, which the effect below keeps equal to the
   * camera padding. Apply the current padding first, then fit with a small margin inside it.
   */
  const fitWithinPadding = useCallback((instance: WebMap | null, bounds: [number, number, number, number], maxZoom?: number) => {
    if (!instance) return;
    const padding = latest.current.cameraPadding;
    if (padding) instance.setPadding(padding);
    instance.fitBounds(bounds, { padding: padding ? 24 : 50, duration: 500, ...(maxZoom === undefined ? {} : { maxZoom }) });
  }, []);
  const syncData = useCallback(() => {
    const instance = map.current;
    if (!instance) return;
    const { coverageBounds: bounds, markers = [], selectedMarkerId, userLocation, route } = latest.current;
    const [west, south, east, north] = bounds ?? [0, 0, 0, 0];
    (instance.getSource('local-coverage') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: bounds ? [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] }, properties: {} }] : [] });
    (instance.getSource('places') as GeoJSONSource | undefined)?.setData(markerData(markers, selectedMarkerId));
    (instance.getSource('position') as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: userLocation ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: userLocation }, properties: {} }] : [] });
    (instance.getSource('journey') as GeoJSONSource | undefined)?.setData(journeyData(route));
  }, []);

  useEffect(() => {
    if (!container.current) return;
    maplibregl.setWorkerUrl(new URL('/vendor/maplibre-gl-worker.mjs', window.location.href).href);
    const { mapStyle, map: colors } = themeRef.current;
    const instance = new maplibregl.Map({
      container: container.current, style: withAppLayers(mapStyle as unknown as StyleSpecification, colors),
      ...initialView.current, attributionControl: false,
      locale: { 'Map.Title': 'Mappa', 'AttributionControl.ToggleAttribution': 'Fonti della mappa' },
    });
    map.current = instance;
    instance.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-left');
    // MapLibre opens its compact control as soon as the source supplies credits.
    // Leave room for Locate even when starting wide then resizing to a phone.
    const collapseAttribution = () => {
      const attribution = instance.getContainer().querySelector<HTMLDetailsElement>('details.maplibregl-compact');
      if (!attribution) return;
      attribution.open = false;
      attribution.classList.remove('maplibregl-compact-show');
      instance.off('sourcedata', collapseAttribution);
    };
    instance.on('sourcedata', collapseAttribution);
    instance.on('dragstart', collapseAttribution);
    collapseAttribution();
    instance.on('load', () => {
      setLoaded(true); setFailed(false); diagnostics.record({ type: 'map', state: 'loaded' });
    });
    // A style swap keeps sources; push the latest data in case it changed during the swap.
    instance.on('style.load', () => { setLoaded(true); setFailed(false); syncData(); });
    instance.on('error', () => { if (!instance.isStyleLoaded()) { setFailed(true); diagnostics.record({ type: 'map', state: 'failed' }); } });
    instance.on('click', event => {
      const { x, y } = event.point;
      const coordinate: MapCoordinate = [event.lngLat.lng, event.lngLat.lat];
      const features = instance.getLayer('place-circles') ? instance.queryRenderedFeatures([[x - 14, y - 14], [x + 14, y + 14]], { layers: ['place-circles', 'place-label', 'boarding-circle', 'boarding-line'] }) : [];
      const layer = markerLabelLayer(features);
      const labels = layer ? instance.queryRenderedFeatures(event.point, { layers: [layer] }) : undefined;
      const id = visibleMarkerHit(features, coordinate, labels);
      if (id) { latest.current.onPressMarker?.(id, [x, y]); return; }
      const { onMapPress, onPressPlace } = latest.current;
      if (onPressPlace && instance.isStyleLoaded()) {
        const points = instance.queryRenderedFeatures([[x - 9, y - 9], [x + 9, y + 9]], { layers: MAP_LABEL_LAYERS });
        const place = (onMapPress ? endpointLabel : renderedLabel)(points, coordinate);
        if (place) { onPressPlace(place, [x, y]); return; }
      }
      onMapPress?.(coordinate, [x, y]);
    });
    instance.on('contextmenu', event => {
      if (!latest.current.onDropPin) return;
      event.originalEvent.preventDefault();
      latest.current.onDropPin([event.lngLat.lng, event.lngLat.lat], [event.point.x, event.point.y]);
    });
    const compass = () => latest.current.compass?.update(instance.getBearing(), instance.getPitch());
    instance.on('rotate', compass);
    instance.on('pitch', compass);
    const unbind = latest.current.compass?.bind(() => instance.easeTo({ bearing: 0, pitch: 0, duration: 280 }));
    instance.on('movestart', event => {
      if (!event.originalEvent) return;
      initialMove.current.userMoved(latest.current.cameraRevision);
      framing.current.userMoved(latest.current.routeFitKey);
      resultFraming.current.userMoved(latest.current.resultFrame?.key);
      latest.current.onGestureStart?.();
    });
    instance.on('moveend', event => {
      const center = instance.getCenter();
      latest.current.onViewChanged?.([center.lng, center.lat], instance.getZoom());
      if (event.originalEvent) {
        framing.current.userMoved(latest.current.routeFitKey);
        resultFraming.current.userMoved(latest.current.resultFrame?.key);
        latest.current.onRegionChanged?.([center.lng, center.lat], instance.getZoom());
      }
    });
    const observer = new ResizeObserver(([entry]) => {
      instance.resize();
      if (entry) setMapSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(container.current);
    return () => { unbind?.(); observer.disconnect(); instance.remove(); map.current = null; };
  }, [syncData]);
  // Appearance switch: same map instance and camera; the basemap changes and app layers are recoloured.
  useEffect(() => {
    const instance = map.current;
    if (!instance || appliedScheme.current === theme.scheme) return;
    appliedScheme.current = theme.scheme;
    instance.setStyle(theme.mapStyle as unknown as StyleSpecification, { transformStyle: (previous, next) => withAppLayers(next, theme.map, previous) });
  }, [theme.scheme, theme.mapStyle, theme.map]);
  // The sheet's height changes the visible map: keep the camera's centre in the visible part.
  const { top = 0, right = 0, bottom = 0, left = 0 } = props.cameraPadding ?? {};
  useEffect(() => { if (loaded && !initialMove.current.pending) map.current?.easeTo({ padding: { top, right, bottom, left }, duration: 250 }); }, [loaded, top, right, bottom, left]);
  useEffect(() => {
    if (!loaded) return;
    const move = initialMove.current.claim(cameraRevision);
    if (move === 'skip' || followLocation === false) return;
    const target = { center: [longitude, latitude] as MapCoordinate, zoom, padding: latest.current.cameraPadding };
    if (move === 'jump') map.current?.jumpTo(target);
    else map.current?.easeTo({ ...target, duration: 450 });
  }, [loaded, longitude, latitude, zoom, followLocation, cameraRevision]);
  // A submitted search frames its results once; a pan before the results settle consumes the frame.
  const frameKey = props.resultFrame?.key;
  const frameBounds = props.resultFrame?.ready ? props.resultFrame.bounds : null;
  const frameZoom = props.resultFrame?.maxZoom ?? RESULT_MAX_ZOOM;
  useEffect(() => {
    if (!loaded || !resultFraming.current.claim(frameKey, !!frameBounds) || !frameBounds) return;
    if (frameBounds[0] === frameBounds[2] && frameBounds[1] === frameBounds[3]) {
      map.current?.easeTo({ center: [frameBounds[0], frameBounds[1]], zoom: frameZoom, padding: latest.current.cameraPadding, duration: 500 });
    } else fitWithinPadding(map.current, frameBounds, frameZoom);
  }, [loaded, frameKey, frameBounds, frameZoom, fitWithinPadding]);
  useEffect(() => { if (loaded) syncData(); }, [loaded, syncData, props.coverageBounds, props.markers, props.selectedMarkerId, props.userLocation, props.route]);
  useEffect(() => {
    if (!loaded || !map.current) return;
    const next = framing.current.frame(latest.current, mapSize);
    if (next) map.current.easeTo({ ...next, padding: latest.current.cameraPadding, duration: 400 });
  }, [loaded, props.route, props.routeFitKey, props.routeUnavailable, props.routeEndpoints, props.preserveRouteView,
    cameraRevision, mapSize, top, right, bottom, left]);
  return <div data-scheme={theme.scheme} style={{ flex: 1, minHeight: 160, position: 'relative', background: theme.map.background, '--map-attribution-top': `${props.attributionTop ?? 68}px`, '--map-attribution-left': `${props.attributionLeft ?? 8}px` } as React.CSSProperties}>
    <div ref={container} style={{ position: 'absolute', inset: 0 }} />
    {failed && <div role="status" style={{ position: 'absolute', top: (props.attributionTop ?? 68) + 52, left: 10, background: theme.colors.cautionSubtle, color: theme.colors.textPrimary, padding: 8, borderRadius: 8 }}>Mappa non disponibile · controlla la connessione</div>}
  </div>;
}
