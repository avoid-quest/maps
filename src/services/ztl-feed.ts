import { BOUNDS } from './surveillance-build';
import { xmlAttributes } from './xml';

/**
 * The City of Turin's open access-control feed, published by 5T under IODL 2.0: the camera gates of
 * a limited-traffic zone and its weekday hours. The same reader builds the bundled copy
 * (scripts/ztl-feed.ts) and the copy the phone refreshes. The feed states when it was generated and
 * until when it claims to be valid; both are kept, because a fresh download of an old file is still old.
 */
export const ZTL_FEED_PATH = '/get_access_control';
export type GateRow = [id: string, name: string, x: number, y: number, heading: number | null];
export interface ZtlFeedZone {
  id: string; name: string;
  /** Weekday hours during which the source says access is controlled, as HH:MM. */
  weekday: [start: string, end: string] | null;
  gates: GateRow[];
}
export interface ZtlFeedPackage {
  schemaVersion: 1; source: string; license: string; attribution: string;
  /** Day the source says it produced the file. */
  generatedAt: string | null;
  /** Last day of the validity the source declares. */
  validUntil: string | null;
  retrievedAt: string;
  zones: ZtlFeedZone[];
}

const MAX_BYTES = 256 * 1024;
const label = (value: string | undefined, limit: number) =>
  value !== undefined && value.trim() && value.length <= limit && !/[\u0000-\u001f\u007f-\u009f<>]/.test(value) ? value.replace(/\s+/g, ' ').trim() : null;
const day = (value: string | undefined) => value && /^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(Date.parse(value.slice(0, 10))) ? value.slice(0, 10) : null;
const clock = (value: string | undefined) => value && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value) ? value.slice(0, 5) : null;

/** Reads the feed. A file that is not this feed, or carries no usable gate, is refused whole. */
export function parseAccessControl(xml: string, retrievedAt: string): ZtlFeedPackage {
  if (typeof xml !== 'string' || xml.length > MAX_BYTES) throw new Error('Unreadable access-control feed');
  // Tags are bounded in length, so a garbled answer cannot make the attribute reader crawl.
  const root = /<access_control_info\b([^>]{0,1000})>/.exec(xml);
  if (!root) throw new Error('Unreadable access-control feed');
  const meta = xmlAttributes(root[1]!);
  const [west, south, east, north] = BOUNDS;
  const zones: ZtlFeedZone[] = [];
  for (const [, head, body] of xml.matchAll(/<ztl\b([^>]{0,600})>([\s\S]*?)<\/ztl>/g)) {
    const { id, name } = xmlAttributes(head!, 600);
    const zoneId = label(id, 16), zoneName = label(name, 80);
    if (!zoneId || !zoneName || zones.length >= 20) continue;
    const gates: GateRow[] = [];
    for (const [, tag] of body!.matchAll(/<gate\b([^>]{0,600}?)\/?>/g)) {
      const gate = xmlAttributes(tag!, 600);
      const gateId = label(gate.id, 16), gateName = label(gate.name, 80);
      const latitude = Number(gate.lat), longitude = Number(gate.lng), heading = Number(gate.heading);
      if (!gateId || !gateName || !(longitude >= west && longitude <= east && latitude >= south && latitude <= north) || gates.length >= 500
        || gates.some(other => other[0] === gateId)) continue;
      gates.push([gateId, gateName, Math.round(longitude * 1e6), Math.round(latitude * 1e6),
        gate.heading !== undefined && gate.heading !== '' && heading >= 0 && heading <= 360 ? Math.round(heading) % 360 : null]);
    }
    if (!gates.length) continue;
    const weekday = /<weekday\b([^>]{0,400}?)\/?>/.exec(body!);
    const hours = weekday ? xmlAttributes(weekday[1]!, 400) : undefined;
    const start = clock(hours?.start_time), end = clock(hours?.end_time);
    zones.push({ id: zoneId, name: zoneName, weekday: start && end && start < end ? [start, end] : null, gates });
  }
  if (!zones.length) throw new Error('Unreadable access-control feed');
  return {
    schemaVersion: 1,
    source: 'Citt\u00e0 di Torino / 5T open data (get_access_control)',
    license: 'IODL-2.0',
    attribution: 'Citt\u00e0 di Torino / 5T \u00b7 IODL 2.0',
    generatedAt: day(meta.generation_time), validUntil: day(meta.end_time), retrievedAt, zones,
  };
}

/** A refreshed feed replaces the copy in use only if it is no older and still describes the zones it described before. */
export function acceptableFeed(next: ZtlFeedPackage, previous: Pick<ZtlFeedPackage, 'zones' | 'generatedAt'>): boolean {
  if (next.schemaVersion !== 1) return false;
  if (previous.generatedAt && !(next.generatedAt && next.generatedAt >= previous.generatedAt)) return false;
  const gates = (feed: Pick<ZtlFeedPackage, 'zones'>) => feed.zones.reduce((sum, zone) => sum + zone.gates.length, 0);
  return previous.zones.every(zone => next.zones.some(other => other.id === zone.id)) && gates(next) >= Math.ceil(gates(previous) * 0.6);
}
