import type { CircleLayerSpecification, FillLayerSpecification, LineLayerSpecification, SymbolLayerSpecification } from '@maplibre/maplibre-gl-style-spec';
import type { Feature, FeatureCollection, LineString, Point, Polygon } from 'geojson';
import type { Coordinate } from '../../domain/types';
import { distanceMeters } from '../../services/geo';
import { osmFacilityPoints } from '../../services/osm-venues';
import { packRevision } from '../../services/data-packs';
import { listedStops, stopsAround } from '../../services/stop-list';
import { gateData, watchData, zoneTitle, type TrafficZone } from '../../services/surveillance';
import { zoneState, type ZoneState } from '../../services/traffic-zones';
import type { MapColors } from '../../theme';
import type { ColorScheme } from '../../theme/palette';
import { offsetCoordinate } from '../navigation/route-measure';
import type { MapCoordinate } from './MapCanvas.types';

/** A saved place drawn on the map whatever task is open. The label is the private name when there is one. */
export interface SavedPin { id: string; coordinate: MapCoordinate; icon: 'saved' | 'home' | 'work'; label: string }
/** A car park with its free spaces as the label ("?" when the source reports none). */
export interface ParkingPin { id: string; coordinate: MapCoordinate; label: string }
/** Viewport window for the stops layer: keeps the GeoJSON to the visible area instead of the whole region. */
export interface StopWindow { center: Coordinate; radiusMeters: number }
/** Which optional layers the map draws. Everything comes from data already on the device, except the car parks' free spaces. */
export interface MapOverlays {
  saved: readonly SavedPin[];
  /** Empty while the Parcheggi layer is off or has no answer yet. */
  parking: readonly ParkingPin[];
  /** `true` draws every stop; a window draws stops around the viewport (the layer starts at zoom 14). */
  stops: boolean | StopWindow | null;
  water: boolean; toilets: boolean; zones: boolean; enforcement: boolean; cameras: boolean; sites: boolean; cycleways: boolean;
  /** The states of the bundled zones, in order: a change relabels their outlines. */
  zoneStates: string;
  /** The copy of the refreshable data in use: a refresh on the phone redraws the layers. */
  revision: number;
}
export type OverlaySource = 'overlay-saved' | 'overlay-parking' | 'overlay-stops' | 'overlay-water' | 'overlay-toilets' | 'overlay-zone-lines' | 'overlay-zone-gates' | 'overlay-enforcement' | 'overlay-cameras' | 'overlay-sites';

/** App layers stay below the planned route and the task pins. */
export const OVERLAY_BEFORE = 'journey-casing';
/** The brand basemap's hidden line layer for dedicated cycle paths. */
export const CYCLEWAY_LAYER = 'avoid_cycleway';
/** A mapped direction is drawn as a short wedge. Its size is a drawing choice, not the camera's range. */
export const VIEW_METERS = 30;
const VIEW_SPREAD = 60;
/** Stops appear from zoom 14; preload slightly earlier with zoom and distance hysteresis so pans stay smooth. */
export const STOPS_LAYER_RADIUS_METERS = 6_000;
export const STOPS_LAYER_RECENTER_METERS = 2_500;
export const STOPS_LAYER_SHOW_ZOOM = 13.5;
export const STOPS_LAYER_HIDE_ZOOM = 12.5;

/** Keeps the current window object when the map is still well inside it, avoiding redundant GeoJSON transfers. */
export function nextStopsWindow(current: StopWindow | null, enabled: boolean, center: Coordinate, zoom: number): StopWindow | null {
  if (!enabled || zoom < STOPS_LAYER_HIDE_ZOOM) return null;
  if (!current) return zoom >= STOPS_LAYER_SHOW_ZOOM ? { center, radiusMeters: STOPS_LAYER_RADIUS_METERS } : null;
  return distanceMeters(current.center, center) > STOPS_LAYER_RECENTER_METERS ? { center, radiusMeters: STOPS_LAYER_RADIUS_METERS } : current;
}

const collection = <T extends Point | Polygon | LineString>(features: Feature<T>[]): FeatureCollection<T> => ({ type: 'FeatureCollection', features });
const point = (id: string, coordinates: MapCoordinate, properties: Record<string, unknown> = {}): Feature<Point> =>
  ({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties: { id, ...properties } });

export function savedPoints(pins: readonly SavedPin[]): FeatureCollection<Point> {
  return collection(pins.map(pin => point(pin.id, pin.coordinate, { icon: pin.icon, label: pin.label })));
}

export function parkingPoints(pins: readonly ParkingPin[]): FeatureCollection<Point> {
  return collection(pins.map(pin => point(pin.id, pin.coordinate, { label: pin.label })));
}

