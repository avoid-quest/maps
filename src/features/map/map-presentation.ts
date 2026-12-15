import type { LineString, MultiLineString } from 'geojson';
import type { Coordinate, Place } from '../../domain/types';
import { distanceMeters } from '../../services/geo';
import type { MapCanvasProps, MapScreenPoint } from './MapCanvas.types';

/**
 * Android ignores imperative camera stops until it attaches the camera to
 * the loaded style. Apply the latest request once at that point. A gesture
 * during startup can cancel that request, never a later explicit choice.
 */
export function createInitialView() {
  let pending = true;
  let cancelled: number | undefined;
  return {
    get pending() { return pending; },
    userMoved(revision = 0) { if (pending) cancelled = revision; },
    claim(revision = 0) {
      if (!pending) return 'animate';
      pending = false;
      return cancelled === revision ? 'skip' : 'jump';
    },
  };
}

/** A deliberate pan of about a thumb's width, from street to city scale. */
export function leftSearchArea(center: Coordinate, searched: Coordinate, zoom: number): boolean {
  const metresPerPoint = 40_075_016 * Math.cos(center.latitude * Math.PI / 180) / (512 * 2 ** zoom);
  return distanceMeters(center, searched) > Math.max(35, Math.min(300, metresPerPoint * 64));
}

const PIN_LABEL_SPACE = 36;

/** Camera padding describes visible map space, never the height of a side sheet. */
export function mapCameraPadding({ width, height, sheetHeight, panelVisible, navigating, fontScale = 1, searchBar = true, originAbove = false }: {
  width: number; height: number; sheetHeight: number; panelVisible: boolean; navigating: boolean; fontScale?: number; searchBar?: boolean;
  originAbove?: boolean;
}) {
  // In a compact planner the map can be only 160 dp tall. Controls sit
  // in the corners, so trade their centre-row clearance for room above
  // the sheet, where the endpoint marker and its label must both fit.
  const compactTop = Math.min(56, Math.max(12, height - sheetHeight - 164));
  const top = navigating ? Math.min(height * 0.3, 104 * Math.min(fontScale, 1.5)) + 28 : searchBar ? 112
    : panelVisible && width < 850 ? compactTop : 56;
  if (navigating && width >= 650 && height < 500) return { top, right: 352, bottom: 32, left: 32 };
  const bottom = navigating ? Math.min(height * 0.46, 176 * Math.min(fontScale, 1.5)) + 28
    : panelVisible && width < 850 ? sheetHeight + (searchBar ? 24 : PIN_LABEL_SPACE) : 96;
  // Even the shortest planner needs a strip for both labels. Reserving 120 dp
  // for the line itself would put the destination underneath the sheet.
  const compact = panelVisible && !searchBar && !navigating && width < 850;
  const minimum = compact ? 64 : 120;
  const inset = Math.max(32, Math.min(bottom, height - top - minimum));
  // At 320 × 568 the lower name can use the space above the pin instead.
  // Keep the 10 dp fit margin and at least 8 dp between it and the sheet.
  const reduced = originAbove && compact ? Math.min(inset, Math.max(sheetHeight + 8, height - top - 84)) : inset;
  return { top, right: 32, bottom: reduced, left: width >= 850 && panelVisible && !navigating ? 442 : 32 };
}

/** The map picker temporarily uncovers the planner. Check its returning
 * half height, including the 8 dp inset and room for the label below a pin. */
export function plannerCoversPoint([x, y]: MapScreenPoint, height: number,
  padding: NonNullable<MapCanvasProps['cameraPadding']>, halfHeight?: number) {
  if (padding.left > padding.right && x >= padding.left) return false; // beside a side sheet
  const covered = halfHeight === undefined ? padding.bottom : halfHeight + 8 + PIN_LABEL_SPACE;
  return y > height - covered;
}

type PlanView = Pick<MapCanvasProps, 'routeFitKey' | 'route' | 'routeEndpoints' | 'routeUnavailable' | 'preserveRouteView' | 'cameraPadding' | 'cameraRevision'>;

