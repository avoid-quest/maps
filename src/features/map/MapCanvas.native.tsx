import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Image, StyleSheet, View } from 'react-native';
import { IconButton } from '../../ui/IconButton';
import { Text } from '../../ui/Text';
import { Camera, GeoJSONSource, Images, Layer, Map, type CameraRef, type MapRef } from '@maplibre/maplibre-react-native';
import { journeyData, journeyLayers, markerData, markerLayers, markerLabelLayer, visibleMarkerHit } from './map-layers';
import { useTheme } from '../../theme';
import { diagnostics } from '../../services/diagnostics';
import type { MapCanvasProps, MapCoordinate, MapScreenPoint } from './MapCanvas.types';
import { endpointLabel, MAP_LABEL_LAYERS, renderedLabel, resolveMapTap } from './map-selection';
import { createInitialView, createOnceFraming, createRouteFraming, frameCamera } from './map-presentation';
import { overlayPaint } from './map-overlay-style';
import { GUIDANCE_IMAGES, puckImage, puckLayout } from './guidance-puck';
import { BasemapGuidanceAdjustments, GuidanceRouteLayers } from './GuidanceMapLayers';
import { guidanceBasemap } from './guidance-basemap';
import { useGuidanceCameraDriver } from './useGuidanceCameraDriver';
import { useMapMotion } from './useMapMotion';
import { MAP_ICONS } from './map-icons';
import { CyclewayLayer, MapOverlayLayers } from './MapOverlayLayers';
import { createOrientationReset } from './orientation-reset';

const MAP_IMAGES = { ...GUIDANCE_IMAGES, ...MAP_ICONS };
const MARKER_HITBOX = { left: 14, top: 14, right: 14, bottom: 14 };

/**
 * The one native map. An appearance change swaps `mapStyle` and layer paint in place: Map and Camera
 * stay mounted, so the camera, route, markers and position survive a Sistema/Chiaro/Scuro switch.
 */