const facilities = new Map<string, FeatureCollection<Point>>();
/** Built once per category: the pack is parsed on first use, never at launch for a hidden layer. */
export function facilityPoints(category: 'drinking_water' | 'toilets'): FeatureCollection<Point> {
  let data = facilities.get(category);
  if (!data) facilities.set(category, data = collection(osmFacilityPoints(category).map(item => point(item.id, [item.longitude, item.latitude]))));
  return data;
}

/** Built once per copy of the data: a refresh on the phone bumps the revision and rebuilds. */
const built = new Map<string, { revision: number; data: unknown }>();
function once<T>(key: string, build: () => T): T {
  const entry = built.get(key);
  if (entry?.revision === packRevision()) return entry.data as T;
  const data = build();
  built.set(key, { revision: packRevision(), data });
  return data;
}

export function cameraPoints(): FeatureCollection<Point> {
  return once('cameras', () => collection(watchData().cameras.map(camera =>
    point(`watch:camera:${camera.id}`, [camera.coordinate.longitude, camera.coordinate.latitude], { icon: camera.plateReader ? 'plate' : 'camera' }))));
}

/** The municipality's camera gates, drawn with the zones they guard. */
export function gatePoints(): FeatureCollection<Point> {
  return once('gates', () => collection(gateData().gates.map(gate =>
    point(`watch:gate:${gate.id}`, [gate.coordinate.longitude, gate.coordinate.latitude], { icon: 'plate', label: gate.name }))));
}

/** One wedge per mapped direction. A camera without one, a dome included, gets no shape at all. */
export function cameraViews(): FeatureCollection<Polygon> {
  return once('views', () => collection(watchData().cameras.flatMap(camera => (camera.directions ?? []).map((direction): Feature<Polygon> => {
    const centre: MapCoordinate = [camera.coordinate.longitude, camera.coordinate.latitude];
    const arc = Array.from({ length: 7 }, (_, step): MapCoordinate => {
      const edge = offsetCoordinate(camera.coordinate, direction - VIEW_SPREAD / 2 + VIEW_SPREAD * step / 6, VIEW_METERS);
      return [edge.longitude, edge.latitude];
    });
    return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[centre, ...arc, centre]] }, properties: {} };
  }))));
}

let windowedStops: { revision: number; window: StopWindow; data: FeatureCollection<Point> } | undefined;

/** Stops of the list on the device, labelled with the code printed at the stop. Metro stations show M. */
export function stopPoints(window?: StopWindow): FeatureCollection<Point> {
  const toFeature = (stop: ReturnType<typeof listedStops>[number]) =>
    point(`stop:${stop.id}`, [stop.coordinate.longitude, stop.coordinate.latitude], { label: stop.mode === 'metro' ? 'M' : stop.code });
  if (!window) return once('stops', () => collection(listedStops().map(toFeature)));
  const revision = packRevision();
  if (windowedStops?.revision === revision && windowedStops.window === window) return windowedStops.data;
  const data = collection(stopsAround(window.center, window.radiusMeters, Infinity, false).map(toFeature));
  windowedStops = { revision, window, data };
  return data;
}

export function enforcementPoints(): FeatureCollection<Point> {
  return once('enforcement', () => collection(watchData().enforcement.map(device =>
    point(`watch:enforcement:${device.id}`, [device.coordinate.longitude, device.coordinate.latitude], {
      icon: device.kind === 'red' ? 'redlight' : 'speed', limit: device.kind === 'speed' && device.maxspeed ? String(device.maxspeed) : '',
    }))));
}

/** Police, military and prison sites: one badge each, named closer in. */
export function sitePoints(): FeatureCollection<Point> {
  return once('sites', () => collection(watchData().sites.map(site =>
    point(`watch:site:${site.id}`, [site.coordinate.longitude, site.coordinate.latitude], {
      icon: site.kind === 'police' ? 'police' : site.kind === 'military' ? 'military' : 'prison', label: site.name ?? '',
    }))));
}

const STATE_LABELS: Record<ZoneState, string> = { restricted: ' · permesso richiesto', open: ' · libera ora', unknown: '' };
export function zoneStates(zones: readonly TrafficZone[], at: Date) {
  return zones.map(zone => zoneState(zone, at)).join(',');
}
/** Outlines carry the name and the state in words; the fill only tints the area. */
export function zoneShapes(states: string): { areas: FeatureCollection<Polygon>; lines: FeatureCollection<LineString> } {
  const list = states.split(',');
  const areas: Feature<Polygon>[] = [], lines: Feature<LineString>[] = [];
  watchData().zones.forEach((zone, index) => {
    const state: ZoneState = list[index] === 'restricted' || list[index] === 'open' ? list[index] : 'unknown';
    const id = `watch:zone:${zone.id}`;
    const properties = { id, state, label: `${zoneTitle(zone)}${STATE_LABELS[state]}` };
    for (const outer of zone.outer) areas.push({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [outer, ...zone.inner] }, properties });
    for (const ring of [...zone.outer, ...zone.inner]) lines.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ring }, properties });
  });
  return { areas: collection(areas), lines: collection(lines) };
}