/**
 * Resizing the sheet fits an overview into the remaining map, but leaves a
 * manually explored view alone. A gesture consumes even a pending fit. A
 * step or stop borrows the map until Back restores the planner's view.
 */
export function createRouteFraming() {
  let key: string | undefined;
  let mode: 'pending' | 'overview' | 'free' = 'pending';
  let inspecting = false;
  let revision: number | undefined;
  let viewport: string | undefined;
  return {
    userMoved(next: string | undefined) {
      if (key === next && inspecting) return;
      key = next;
      mode = 'free';
    },
    frame(view: PlanView, size: { width: number; height: number }) {
      const { routeFitKey, cameraRevision, preserveRouteView, route, routeEndpoints } = view;
      if (key !== routeFitKey) {
        key = routeFitKey;
        mode = preserveRouteView ? 'free' : 'pending';
      } else if (!inspecting && !preserveRouteView && revision !== cameraRevision) {
        // A separate command, e.g. Locate, owns the view now.
        mode = 'free';
      }
      inspecting = !!preserveRouteView;
      revision = cameraRevision;
      if (!key || inspecting || mode === 'free' || !size.width || !size.height) return null;
      const hasLine = !!route?.coordinates.length;
      // When no route could be drawn, still show how the chosen pins relate.
      // A retry can fit the actual route once if the user hasn't intervened.
      if (!hasLine && (!view.routeUnavailable || !routeEndpoints || routeEndpoints.length < 2)) return null;
      const padding = view.cameraPadding ?? { top: 50, right: 50, bottom: 50, left: 50 };
      const next = [size.width, size.height, padding.top, padding.right, padding.bottom, padding.left, hasLine].join(':');
      if (mode === 'overview' && viewport === next) return null;
      const bounds = routeBounds(route, routeEndpoints);
      if (!bounds) return null;
      mode = 'overview';
      viewport = next;
      return planningCamera(bounds, size, padding);
    },
  };
}

type Bounds = [west: number, south: number, east: number, north: number];
const RESULT_FRAME_LIMIT = 10;
const RESULT_FRAME_RADIUS_METERS = 2500;
const MIN_SPAN_DEGREES = 0.004;

/**
 * The first result must be on the map, even when it is a better match in another city.
 * Group nearby siblings, without fitting incidental results from other municipalities.
 */
export function resultFrameBounds(points: readonly { latitude: number; longitude: number }[], center: { latitude: number; longitude: number }): Bounds | null {
  const first = points[0];
  if (!first) return null;
  const anchor = distanceMeters(first, center) <= RESULT_FRAME_RADIUS_METERS ? center : first;
  const framed = points.slice(0, RESULT_FRAME_LIMIT).filter(point => distanceMeters(point, anchor) <= RESULT_FRAME_RADIUS_METERS);
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const point of framed) {
    west = Math.min(west, point.longitude); east = Math.max(east, point.longitude);
    south = Math.min(south, point.latitude); north = Math.max(north, point.latitude);
  }
  const padLongitude = Math.max(0, (MIN_SPAN_DEGREES - (east - west)) / 2);
  const padLatitude = Math.max(0, (MIN_SPAN_DEGREES - (north - south)) / 2);
  return [west - padLongitude, south - padLatitude, east + padLongitude, north + padLatitude];
}

/** Closest zoom a result frame may reach: streets and labels stay readable around one or near-identical results. */
export const RESULT_MAX_ZOOM = 17;

/** A named square, street, address or area answers a specific "where". */
export function placeResultFrame(places: readonly Place[], center: Coordinate) {
  const first = places[0];
  const square = first?.category === 'square' || (first?.category === 'attraction' && /^piazz(?:a|etta|ale) /i.test(first.name));
  if (first && (square || first.kind === 'area' || first.kind === 'address' || first.kind === 'street' || first.id.startsWith('point:'))) {
    const { longitude: x, latitude: y } = first.coordinate;
    const bounds: Bounds = [x, y, x, y];
    return { bounds, maxZoom: selectionZoom(first, first.kind === 'street' ? 15 : 16) };
  }
  return { bounds: resultFrameBounds(places.map(place => place.coordinate), center), maxZoom: RESULT_MAX_ZOOM };
}
const MIN_FIT_PIXELS = 96;
const mercatorY = (latitude: number) => Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360));
const latitudeOf = (y: number) => (360 / Math.PI) * Math.atan(Math.exp(y)) - 90;

