import type { Coordinate, Place, SearchResult } from '../../domain/types';
import { distanceMeters } from '../../services/geo';
import type { PinNames } from '../../services/pin-names';

/** Match partial words and accents without converting non-Latin names
 * into an empty string. Never append, replace or complete the query. */
const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[\s\u200B-\u200F.,;:!?'"’/()_-]+/g, ' ').trim();

export function namedPins(text: string, names?: PinNames | null) {
  const exact: string[] = [], prefix: string[] = [];
  const query = fold(text);
  let local = names === null;
  if (query && names) {
    for (const [id, name] of names) {
      const key = fold(name);
      if (!key) continue;
      if (key === query) exact.push(id);
      else if ((' ' + key).includes(' ' + query)) prefix.push(id);
      // An added city, for example, must not upload the saved name.
      else if ((' ' + query + ' ').includes(' ' + key + ' ')) local = true;
    }
  }
  return { ids: [...exact, ...prefix], local: local || !!exact.length || !!prefix.length };
}

/** The UI looks up the personal name separately. The selected object
 * continues to have its generic name for sharing, planning and recovery. */
export function withNamedPins(result: SearchResult, ids: readonly string[], saved: readonly Place[], center: Coordinate) {
  if (!ids.length || !saved.length) return result;
  const pins: Place[] = [];
  for (const id of ids) {
    const place = saved.find(item => item.id === id);
    if (!place) continue;
    const meters = distanceMeters(center, place.coordinate);
    if (result.coverage.radiusMeters !== null && meters > result.coverage.radiusMeters) continue;
    pins.push({ ...place, distanceMeters: meters });
    if (pins.length === 3) break;
  }
  if (!pins.length) return result;
  const places = [...pins, ...result.places.filter(place => !pins.some(pin => pin.id === place.id))];
  return { ...result, places: places.slice(0, result.resultLimit), truncated: result.truncated || places.length > result.resultLimit };
}