type Layer = CircleLayerSpecification | FillLayerSpecification | LineLayerSpecification | SymbolLayerSpecification;
const icon = (scheme: ColorScheme) => ['concat', ['get', 'icon'], `-${scheme}`] as unknown as string;

/**
 * Layers for every overlay source, in drawing order. Symbols use the greyscale badges rendered by
 * scripts/render-map-icons.mjs; the only colour is caution on a zone that asks for a permit now, and
 * that state is also written in the outline's label.
 */
export function overlayLayers(colors: MapColors, scheme: ColorScheme): Record<typeof OVERLAY_ORDER[number], Layer[]> {
  const label = { 'text-color': colors.labelText, 'text-halo-color': colors.labelHalo, 'text-halo-width': 1.6 };
  const restricted = ['==', ['get', 'state'], 'restricted'];
  return {
    'overlay-zone-areas': [
      { id: 'overlay-zone-fill', type: 'fill', source: 'overlay-zone-areas', minzoom: 10, paint: { 'fill-color': ['case', restricted, colors.caution, colors.coverage] as never, 'fill-opacity': 0.07 } },
    ],
    'overlay-zone-lines': [
      {
        id: 'overlay-zone-line', type: 'line', source: 'overlay-zone-lines', minzoom: 10, layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: { 'line-color': ['case', restricted, colors.caution, colors.routeLine] as never, 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1.5, 16, 3] as never, 'line-dasharray': [3, 2] },
      },
      {
        id: 'overlay-zone-label', type: 'symbol', source: 'overlay-zone-lines', minzoom: 12.5,
        layout: { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-offset': [0, -0.9], 'text-letter-spacing': 0.02 },
        paint: label,
      },
    ],
    'overlay-zone-gates': [
      {
        id: 'overlay-zone-gate', type: 'symbol', source: 'overlay-zone-gates', minzoom: 13,
        layout: {
          'icon-image': icon(scheme), 'icon-size': ['interpolate', ['linear'], ['zoom'], 13, 0.6, 16, 0.85] as never, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
          'text-field': ['step', ['zoom'], '', 15.5, ['get', 'label']] as never, 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 1.1], 'text-optional': true,
        },
        paint: label,
      },
    ],
    'overlay-camera-views': [
      { id: 'overlay-camera-view', type: 'fill', source: 'overlay-camera-views', minzoom: 15.5, paint: { 'fill-color': colors.routeLine, 'fill-opacity': ['interpolate', ['linear'], ['zoom'], 15.5, 0, 16.5, 0.14] as never } },
    ],
    'overlay-cameras': [
      {
        id: 'overlay-camera-dot', type: 'circle', source: 'overlay-cameras', minzoom: 12.5, maxzoom: 16,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12.5, 1.6, 16, 3.6] as never, 'circle-color': colors.routeLine,
          'circle-stroke-color': colors.routeCasing, 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12.5, 0.6, 16, 1.4] as never,
        },
      },
      { id: 'overlay-camera-icon', type: 'symbol', source: 'overlay-cameras', minzoom: 16, layout: { 'icon-image': icon(scheme), 'icon-size': 0.8, 'icon-allow-overlap': true, 'icon-ignore-placement': true } },
    ],
    'overlay-enforcement': [
      {
        id: 'overlay-enforcement-icon', type: 'symbol', source: 'overlay-enforcement', minzoom: 11.5,
        layout: {
          'icon-image': icon(scheme), 'icon-size': ['interpolate', ['linear'], ['zoom'], 11.5, 0.62, 15, 0.9] as never, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
          'text-field': ['get', 'limit'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['zoom'], 11.5, 7.5, 15, 11] as never,
          'text-allow-overlap': true, 'text-ignore-placement': true,
        },
        paint: { 'text-color': colors.routeLine },
      },
    ],
    'overlay-sites': [
      {
        id: 'overlay-site-icon', type: 'symbol', source: 'overlay-sites', minzoom: 11,
        layout: {
          'icon-image': icon(scheme), 'icon-size': ['interpolate', ['linear'], ['zoom'], 11, 0.6, 15, 0.9] as never, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
          'text-field': ['step', ['zoom'], '', 15, ['get', 'label']] as never, 'text-font': ['Noto Sans Regular'], 'text-size': 11, 'text-anchor': 'top', 'text-offset': [0, 1.15],
          'text-max-width': 9, 'text-optional': true,
        },
        paint: label,
      },
    ],
    'overlay-stops': [
      {
        id: 'overlay-stop-dot', type: 'circle', source: 'overlay-stops', minzoom: 14,
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 2, 17, 5] as never, 'circle-color': colors.labelHalo,
          'circle-stroke-color': colors.routeLine, 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 14, 1, 17, 2] as never,
        },
      },
      {
        id: 'overlay-stop-label', type: 'symbol', source: 'overlay-stops', minzoom: 16,
        layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 10.5, 'text-anchor': 'top', 'text-offset': [0, 0.7], 'text-optional': true },
        paint: label,
      },
    ],
    'overlay-parking': [
      {
        id: 'overlay-parking-icon', type: 'symbol', source: 'overlay-parking', minzoom: 10.5,
        layout: {
          'icon-image': `parking-${scheme}`, 'icon-size': ['interpolate', ['linear'], ['zoom'], 10.5, 0.6, 14, 0.9] as never, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
          'text-field': ['step', ['zoom'], '', 12, ['get', 'label']] as never, 'text-font': ['Noto Sans Bold'], 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, 1.05],
          'text-allow-overlap': true, 'text-ignore-placement': true,
        },
        paint: label,
      },
    ],
    'overlay-water': [facilityLayer('overlay-water', 'water', scheme)],
    'overlay-toilets': [facilityLayer('overlay-toilets', 'toilets', scheme)],
    'overlay-saved': [
      {
        id: 'overlay-saved-icon', type: 'symbol', source: 'overlay-saved', minzoom: 9,
        layout: {
          'icon-image': icon(scheme), 'icon-size': ['interpolate', ['linear'], ['zoom'], 9, 0.6, 14, 0.9] as never, 'icon-allow-overlap': true, 'icon-ignore-placement': true,
          'text-field': ['step', ['zoom'], '', 14.5, ['get', 'label']] as never, 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'text-anchor': 'top', 'text-offset': [0, 1.15],
          'text-max-width': 9, 'text-optional': true,
        },
        paint: label,
      },
    ],
  };
}

