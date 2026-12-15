import type { Place } from '../../domain/types';

type Shareable = Pick<Place, 'name' | 'coordinate'>;

/** Coordinates of the selected place only. No origin, search term or tracking parameters. */
export function coordinateText({ coordinate }: Shareable) {
  return `${coordinate.latitude.toFixed(6)}, ${coordinate.longitude.toFixed(6)}`;
}

export function openStreetMapUrl(place: Shareable) {
  const [lat, lon] = coordinateText(place).split(', ');
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=19/${lat}/${lon}`;
}

export function placeShareText(place: Shareable) {
  return [place.name.replace(/\s+/g, ' ').trim(), coordinateText(place), openStreetMapUrl(place)].filter(Boolean).join('\n');
}
