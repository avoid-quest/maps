import type { Feature, Geometry, Position } from 'geojson';
import type { Coordinate, Place, Stop } from '../../domain/types';
import { distanceMeters, normalize, validCoordinate } from '../../services/geo';
import { stopTitle } from '../../services/transit-search';
import { poiCategoryLabels } from '../../theme/brand-basemap';
import type { MapCoordinate } from './MapCanvas.types';
import { toCoordinate } from './coordinates';

/** Query only visible dots and labels. Do not select invisible roads or building polygons. */
export const MAP_LABEL_LAYERS = [
  'poi_r1', 'poi_r7', 'poi_r20', 'poi_transit',
  'avoid_poi_dot_r1', 'avoid_poi_dot_r7', 'avoid_poi_dot_r20',
  'avoid_transit_stop_ring', 'avoid_station_ring', 'avoid_station_label',
  'label_other', 'label_village', 'label_town', 'label_city', 'label_city_capital', 'airport',
  'highway-name-path', 'highway-name-minor', 'highway-name-major',
];

const areas = new Set(['city', 'town', 'village', 'hamlet', 'suburb', 'quarter', 'neighbourhood', 'locality', 'borough']);
const credit = 'OpenFreeMap © OpenMapTiles · Dati © OpenStreetMap contributors';
type RenderedFeature = Pick<Feature<Geometry>, 'properties' | 'geometry'>;
const label = (value: unknown, length = 150) => {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length <= length ? text : '';
};

function pointOf([longitude, latitude]: Position): Coordinate | null {
  const point = { longitude: longitude!, latitude: latitude! };
  return validCoordinate(point) ? point : null;
}

/** A hit box can touch several symbols. Layer order alone selects the wrong one in busy streets. */
function nearest<T>(features: readonly RenderedFeature[], at: MapCoordinate, project: (props: Record<string, unknown>, point: Coordinate) => T | null) {
  let nearest: T | null = null;
  let distance = Infinity;
  for (const { geometry, properties } of features) {
    if (geometry?.type !== 'Point' || !properties) continue;
    const coordinate = pointOf(geometry.coordinates);
    if (!coordinate) continue;
    const meters = distanceMeters(toCoordinate(at), coordinate);
    if (meters >= distance) continue;
    const item = project(properties, coordinate);
    if (item !== null) { nearest = item; distance = meters; }
  }
  return nearest;
}

export function markerHit(features: readonly RenderedFeature[], at: MapCoordinate) {
  return nearest(features, at, properties => typeof properties.id === 'string' ? properties.id : null);
}

/** Tile IDs are not necessarily OSM node IDs. Do not construct links or business metadata from them. */
export function renderedPlace(features: readonly RenderedFeature[], at: MapCoordinate): Place | null {
  return nearest<Place>(features, at, (properties, coordinate) => {
    const category = label(properties.subclass, 60) || label(properties.class, 60);
    const title = label(properties['name:it']) || label(properties.name);
    // The style also draws a small set of amenities with just an Italian
    // category. Make those dots actionable without manufacturing a business.
    const name = title || (Object.hasOwn(poiCategoryLabels, category) ? poiCategoryLabels[category] : '');
    if (!name) return null;
    const { latitude, longitude } = coordinate;
    return {
      id: `map:${latitude.toFixed(5)},${longitude.toFixed(5)}:${name}`,
      name, category, coordinate, source: 'OpenFreeMap',
      ...(areas.has(category) ? { kind: 'area' } : {}),
      ...(!title ? { amenity: { unnamed: true } } : {}),
      attributions: [credit],
    };
  });
}

/**
 * A street label can span several blocks. Project the tap onto the closest
 * segment of its displayed line, never a remote endpoint or a street centroid.
 * The tap is local, so a tangent plane at its latitude is enough.
 */