/**
 * The camera that fits `bounds` inside the padded viewport (MapLibre 512 px tiles), capped at
 * `maxZoom`. The fitted area never shrinks below a minimum, so a sheet or keyboard padding larger
 * than the map cannot drive the zoom to the maximum.
 */
export function frameCamera(bounds: Bounds, size: { width: number; height: number }, padding: { top?: number; right?: number; bottom?: number; left?: number } = {}, maxZoom = RESULT_MAX_ZOOM, minHeight = MIN_FIT_PIXELS): { center: [number, number]; zoom: number } {
  const [west, south, east, north] = bounds;
  const width = Math.max(MIN_FIT_PIXELS, size.width - (padding.left ?? 0) - (padding.right ?? 0));
  const height = Math.max(minHeight, size.height - (padding.top ?? 0) - (padding.bottom ?? 0));
  const spanX = Math.max(1e-9, (east - west) / 360);
  const spanY = Math.max(1e-9, (mercatorY(north) - mercatorY(south)) / (2 * Math.PI));
  const zoom = Math.min(maxZoom, Math.log2(Math.min(width / (spanX * 512), height / (spanY * 512))));
  return { center: [(west + east) / 2, latitudeOf((mercatorY(north) + mercatorY(south)) / 2)], zoom: Math.max(0, zoom) };
}

/**
 * One-shot framing for keys that only grow (submitted searches). Unlike route framing, an absent key
 * does not reset it: leaving and returning to a search the user already framed (or panned) never
 * moves the camera again.
 */
export function createOnceFraming() {
  const consumed = new Set<string>();
  return {
    userMoved(key: string | undefined) { if (key) consumed.add(key); },
    claim(key: string | undefined, ready: boolean) {
      if (!key || !ready || consumed.has(key)) return false;
      consumed.add(key);
      return true;
    },
  };
}

/** A journey can have disjoint traces. Compute their extent without spreading a large route onto the stack. */
export function routeBounds(geometry: LineString | MultiLineString | null | undefined, endpoints: readonly [number, number][] = []): Bounds | null {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  const lines = !geometry ? [] : geometry.type === 'LineString' ? [geometry.coordinates] : geometry.coordinates;
  for (const line of [...lines, endpoints]) {
    for (const [x, y] of line) {
      if (x === undefined || y === undefined || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      west = Math.min(west, x); south = Math.min(south, y);
      east = Math.max(east, x); north = Math.max(north, y);
    }
  }
  return Number.isFinite(west) ? [west, south, east, north] : null;
}

/** Frame a city as a city. Inspecting a point while walking should not zoom out to the neighbourhood. */
export function selectionZoom(place: Pick<Place, 'kind' | 'category'>, currentZoom: number) {
  if (place.kind === 'area') {
    switch (place.category) {
      case 'country': return 5;
      case 'region': case 'state': return 8;
      case 'city': case 'administrative': return 11.5;
      case 'town': case 'village': return 13;
      default: return 14;
    }
  }
  if (place.kind === 'street') return Math.max(15, currentZoom);
  return Math.max(15.75, Math.min(18, currentZoom));
}

/** Include the actual pins even when the provider snapped a route to a road away from them. */
export function planningCamera(bounds: Bounds, size: { width: number; height: number }, padding: { top: number; right: number; bottom: number; left: number }) {
  // The regular 32 dp edge padding alone puts east–west endpoints behind
  // Locate or the map credits. Include room for their rings and the
  // adjacent boarding labels, including on an overview with only two pins.
  const side = 54;
  const inset = { top: padding.top + 10, bottom: padding.bottom + 10, left: padding.left + side, right: padding.right + side };
  // The fit uses a north-up Mercator rectangle. Carry that pose into the
  // command or a previously rotated/tilted view can crop both endpoints.
  return { ...frameCamera(bounds, size, inset, 17, 48), bearing: 0, pitch: 0 };
}