/** Public facilities declutter by collision: the nearest zoom shows them all. */
function facilityLayer(source: OverlaySource, name: string, scheme: ColorScheme): SymbolLayerSpecification {
  return { id: `${source}-icon`, type: 'symbol', source, minzoom: 14, layout: { 'icon-image': `${name}-${scheme}`, 'icon-size': 0.8 } };
}

/** Source data for the enabled overlays; a disabled overlay is absent, so its pack is never read. */
export function overlayData(overlays: MapOverlays) {
  const zones = overlays.zones ? zoneShapes(overlays.zoneStates) : null;
  return {
    'overlay-zone-areas': zones?.areas, 'overlay-zone-lines': zones?.lines, 'overlay-zone-gates': overlays.zones ? gatePoints() : undefined,
    'overlay-camera-views': overlays.cameras ? cameraViews() : undefined, 'overlay-cameras': overlays.cameras ? cameraPoints() : undefined,
    'overlay-enforcement': overlays.enforcement ? enforcementPoints() : undefined, 'overlay-sites': overlays.sites ? sitePoints() : undefined,
    'overlay-stops': overlays.stops ? stopPoints(overlays.stops === true ? undefined : overlays.stops) : undefined,
    'overlay-water': overlays.water ? facilityPoints('drinking_water') : undefined, 'overlay-toilets': overlays.toilets ? facilityPoints('toilets') : undefined,
    'overlay-parking': overlays.parking.length ? parkingPoints(overlays.parking) : undefined,
    'overlay-saved': overlays.saved.length ? savedPoints(overlays.saved) : undefined,
  } as const;
}
export const OVERLAY_ORDER = ['overlay-zone-areas', 'overlay-zone-lines', 'overlay-zone-gates', 'overlay-camera-views', 'overlay-cameras', 'overlay-enforcement', 'overlay-sites', 'overlay-stops', 'overlay-water', 'overlay-toilets', 'overlay-parking', 'overlay-saved'] as const;
/** Sources whose features open a sheet. Zone fills and camera wedges only decorate. */
export const PRESSABLE_OVERLAYS: readonly OverlaySource[] = ['overlay-zone-lines', 'overlay-zone-gates', 'overlay-cameras', 'overlay-enforcement', 'overlay-sites', 'overlay-stops', 'overlay-water', 'overlay-toilets', 'overlay-parking', 'overlay-saved'];
