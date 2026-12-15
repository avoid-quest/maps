import type { MapMarker } from './MapCanvas.types';

// At street level keep even adjacent entrances. At smaller scales the
// remaining results are still directly selectable in the list.
const ALL_VISIBLE = 18;
const SPACING = 18;
const SELECTED_SPACING = 28;

/** Compute visibility once per list. Work from close-up to overview so
 * higher-ranked results keep their spots and zooming in only adds pins.
 * The native map applies these levels without sending camera frames to JS. */
export function markerZooms(markers: readonly MapMarker[], selected?: string) {
  if (markers.length <= 6 || markers.some(pin => pin.kind === 'origin' || pin.kind === 'boarding')) return;
  let points = markers.map(({ id, coordinate: [longitude, latitude] }, index) => {
    const radians = Math.min(85.051129, Math.max(-85.051129, latitude)) * Math.PI / 180;
    return {
      index, x: (longitude + 180) / 360, y: (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2,
      selected: id === selected,
    };
  });
  const result = markers.map(() => 0);
  const chosen = points.findIndex(p => p.selected);
  if (chosen > 0) points.unshift(...points.splice(chosen, 1));
  for (let zoom = ALL_VISIBLE - 1; zoom >= 0 && points.length > 1; zoom--) {
    // Limit comparisons to adjacent cells, including for large saved lists.
    const scale = 512 * 2 ** zoom;
    const size = scale / SELECTED_SPACING;
    const stride = Math.ceil(size) + 2;
    const cells = new Map<number, typeof points>();
    points = points.filter(point => {
      const col = Math.floor(point.x * size), row = Math.floor(point.y * size);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const neighbours = cells.get((row + dy) * stride + col + dx);
        if (!neighbours) continue;
        for (const other of neighbours) {
          const x = (point.x - other.x) * scale, y = (point.y - other.y) * scale;
          const clearance = other.selected ? SELECTED_SPACING : SPACING;
          if (x * x + y * y < clearance * clearance) {
            result[point.index] = zoom + 1;
            return false;
          }
        }
      }
      const key = row * stride + col;
      const group = cells.get(key);
      if (group) group.push(point);
      else cells.set(key, [point]);
      return true;
    });
  }
  return result;
}