export default function MapCanvas({ compass, center, zoom = 14.5, cameraRevision, routeFitKey, routeUnavailable, preserveRouteView, routeEndpoints, resultFrame, cameraPadding, attributionTop = 68, attributionLeft = 8, markers = [], selectedMarkerId, route, coverageBounds, userLocation, followLocation, onPressMarker, onMapPress, onDropPin, onPressPlace, selectionKey, onGestureStart, onRegionChanged, onViewChanged, guidance, overlays, onPressOverlay }: MapCanvasProps) {
  const theme = useTheme();
  const map = useRef<MapRef>(null);
  const size = useRef({ width: 412, height: 800 });
  const [mapSize, setMapSize] = useState(size.current);
  const padding = useRef(cameraPadding); padding.current = cameraPadding;
  const paint = useMemo(() => overlayPaint(theme.map), [theme.map]);
  const lines = useMemo(() => journeyLayers(paint), [paint]);
  const pins = useMemo(() => markerLayers(paint, theme.map), [paint, theme.map]);
  const initialMove = useRef(createInitialView());
  const framing = useRef(createRouteFraming());
  const resultFraming = useRef(createOnceFraming());
  const [loaded, setLoaded] = useState(false);
  // Keep the credits reachable even before TileJSON arrives. MapLibre's native
  // dialog needs an initialized map, including on an offline cold start.
  const creditsReady = useRef(false);
  async function showCredits() {
    if (creditsReady.current && map.current) {
      try {
        await map.current.showAttribution();
        return;
      } catch { /* The native view can become unavailable between the tap and the command. */ }
    }
    Alert.alert('Fonti della mappa', 'OpenFreeMap · © OpenMapTiles · Dati © OpenStreetMap contributors (ODbL).\n\nLicenze in Impostazioni › Fonti e licenze.', [{ text: 'Chiudi' }], { cancelable: true });
  }
  /** Counts commanded camera moves, so an asynchronous re-centre never overrides a newer move. */
  const commands = useRef(0);
  const selection = useRef({ key: selectionKey, revision: 0 });
  const pressMarker = useRef(onPressMarker); pressMarker.current = onPressMarker;
  if (selection.current.key !== selectionKey) selection.current = { key: selectionKey, revision: selection.current.revision + 1 };
  function pressMap(at: MapCoordinate, point: MapScreenPoint) {
    const [x, y] = point;
    const revision = ++selection.current.revision;
    const surface = map.current;
    if (!onPressPlace || !surface) { onMapPress?.(at, point); return; }
    const issued = commands.current;
    void resolveMapTap(async () => {
      const features = await surface.queryRenderedFeatures([[x - 9, y - 9], [x + 9, y + 9]], { layers: MAP_LABEL_LAYERS });
      return (onMapPress ? endpointLabel : renderedLabel)(features, at);
    }, () => map.current === surface && selection.current.revision === revision && commands.current === issued,
    place => onPressPlace(place, point), onMapPress ? () => onMapPress(at, point) : undefined);
  }
  const camera = useRef<CameraRef>(null);
  const [mapError, setMapError] = useState(false);
  const [longitude, latitude] = center;
  const coverage = useMemo(() => {
    if (!coverageBounds) return null;
    const [west, south, east, north] = coverageBounds;
    return { type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] }, properties: {} };
  }, [coverageBounds]);
  const data = useMemo(() => markerData(markers, selectedMarkerId), [markers, selectedMarkerId]);
  // Keep the source mounted. Android re-adds sources in hash order on a
  // style switch, so put the route below the pin layer explicitly.
  const guidanceRoute = !!guidance?.route;
  const journey = useMemo(() => journeyData(guidanceRoute ? null : route), [route, guidanceRoute]);
  const userLon = userLocation?.[0], userLat = userLocation?.[1];
  const positionData = useMemo(() => userLon !== undefined && userLat !== undefined
    ? { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [userLon, userLat] }, properties: {} } : null, [userLon, userLat]);
  const pressOverlayRef = useRef(onPressOverlay); pressOverlayRef.current = onPressOverlay;
  const handleOverlayPress = useCallback((source: Parameters<NonNullable<MapCanvasProps['onPressOverlay']>>[0], id: string, at: MapCoordinate, point: MapScreenPoint) => {
    selection.current.revision++;
    pressOverlayRef.current?.(source, id, at, point);
  }, []);
  // The sheet's height changes the visible map. MapLibre RN applies padding only together with a
  // centre or bounds, so re-centre on the camera's actual centre: the point the user was looking at
  // (including after a pan) moves into the newly visible area instead of under the sheet.
  const { top = 0, right = 0, bottom = 0, left = 0 } = cameraPadding ?? {};
  const guiding = !!guidance;
  // After guidance the browsing map returns to north-up and flat, carried by whichever browse
  // command is actually issued next (see orientation-reset.ts).
  const orientation = useRef(createOrientationReset());
  const reduced = useMapMotion();
  useEffect(() => compass?.bind(() => {
    if (guiding) return;
    commands.current += 1;
    camera.current?.setStop({ bearing: 0, pitch: 0, duration: reduced.current ? 0 : 280, easing: 'ease' });
  }), [compass, guiding, reduced]);
  useEffect(() => {
    if (guiding) { orientation.current.arm(); return; }
    if (!loaded || initialMove.current.pending || followLocation === true) return;
    let current = true;
    const issued = commands.current;
    void map.current?.getCenter().then(center => {
      if (current && issued === commands.current) camera.current?.easeTo(orientation.current.apply({ center, padding: { top, right, bottom, left }, duration: reduced.current ? 0 : 250 }));
    }).catch(() => undefined);
    return () => { current = false; };
  }, [loaded, top, right, bottom, left, followLocation, guiding, reduced]);
  // Place the restored area immediately. If a route or submitted search is
  // already ready, its more specific frame below takes precedence.
  useEffect(() => {
    if (!loaded) return;
    const move = initialMove.current.claim(cameraRevision);
    if (move === 'skip' || followLocation === false || guiding) return;
    commands.current += 1;
    const target = orientation.current.apply({ center: [longitude, latitude] as MapCoordinate, zoom, padding: padding.current });
    if (move === 'jump') camera.current?.jumpTo(target);
    else camera.current?.easeTo({ ...target, duration: reduced.current ? 0 : 450 });
  }, [loaded, longitude, latitude, zoom, followLocation, cameraRevision, guiding, reduced]);
  // A submitted search frames its results once; a pan before the results settle consumes the frame.
  const frameKey = resultFrame?.key;
  const frameBounds = resultFrame?.ready ? resultFrame.bounds : null;
  const frameZoom = resultFrame?.maxZoom;
  useEffect(() => {
    if (!loaded || !resultFraming.current.claim(frameKey, !!frameBounds) || !frameBounds) return;
    commands.current += 1;
    // fitBounds has no zoom cap here, and padding taller than the map zoomed to the maximum (a blank
    // building interior for two results 30 m apart): ease to a computed, capped camera instead.
    const inset = padding.current ?? { top: 50, right: 50, bottom: 50, left: 50 };
    camera.current?.easeTo(orientation.current.apply({ ...frameCamera(frameBounds, size.current, inset, frameZoom), padding: inset, duration: reduced.current ? 0 : 500 }));
  }, [loaded, frameKey, frameBounds, frameZoom, reduced]);
  const gesture = useGuidanceCameraDriver({ guidance: guidance ?? null, loaded, camera, map, commands, size, reduced });
  useEffect(() => {
    if (!loaded) return;
    const next = framing.current.frame({ routeFitKey, routeUnavailable, preserveRouteView, route, routeEndpoints,
      cameraRevision, cameraPadding: { top, right, bottom, left } }, mapSize);
    if (!next) return;
    commands.current += 1;
    camera.current?.easeTo(orientation.current.apply({ ...next, padding: padding.current, duration: reduced.current ? 0 : 400 }));
  }, [loaded, route, routeFitKey, routeUnavailable, routeEndpoints, preserveRouteView, cameraRevision, mapSize, top, right, bottom, left, reduced]);
  // Follow: the puck is drawn at the camera's anchor, so it and the map share one animation clock.
  // Free, overview or a paused fix: a map symbol at the accepted (or retained) position.
  const frame = guidance?.frame ?? null;
  const followPuck = guidance?.intent === 'follow' && frame !== null && frame.puck.kind !== 'retained';
  const mapPuck = guidance && !followPuck ? guidance.puck : null;
  const puckLon = mapPuck?.coordinate.longitude, puckLat = mapPuck?.coordinate.latitude;
  const puckData = useMemo(() => puckLon !== undefined && puckLat !== undefined
    ? { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [puckLon, puckLat] }, properties: {} } : null, [puckLon, puckLat]);
  const overlayPuck = followPuck && frame ? {
    source: GUIDANCE_IMAGES[puckImage(frame.puck.kind, theme.scheme)]!, x: frame.anchor.x, y: frame.anchor.y,
    rotation: frame.puck.heading === null ? 0 : frame.puck.heading - frame.bearing, tilt: Math.round(frame.pitch * 0.55),
  } : null;
  return <View style={[styles.container, { backgroundColor: theme.map.background }]} onLayout={event => {
    const { width, height } = event.nativeEvent.layout;
    if (width === size.current.width && height === size.current.height) return;
    size.current = { width, height };
    setMapSize(size.current);
  }}>
    <Map ref={map} androidView="texture" style={styles.container} mapStyle={theme.mapStyleJson} logo={false} attribution={false} compass={false}
      accessibilityLabel="Mappa MapLibre. Trascina due dita per spostarti. Avvicinale o allontanale per cambiare lo zoom."
      onPress={({ nativeEvent }) => pressMap(nativeEvent.lngLat, nativeEvent.point)}
      onLongPress={({ nativeEvent }) => { selection.current.revision++; onDropPin?.(nativeEvent.lngLat, nativeEvent.point); }}
      // A user gesture outranks a pending padding re-centre (see `commands`).
      onRegionWillChange={event => {
        if (!event.nativeEvent.userInteraction) return;
        commands.current += 1;
        initialMove.current.userMoved(cameraRevision);
        if (!guiding) orientation.current.userMoved();
        framing.current.userMoved(routeFitKey);
        resultFraming.current.userMoved(frameKey);
        onGestureStart?.();
        gesture();
      }}
      onRegionIsChanging={guiding ? undefined : ({ nativeEvent }) => compass?.update(nativeEvent.bearing, nativeEvent.pitch)}
      onRegionDidChange={event => {
        if (!guiding) compass?.update(event.nativeEvent.bearing, event.nativeEvent.pitch);
        const { center: shown, zoom: shownZoom, userInteraction } = event.nativeEvent;
        onViewChanged?.(shown, shownZoom);
        if (userInteraction) { commands.current += 1; framing.current.userMoved(routeFitKey); resultFraming.current.userMoved(frameKey); onRegionChanged?.(shown, shownZoom); }
      }}
      onWillStartLoadingMap={() => { creditsReady.current = false; }}
      // A loaded style is enough to frame results and routes. Tiles can
      // still be loading, come from the cache or be unavailable offline.
      onDidFinishLoadingStyle={() => setLoaded(true)}
      onDidFailLoadingMap={() => {
        creditsReady.current = false;
        setMapError(true);
        diagnostics.record({ type: 'map', state: 'failed' });
      }}
      onDidFinishLoadingMap={() => {
        creditsReady.current = true;
        setLoaded(true);
        setMapError(false);
        diagnostics.record({ type: 'map', state: 'loaded' });
      }}>
      <Camera ref={camera} initialViewState={{ center, zoom }} />
      <Images images={MAP_IMAGES} />
      {coverage && <GeoJSONSource id="local-coverage" data={coverage}>
        <Layer id="local-coverage-fill" type="fill" paint={paint.coverageFill} />
        <Layer id="local-coverage-line" type="line" paint={paint.coverageLine} />
      </GeoJSONSource>}
      <BasemapGuidanceAdjustments {...guidanceBasemap(guidance)} />
      <CyclewayLayer visible={!guiding && !!overlays?.cycleways} />
      {overlays && !guiding && loaded ? <MapOverlayLayers overlays={overlays} colors={theme.map} scheme={theme.scheme}
        onPress={onPressOverlay ? handleOverlayPress : undefined} /> : null}
      {route?.type === 'LineString' && guidance?.route ? <GuidanceRouteLayers route={route} fraction={guidance.route.fraction} arrow={guidance.route.arrow} colors={theme.map} scheme={theme.scheme} /> : null}
      <GeoJSONSource id="journey" data={journey}>
        {lines.map(layer => <Layer key={layer.id} {...layer} beforeId={pins[0]!.id} />)}
      </GeoJSONSource>
      <GeoJSONSource id="places" data={data} hitbox={MARKER_HITBOX}
        onPress={event => {
          event.stopPropagation();
          if (selection.current.key !== selectionKey) return;
          const revision = ++selection.current.revision;
          const { features, lngLat, point } = event.nativeEvent;
          const press = (labels?: GeoJSON.Feature[]) => {
            const id = visibleMarkerHit(features, lngLat, labels);
            if (id) pressMarker.current?.(id, point);
          };
          const surface = map.current;
          const layer = markerLabelLayer(features);
          if (!surface || !layer) { press(); return; }
          const issued = commands.current;
          void surface.queryRenderedFeatures(point, { layers: [layer] }).then(labels => {
            if (surface === map.current && revision === selection.current.revision && issued === commands.current) press(labels);
          }, () => { /* The style changed. Ignore hits from an obsolete map. */ });
        }}>
        {pins.map(layer => <Layer key={layer.id} {...layer} />)}
      </GeoJSONSource>
      {positionData && <GeoJSONSource id="position" data={positionData}>
        <Layer id="position-dot" type="circle" paint={paint.position} />
      </GeoJSONSource>}
      {mapPuck && puckData && <GeoJSONSource id="guidance-puck" data={puckData}>
        <Layer id="guidance-puck-symbol" type="symbol" layout={puckLayout(puckImage(mapPuck.kind, theme.scheme), mapPuck.heading ?? 0)} />
      </GeoJSONSource>}
    </Map>
    <View style={{ position: 'absolute', top: attributionTop, left: attributionLeft }}>
      <IconButton floating label="Fonti della mappa" icon="information-circle-outline" onPress={() => { void showCredits(); }} />
    </View>
    {overlayPuck && <View pointerEvents="none" style={{ position: 'absolute', width: 48, height: 48, left: overlayPuck.x - 24, top: overlayPuck.y - 24 }}>
      <Image testID="guidance-puck" accessibilityIgnoresInvertColors source={overlayPuck.source}
        style={{ width: 48, height: 48, transform: [{ perspective: 600 }, { rotateX: `${overlayPuck.tilt}deg` }, { rotate: `${overlayPuck.rotation}deg` }] }} />
    </View>}
    {mapError && <Text style={[styles.error, {
      top: attributionTop + 52, backgroundColor: theme.colors.cautionSubtle, color: theme.colors.textPrimary,
    }]}>Mappa non disponibile · riprova con una connessione</Text>}
  </View>;
}
const styles = StyleSheet.create({
  container: { flex: 1 },
  error: { position: 'absolute', alignSelf: 'center', padding: 8, borderRadius: 8, fontSize: 14 },
});
