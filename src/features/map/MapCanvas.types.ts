import type { MapCompass } from './map-compass';
import type { Place } from '../../domain/types';
import type { LineString, MultiLineString } from 'geojson';
import type { GuidanceMapState } from '../navigation/useGuidanceCamera';
import type { MapOverlays, OverlaySource } from './map-overlays';
export type MapCoordinate = [number, number];
/** Relative to the map, in the same layout units as its camera padding. */
export type MapScreenPoint = [x: number, y: number];
export interface MapMarker {
  id: string;
  coordinate: MapCoordinate;
  kind: 'place' | 'stop' | 'origin' | 'boarding';
  label?: string;
  labelAbove?: boolean;
}
/** Each retained transit trace has one mode flag, including after dropping unusable legs. */
export interface TransitMapGeometry extends MultiLineString {
  walking: boolean[];
}
export type MapRoute = LineString | TransitMapGeometry;
export interface MapCanvasProps {
  compass?: MapCompass;
  center: MapCoordinate;
  zoom?: number;
  /** Forces an explicit recenter even when the last commanded coordinate is unchanged. */
  cameraRevision?: number;
  /** A user-requested planning frame; refreshed geometry with the same key never moves the camera. */
  routeFitKey?: string;
  /** Show the two pins when planning failed or there is no drawable trace. */
  routeUnavailable?: boolean;
  /** A stop board or step owns the restored view even when its parent route changes. */
  preserveRouteView?: boolean;
  routeEndpoints?: MapCoordinate[];
  attributionTop?: number;
  attributionLeft?: number;
  cameraPadding?: { top: number; right: number; bottom: number; left: number };
  markers?: MapMarker[];
  selectedMarkerId?: string;
  route?: MapRoute | null;
  coverageBounds?: [west: number, south: number, east: number, north: number];
  userLocation?: MapCoordinate | null;
  /** Undefined fits planning routes; false leaves an active journey camera under user control. */
  followLocation?: boolean;
  onPressMarker?: (id: string, point: MapScreenPoint) => void;
  /** While choosing an endpoint, keep the exact point if no suitable POI was hit. */
  onMapPress?: (coordinate: MapCoordinate, point: MapScreenPoint) => void;
  onDropPin?: (coordinate: MapCoordinate, point: MapScreenPoint) => void;
  onPressPlace?: (place: Place, point: MapScreenPoint) => void;
  /** Ignore a delayed native hit test after switching tasks or query. */
  selectionKey?: string;
  /**
   * Frame these bounds once per key, with the current camera padding (submitted search results).
   * A user pan consumes a pending frame; `ready` false defers it until results settle.
   */
  resultFrame?: { key: string; bounds: [west: number, south: number, east: number, north: number] | null; ready: boolean; maxZoom?: number };
  /** Every settled camera change, user-driven or programmatic: the centre and zoom now shown. */
  onViewChanged?: (center: MapCoordinate, zoom: number) => void;
  /** Called as a gesture begins, before an asynchronous response can take over the camera. */
  onGestureStart?: () => void;
  /** A user-driven camera change: the new centre and zoom. */
  onRegionChanged?: (center: MapCoordinate, zoom: number) => void;
  /** The optional layers the user switched on. Hidden during guidance. */
  overlays?: MapOverlays | null;
  /** A tap on a layer object. Absent while another task owns map taps. */
  onPressOverlay?: (source: OverlaySource, id: string, coordinate: MapCoordinate, point: MapScreenPoint) => void;
  /**
   * Active road guidance: the app-controlled first-person camera and puck. While present, the map
   * never runs its own following, padding re-centre or route fit, and a gesture enters free at once.
   */
  guidance?: GuidanceMapState | null;
}
