import type { StopMode } from '../domain/types';
import { parseStop } from './mato-transit';

/**
 * MATO's whole stop list (`fetchStopList`): one request, the same for every user, so the source
 * learns an address and a time and nothing about where the user is. scripts/transit-stops.ts builds
 * the bundled copy with this code and the phone refreshes its own (src/services/data-updates.ts);
 * both keep the stops of every non-rail operator MATO lists.
 */
export type StopRow = [id: string, code: string, name: string, x: number, y: number, mode: StopMode | null, lines: string[]];
export interface StopListPackage {
  schemaVersion: 1; source: string;
  /** The day this copy was fetched: MATO states no date of its own. */
  retrievedAt: string;
  stops: StopRow[];
}
const MAX_STOPS = 60_000;
const feedOf = (id: string) => id.slice(0, id.indexOf(':'));

/**
 * Reads the `data` of a whole-list answer with the same strict stop reader as a board. Rail stays
 * on Transitous, and a stop without a public code or a line is not listed. `feeds` keeps only
 * those operators' feeds.
 */
export function buildStopList(data: unknown, retrievedAt: string, feeds?: readonly string[]): StopListPackage {
  const steps = stopListSteps(data, retrievedAt, feeds);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

/**
 * The same build for the phone, a few hundred stops at a time with a pause between: reading
 * thousands of stops in one go would hold the interface for seconds.
 */
export async function buildStopListInSlices(data: unknown, retrievedAt: string, signal?: AbortSignal): Promise<StopListPackage> {
  const steps = stopListSteps(data, retrievedAt);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    await new Promise(resolve => setTimeout(resolve, 0));
    // A refresh the user left or switched off stops here instead of finishing a list nobody asked for.
    if (signal?.aborted) throw Object.assign(new Error('Request cancelled'), { name: 'AbortError' });
  }
}

const SLICE = 400;
function* stopListSteps(data: unknown, retrievedAt: string, feeds?: readonly string[]): Generator<void, StopListPackage> {
  const list = data && typeof data === 'object' ? (data as { stops?: unknown }).stops : undefined;
  if (!Array.isArray(list) || list.length > MAX_STOPS * 4) throw new Error('Unreadable stop list');
  const rows = new Map<string, StopRow>();
  for (let index = 0; index < list.length; index++) {
    if (index && index % SLICE === 0) yield;
    const stop = parseStop(list[index]);
    if (!stop || !stop.code || !stop.lines.length || stop.mode === 'rail' || (feeds && !feeds.includes(feedOf(stop.id)))) continue;
    rows.set(stop.id, [stop.id, stop.code, stop.name, Math.round(stop.coordinate.longitude * 1e6), Math.round(stop.coordinate.latitude * 1e6), stop.mode ?? null, stop.lines]);
  }
  if (!rows.size || rows.size > MAX_STOPS) throw new Error('Unreadable stop list');
  return { schemaVersion: 1, source: 'MATO / 5T', retrievedAt, stops: [...rows.values()].sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) };
}

/** A fetched list replaces the one in use only if it still holds most of its stops, GTT's among them: a cut-short answer is refused. */
export function acceptableStopList(next: StopListPackage, previous: Pick<StopListPackage, 'stops'>): boolean {
  const gtt = (list: Pick<StopListPackage, 'stops'>) => list.stops.reduce((sum, row) => sum + (feedOf(row[0]) === 'gtt' ? 1 : 0), 0);
  return next.schemaVersion === 1 && next.stops.length >= Math.ceil(previous.stops.length * 0.8) && gtt(next) >= Math.ceil(gtt(previous) * 0.8);
}
