import type { Coordinate, Place } from '../domain/types';
import { providerUrl } from './endpoints';
import { fetchResponse, isOffline } from './network';
import { BOUNDS } from './surveillance-build';
import { decodeUtf8 } from './utf8';

/**
 * Free spaces in Turin's monitored car parks, from the City's open feed published by 5T (IODL 2.0).
 * One small request, the same for every user: the source learns an address and a time, nothing
 * about where the user is. It is made only for the Parcheggi layer or an open car park, never more
 * than once a minute, and on its own only every five minutes, which is how often the source measures.
 */
export const PARKING_PATH = '/get_pk';
export const PARKING_REFRESH_MS = 5 * 60_000;
export const PARKING_SOURCE = 'Città di Torino / 5T';
export const PARKING_SOURCE_URL = 'https://www.muoversiatorino.it/it/open-data/';
/** A count this old is no longer drawn as a number on the map. */
export const PARKING_STALE_MS = 15 * 60_000;
/** The source caches an answer for a minute: asking sooner brings the same numbers. */
const MIN_INTERVAL_MS = 60_000;
const MAX_BYTES = 256 * 1024;

export interface ParkingLot {
  id: string; name: string; coordinate: Coordinate; total: number;
  /** Null when the source reports no measurement for the car park. */
  free: number | null;
}
export interface ParkingData {
  lots: ParkingLot[];
  /** End of the five minutes the source says it measured. */
  measuredAt: number | null;
  retrievedAt: number;
}
export interface ParkingSnapshot { data: ParkingData | null; loading: boolean; error: '' | 'offline' | 'failed' }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, key, value] of tag.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) found[key!] = value!.replace(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => ENTITIES[name]!);
  return found;
}
/** "D'AZEGLIO GALILEI" as "D'Azeglio Galilei": the source writes names in capitals. */
const titled = (name: string) => name.toLowerCase().replace(/(^|[\s'’.-])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
const whole = (value: string | undefined, maximum: number) => value !== undefined && /^\d{1,6}$/.test(value) && Number(value) <= maximum ? Number(value) : null;

/** Reads the feed. A file that is not this feed, or lists no car park in the Turin area, is refused whole. */
export function parseParking(xml: string, retrievedAt: number): ParkingData {
  if (typeof xml !== 'string' || xml.length > MAX_BYTES) throw new Error('Unreadable parking feed');
  // Tags are bounded in length, so a garbled answer cannot make the attribute reader crawl.
  const root = /<traffic_data\b([^>]{0,1000})>/.exec(xml);
  if (!root) throw new Error('Unreadable parking feed');
  const measured = Date.parse(attributes(root[1]!).end_time ?? '');
  const [west, south, east, north] = BOUNDS;
  const lots: ParkingLot[] = [];
  for (const [, tag] of xml.matchAll(/<PK_data\b([^>]{0,600}?)\/?>/g)) {
    const item = attributes(tag!);
    const latitude = Number(item.lat), longitude = Number(item.lng), total = whole(item.Total, 20_000), free = whole(item.Free, 20_000);
    const name = item.Name?.replace(/\s+/g, ' ').trim() ?? '';
    if (!/^\d{1,6}$/.test(item.ID ?? '') || !name || name.length > 60 || /[\u0000-\u001f\u007f-\u009f<>]/.test(name) || !total
      || !(longitude >= west && longitude <= east && latitude >= south && latitude <= north) || lots.length >= 500 || lots.some(lot => lot.id === item.ID)) continue;
    // A count is kept only when the source marks the car park as measured and the count fits it.
    lots.push({ id: item.ID!, name: titled(name), coordinate: { latitude, longitude }, total, free: item.status === '1' && free !== null && free <= total ? free : null });
  }
  if (!lots.length) throw new Error('Unreadable parking feed');
  return { lots, measuredAt: Number.isFinite(measured) && measured <= retrievedAt + 600_000 ? measured : null, retrievedAt };
}

export function createParking(now: () => number = Date.now) {
  let snapshot: ParkingSnapshot = { data: null, loading: false, error: '' };
  let flight: { promise: Promise<void>; controller: AbortController } | undefined;
  /** When the source last answered, with numbers or with an error. */
  let answeredAt = -Infinity;
  const listeners = new Set<() => void>();
  function update(next: Partial<ParkingSnapshot>) {
    snapshot = { ...snapshot, ...next };
    listeners.forEach(listener => listener());
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    /**
     * Asks the source, unless it answered under a minute ago: an error from it is not asked about
     * again sooner either. Without a connection nothing reached it, so the next try is free.
     * A failure keeps the last numbers.
     */
    refresh(): Promise<void> {
      if (flight) return flight.promise;
      if (now() - answeredAt < MIN_INTERVAL_MS) return Promise.resolve();
      const controller = new AbortController();
      update({ loading: true });
      const promise = (async () => {
        try {
          const response = await fetchResponse(providerUrl('torino5t', PARKING_PATH), { signal: controller.signal });
          answeredAt = now();
          update({ data: parseParking(decodeUtf8(await response.arrayBuffer()), now()), loading: false, error: '' });
        } catch (error) {
          // Leaving the app is not a failure: the next look asks again.
          if (controller.signal.aborted) update({ loading: false });
          else {
            if (!isOffline(error)) answeredAt = now();
            update({ loading: false, error: isOffline(error) ? 'offline' : 'failed' });
          }
        } finally { flight = undefined; }
      })();
      flight = { promise, controller };
      return promise;
    },
    /** Stops a request under way: the app left the foreground. */
    cancel() { flight?.controller.abort(); },
  };
}
export const parking = createParking();

const PLACE_ID = /^parking:5t:(\d{1,6})$/;
export const isParkingPlace = (place: Pick<Place, 'id'>) => PLACE_ID.test(place.id);
/** A car park as an ordinary place: it can be routed to and saved. Its free spaces are read live, never stored. */
export function parkingPlace(lot: ParkingLot): Place {
  return {
    id: `parking:5t:${lot.id}`, name: `Parcheggio ${lot.name}`, coordinate: { ...lot.coordinate }, category: 'parking', kind: 'place',
    source: PARKING_SOURCE, attributions: [`${PARKING_SOURCE} · IODL 2.0`],
  };
}
export function parkingLot(placeId: string, data: ParkingData | null): ParkingLot | null {
  const id = PLACE_ID.exec(placeId)?.[1];
  return id ? data?.lots.find(lot => lot.id === id) ?? null : null;
}
