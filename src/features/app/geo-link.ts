import type { Coordinate } from '../../domain/types';
import { pinQuery } from '../../services/coordinate-query';

export type GeoLink = { point: Coordinate } | { query: string; center?: Coordinate };

const pair = /^([+-]?\d{1,3}(?:\.\d+)?),\s*([+-]?\d{1,3}(?:\.\d+)?)$/;
const readPoint = (value: string) => pair.test(value) ? pinQuery(value)?.coordinate : undefined;

/** Android's geo: forms only. Never pass a URI, label, unknown parameter or partial pin to search. */
export function geoLink(uri: string): GeoLink | undefined {
  if (uri.length > 1024 || !uri.startsWith('geo:') || /[#\r\n]/.test(uri)) return;
  const [base, params, extra] = uri.slice(4).split('?');
  const center = readPoint(base!);
  if (!center || extra !== undefined) return;
  if (params === undefined) return { point: center };
  let target: string | undefined;
  let zoom = false;
  for (const entry of params.split('&')) {
    if (!zoom && /^z=\d{1,2}(?:\.\d+)?$/.test(entry)) zoom = true;
    else if (target === undefined && entry.startsWith('q=')) target = entry.slice(2);
    else return;
  }
  if (target === undefined) return { point: center };
  let query: string;
  try { query = decodeURIComponent(target.replace(/\+/g, ' ')); }
  catch { return; }
  if (/[\r\n\t]/.test(query)) return;
  query = query.trim();
  const point = readPoint(query.replace(/\s*\([^()]*\)$/, ''));
  if (point) return { point };

  // A name or civic address is an editable local search. Reject embedded URLs,
  // encoded parameters, control characters, ambiguous coordinates and broken escape sequences.
  if (!query || query.length > 160 || /^[+-]?[\d.]+\s*,\s*[+-]?\d/.test(query) ||
      !/^[a-zÀ-ÖØ-öø-ÿ0-9 ,.'’/()°-]+$/i.test(query) ||
      !/[a-zÀ-ÖØ-öø-ÿ]/i.test(query) || /\/\/|[a-z0-9-]+\.[a-z]{2,}\b/i.test(query) || pinQuery(query)) return;
  return center.latitude || center.longitude ? { query, center } : { query };
}