function streetAt(features: readonly RenderedFeature[], at: MapCoordinate): Place | null {
  const [x, y] = at;
  const scale = Math.cos(y * Math.PI / 180);
  let best: Place | null = null;
  let distance = 120; // Reject far-away or malformed tile fragments.
  for (const { geometry, properties } of features) {
    const name = label(properties?.['name:it']) || label(properties?.name);
    if (!name || !properties || !geometry) continue;
    const lines = geometry.type === 'LineString' ? [geometry.coordinates]
      : geometry.type === 'MultiLineString' ? geometry.coordinates : [];
    for (const line of lines) {
      for (let i = 1; i < line.length; i++) {
        const a = pointOf(line[i - 1]!), b = pointOf(line[i]!);
        if (!a || !b || Math.abs(b.longitude - a.longitude) > 180) continue;
        const u = (b.longitude - a.longitude) * scale, v = b.latitude - a.latitude;
        if (!u && !v) continue;
        const t = Math.min(1, Math.max(0, ((x - a.longitude) * scale * u + (y - a.latitude) * v) / (u * u + v * v)));
        const coordinate = { latitude: a.latitude + t * v, longitude: a.longitude + t * (b.longitude - a.longitude) };
        const meters = distanceMeters(toCoordinate(at), coordinate);
        if (meters >= distance) continue;
        distance = meters;
        best = {
          id: `map:street:${coordinate.latitude.toFixed(5)},${coordinate.longitude.toFixed(5)}:${name}`,
          name, coordinate, kind: 'street', category: 'road', source: 'OpenFreeMap', attributions: [credit],
        };
      }
    }
  }
  return best;
}

/** A point or stop on a named road always comes before its street label. */
export function renderedLabel(features: readonly RenderedFeature[], at: MapCoordinate) {
  return renderedPlace(features, at) ?? streetAt(features, at);
}

/** Endpoint taps can pick a visible business or platform. A city label
 * can be kilometres from its centre, and a road can span many blocks.
 * In those cases preserve the point the user chose. */
export function endpointLabel(features: readonly RenderedFeature[], at: MapCoordinate) {
  const place = renderedPlace(features, at);
  return place && place.kind !== 'area' && distanceMeters(toCoordinate(at), place.coordinate) <= 100 ? place : null;
}

/** The native style or surface can disappear during a hit test. In the
 * picker an empty tap still means an exact coordinate, unless superseded. */
export async function resolveMapTap(
  lookup: () => Promise<Place | null>, current: () => boolean,
  select: (place: Place) => void, pickPoint?: () => void,
) {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let place: Place | null = null;
  try {
    const hit = lookup();
    place = await (pickPoint ? Promise.race([hit, new Promise<null>(resolve => {
      timeout = setTimeout(() => resolve(null), 250);
    })]) : hit);
  } catch { /* A style switch can invalidate queryRenderedFeatures. */ }
  finally { if (timeout !== undefined) clearTimeout(timeout); }
  if (!current()) return;
  if (place) select(place);
  else pickPoint?.();
}

export function stopLabel(place: Place) {
  return ['bus_stop', 'tram_stop', 'bus_station', 'platform', 'subway'].includes(place.category ?? '');
}

export function boardingLabel(place: Place) {
  return stopLabel(place) || ['station', 'halt', 'subway_entrance'].includes(place.category ?? '');
}

// Keep the terminus distinct from the ordinary stop with the same base name.
const stopKey = (name: string) => normalize(name).replace(/^metro /, '').replace(/ capolinea$/, ' cap');

/** Never silently pick one side of the street when two same-name stops could match. */
export function matchingStop(place: Place, stops: readonly Stop[]): Stop | null {
  if (!stopLabel(place)) return null;
  const name = stopKey(place.name);
  if (!name) return null;
  const matching = stops.filter(stop => stop.lines.length && stopKey(stopTitle(stop)) === name && distanceMeters(stop.coordinate, place.coordinate) <= 16);
  return matching.length === 1 ? matching[0]! : null;
}
