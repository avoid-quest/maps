/** Europe/Rome civil time for fixtures generated relative to "now". */
const ROME = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

/** Rome civil date (YYYY-MM-DD) and seconds since civil midnight. */
export function romeParts(ms: number): { date: string; seconds: number } {
  const parts = Object.fromEntries(ROME.formatToParts(new Date(ms)).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, seconds: Number(parts.hour) * 3600 + Number(parts.minute) * 60 + Number(parts.second) };
}

const utcDay = (date: string) => { const [y, m, d] = date.split('-').map(Number); return Date.UTC(y!, m! - 1, d!); };
function offsetMs(ms: number): number {
  const { date, seconds } = romeParts(ms);
  return utcDay(date) + seconds * 1000 - Math.floor(ms / 1000) * 1000;
}
/** Epoch ms of a Rome civil date and time (seconds since midnight, may exceed 24 h). */
export function romeEpoch(date: string, seconds: number): number {
  const naive = utcDay(date) + seconds * 1000;
  return naive - offsetMs(naive - offsetMs(naive));
}
export function addDays(date: string, days: number): string { return new Date(utcDay(date) + days * 86_400_000).toISOString().slice(0, 10); }
export const compactDate = (date: string) => date.replaceAll('-', '');
/** OTP's `serviceDay`: noon minus twelve hours, in epoch seconds (not midnight on DST change days). */
export function serviceDayStart(date: string): number { return Math.round((romeEpoch(date, 12 * 3600) - 12 * 3_600_000) / 1000); }
/** Seconds until the next service day starts: 23 or 25 h across daylight saving changes, otherwise 24 h. */
export function serviceDayLength(date: string): number { return serviceDayStart(addDays(date, 1)) - serviceDayStart(date); }
export const isoUtc = (ms: number) => new Date(Math.round(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
export const clock = (seconds: number) => [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60].map(part => String(part).padStart(2, '0')).join(':');

/** Small deterministic hash for stable trip IDs and delays. */
export function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 16777619);
  return value >>> 0;
}

export interface Coordinate { latitude: number; longitude: number }
export function distanceMeters(a: Coordinate, b: Coordinate): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad; const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function bearing(a: Coordinate, b: Coordinate): number {
  const rad = Math.PI / 180;
  const y = Math.sin((b.longitude - a.longitude) * rad) * Math.cos(b.latitude * rad);
  const x = Math.cos(a.latitude * rad) * Math.sin(b.latitude * rad) - Math.sin(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.cos((b.longitude - a.longitude) * rad);
  return Math.round((Math.atan2(y, x) / rad + 360) % 360) % 360;
}

/** Google polyline encoding (precision 5 for MATO, 6 for OSRM's navigation geometry). */
export function encodePolyline(points: readonly Coordinate[], precision: 5 | 6): string {
  const factor = 10 ** precision; let lat = 0; let lon = 0; let output = '';
  const encode = (value: number) => {
    let current = value < 0 ? ~(value << 1) : value << 1;
    while (current >= 0x20) { output += String.fromCharCode((0x20 | (current & 0x1f)) + 63); current >>= 5; }
    output += String.fromCharCode(current + 63);
  };
  for (const point of points) {
    const nextLat = Math.round(point.latitude * factor); const nextLon = Math.round(point.longitude * factor);
    encode(nextLat - lat); encode(nextLon - lon); lat = nextLat; lon = nextLon;
  }
  return output;
}
