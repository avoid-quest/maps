import type { NavigationSnapshot } from '../../domain/navigation';
import type { Coordinate, Place } from '../../domain/types';
import { validCoordinate } from '../../services/geo';
import { toMapCoordinate } from '../map/coordinates';
import type { MapMarker } from '../map/MapCanvas.types';
import { distanceMeters } from './route-measure';

/** A resumed session might have no matching planner behind it. */
export function destinationName(snapshot: NavigationSnapshot, place?: Place) {
  const point = snapshot.destination;
  return point && place && point.latitude === place.coordinate.latitude && point.longitude === place.coordinate.longitude
    ? place.name : undefined;
}

function destinationView(destination: Coordinate, other: Coordinate, markRoadEnd: boolean) {
  const marker: MapMarker = {
    id: 'arrival:destination', coordinate: toMapCoordinate(destination), kind: 'place', label: 'Destinazione',
  };
  const markers: MapMarker[] = [marker];
  if (markRoadEnd) {
    markers.push({ id: 'arrival:end', coordinate: toMapCoordinate(other), kind: 'origin', label: 'Fine percorso' });
  }
  const pad = 0.00055;
  const bounds: [number, number, number, number] = [
    Math.min(destination.longitude, other.longitude) - pad, Math.min(destination.latitude, other.latitude) - pad,
    Math.max(destination.longitude, other.longitude) + pad, Math.max(destination.latitude, other.latitude) + pad,
  ];
  return { destination, markers, selected: marker.id, bounds };
}

/** An arrival is a destination, never a new assertion about the user's position. */
export function arrivalMap({ status, destination, routeEnd, destinationDistanceMeters }: NavigationSnapshot) {
  if (status !== 'arrived' || !destination || !validCoordinate(destination)) return null;
  const end = routeEnd && validCoordinate(routeEnd) && (destinationDistanceMeters ?? 0) > 30 ? routeEnd : destination;
  return destinationView(destination, end, end !== destination);
}

/** Use only the active road session. A planner behind it can contain another
 * destination, a manual departure or a preview calculated before Start. */
export function roadEndpoints({ sessionId, status, mode, destination, route, location }: NavigationSnapshot) {
  if (!sessionId || status === 'idle' || status === 'stopped' || status === 'arrived'
    || (mode !== 'walk' && mode !== 'bicycle' && mode !== 'car')
    || !destination || !validCoordinate(destination)) return null;
  const end = route?.geometry.at(-1);
  if (end && validCoordinate(end)) return destinationView(destination, end, distanceMeters(end, destination) > 30);
  // Until a route exists, the position is already shown by the live or retained puck.
  return destinationView(destination, location && validCoordinate(location) ? location : destination, false);
}
