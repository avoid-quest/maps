import type { Coordinate, Place } from '../domain/types';
import { validCoordinate } from './geo';

export const COORDINATE_SOURCE = 'Coordinate inserite';
export function pointAsPlace(coordinate: Coordinate, source = COORDINATE_SOURCE): Place {
  const lat = coordinate.latitude.toFixed(6);
  const lon = coordinate.longitude.toFixed(6);
  return {
    id: 'point:' + lat + ',' + lon, name: 'Punto sulla mappa',
    coordinate: { ...coordinate }, source, attributions: [],
  };
}

export type PinQuery = { coordinate: Coordinate; warning?: never } | { coordinate?: never; warning: string };
const incomplete = { warning: 'Inserisci latitudine e longitudine, per esempio 45.0703, 7.6869.' };
const unsupported = { warning: 'Incolla le coordinate del luogo al posto del collegamento.' };
const MAX_MAP_LATITUDE = 85.0511287798066; // Web Mercator tile pyramid
const pair = /^([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)$/;
const spaced = /^([+-]?\d+(?:[.,]\d+)?)(?:\s*;\s*|\s+)([+-]?\d+(?:[.,]\d+)?)$/;
const italian = /^([+-]?\d+,\d+)\s*,\s*([+-]?\d+,\d+)$/;
const cardinal = /^(\d+(?:[.,]\d+)?)(?:\s*°)?\s*([NS])(?:\s*[,;/])?\s*(\d+(?:[.,]\d+)?)(?:\s*°)?\s*([EW])$/i;
const leadingCardinal = /^([NS])\s*(\d+(?:[.,]\d+)?)(?:\s*°)?(?:\s*[,;])?\s*([EW])\s*(\d+(?:[.,]\d+)?)(?:\s*°)?$/i;
const labelled = /^(lat(?:itude|itudine)?|lon(?:gitude|gitudine)?|lng)\s*[:=]?\s*([+-]?\d+(?:[.,]\d+)?)(?:\s*[,;&])?\s*(lat(?:itude|itudine)?|lon(?:gitude|gitudine)?|lng)\s*[:=]?\s*([+-]?\d+(?:[.,]\d+)?)$/i;
const decimal = (n: string) => Number(n.replace(',', '.'));

function readPair(value: string): PinQuery {
  const leading = leadingCardinal.exec(value);
  if (leading) value = leading[2]! + leading[1]! + ' ' + leading[4]! + leading[3]!;
  const match = pair.exec(value) ?? spaced.exec(value) ?? italian.exec(value);
  let coordinate: Coordinate;
  if (match) coordinate = { latitude: decimal(match[1]!), longitude: decimal(match[2]!) };
  else {
    const compass = cardinal.exec(value);
    if (!compass) return incomplete;
    coordinate = {
      latitude: decimal(compass[1]!) * (/s/i.test(compass[2]!) ? -1 : 1),
      longitude: decimal(compass[3]!) * (/w/i.test(compass[4]!) ? -1 : 1),
    };
  }
  if (!validCoordinate(coordinate)) return { warning: 'Coordinate fuori intervallo. Latitudine da −90 a 90, longitudine da −180 a 180.' };
  if (Math.abs(coordinate.latitude) > MAX_MAP_LATITUDE) return { warning: 'Questo punto è troppo vicino ai poli per essere visualizzato sulla mappa.' };
  return { coordinate };
}

/** Only unwrap a single, complete pair. Never infer a destination from part of a route or DMS. */
function embeddedPin(text: string): PinQuery | undefined {
  const fields = labelled.exec(text);
  if (fields) {
    const latFirst = /^lat/i.test(fields[1]!);
    if (latFirst === /^lat/i.test(fields[3]!)) return incomplete;
    return readPair(latFirst ? fields[2]! + ';' + fields[4]! : fields[4]! + ';' + fields[2]!);
  }
  if (/\b(?:m?lat(?:itude|itudine)?|m?lon(?:gitude|gitudine)?|lng)\s*(?:[:=]|[+-]?\d+[.,]\d)/i.test(text)) return incomplete;
  const bare = text.replace(/^[@([]\s*/, '').replace(/\s*[)\]]$/, '');
  if (/^[+\d\s.,;°'′″"–NSEW-]+$/i.test(bare) && /[.,;°\s]|\d[ns]\d/i.test(bare) && /\d/.test(bare)) return readPair(bare);

  // Two fractional components or an explicit coordinate marker distinguish a pin from
  // "Via Po, 4, 10124 Torino", "Caffè 2.0" and the ordinal in "1° Maggio".
  const marked = /@\s*[+-]?\d|\d\s*°\s*(?:\d|[NSEW]\b|$)|\b[NS]\s*\d{1,3}(?:[.,°]|\s+\d)|\d\s*[′″]/i.test(text);
  const compass = /\d[.,]\d+\s*[NS]\b|\d\s*[NS](?:\s*[,;/])?\s*\d{1,3}\s*[EW]\b|\b[NS]\s*\d{1,3}\s*[EW]\s*\d/i.test(text);
  const wrapped = /[(\[]\s*[+-]?\d{1,3}\s*[,;]\s*[+-]?\d{1,3}\s*[)\]]/.test(text);
  const decimalPair = /\d+[.,]\d+(?:\s*[;,]|\s+)\s*[+-]?\d+[.,]\d+/.test(text);
  const partial = /\d\.\d{3,}|\d\.\d+\s*[,;]|\d\s*[,;]\s*[+-]?\d+\.\d/.test(text);
  if (!marked && !compass && !wrapped && !decimalPair && !partial) return;
  // Restrict the label to the outside of the numbers. If there are multiple pairs, a broken
  // decimal or an unsupported format, keep the input private and ask for an unambiguous pair.
  const candidate = /^(\D*?)([+-]?\d[\s\S]*\d)(\D*)$/.exec(text);
  if (!candidate) return incomplete;
  const [, before, numbers, after] = candidate;
  const prefix = before!.match(/\b[NS]\s*$/i)?.[0] ?? '';
  const suffix = after!.match(/^(?:\s*°)?\s*[EW]\b/i)?.[0] ?? '';
  if ((!prefix && /\w$/.test(before!)) || (!suffix && /^\w/.test(after!))) return incomplete;
  return readPair(prefix + numbers! + suffix);
}

/**
 * A coordinate, even a half-typed one, never belongs in a place-name request. Decode the geo:
 * intent and OpenStreetMap pin formats the app shares without opening or forwarding the link.
 * Unrecognised links can contain private parameters, so they also stay on this device.
 */
export function pinQuery(query: string): PinQuery | undefined {
  const text = query.trim().replace(/−/g, '-').replace(/º/g, '°');
  if (/^geo:/i.test(text)) {
    // A blank or incomplete q must not accidentally fall back to the geo:0,0 placeholder.
    const target = text.match(/[?&]q(?:=([^&#]*))?(?=[&#]|$)/i);
    if (!target) {
      if (text.includes('?') && !/\?z=\d+(?:\.\d+)?$/i.test(text)) return unsupported;
      return readPair(text.slice(4).split('?', 1)[0]!.trim());
    }
    if (!target[1]) return incomplete;
    try {
      return readPair(decodeURIComponent(target[1]).replace(/\(.*\)$/, '').trim());
    } catch { return incomplete; }
  }
  // The app's shared message has a name and a coordinate line before the actual map URL.
  const osm = text.match(/(?:https?:\/\/|^)(?:www\.)?openstreetmap\.org\/\S+/i)?.[0];
  if (osm) {
    const lat = osm.match(/[?&]mlat=([^&#]+)/i)?.[1];
    const lon = osm.match(/[?&]mlon=([^&#]+)/i)?.[1];
    return lat && lon ? readPair(lat + ',' + lon) : unsupported;
  }
  if (/:\/\/|www\.|\b(?:maps?|geo|https?|tel|mailto|intent|google\.navigation|comgooglemaps|waze|osm(?:and)?|openstreetmap|here-route|yandexmaps):/i.test(text)) return unsupported;
  if (/\b(?:[a-z\d-]+\.)+[a-z]{2,}[/?#]|\b[a-z][a-z\d.+-]*:(?:[?/#]|[a-z][\w.-]*=)|%(?:3a|2f|40|2c|3b)/i.test(text)) return unsupported;
  return embeddedPin(text);
}
