import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Coordinate } from '../../domain/types';
import { distanceMeters } from '../../services/geo';
import { fetchLineStops, type LineStops } from '../../services/mato-transit';
import { isOffline } from '../../services/network';
import { stopByCode } from '../../services/stop-list';
import { EMPTY_TRANSIT_SEARCH, parseTransitQuery, resolveTransitSearch, STATION_SEARCH_RADIUS_METERS, transitLookups, type TransitSearch } from '../../services/transit-search';
import { AREA_RADIUS_METERS, lookupDelays, useAreaStops, useStopListRevision } from '../transit/useAreaStops';

/** Line maps change rarely: keep answers for the session, bounded. Failures are not kept. */
const answers = new Map<string, { value: LineStops | null; at: number }>();
const ANSWER_MS = 30 * 60_000;

function useAnswer<T extends LineStops>(key: string | undefined, attempt: number, load: (signal: AbortSignal) => Promise<T | null>) {
  const known = key ? answers.get(key) : undefined;
  const [state, setState] = useState<{ key: string; value: T | null; loading: boolean; error: '' | 'offline' | 'failed' }>(
    { key: '', value: null, loading: false, error: '' });
  useEffect(() => {
    if (!key) return;
    const cached = answers.get(key);
    if (cached && Date.now() - cached.at < ANSWER_MS) {
      setState({ key, value: cached.value as T | null, loading: false, error: '' });
      return;
    }
    setState({ key, value: null, loading: true, error: '' });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      load(controller.signal).then(value => {
        answers.set(key, { value, at: Date.now() });
        if (answers.size > 64) answers.delete(answers.keys().next().value!);
        setState({ key, value, loading: false, error: '' });
      }, error => {
        if (!controller.signal.aborted) setState({ key, value: null, loading: false, error: isOffline(error) ? 'offline' : 'failed' });
      });
    }, lookupDelays.typingMs);
    return () => { clearTimeout(timer); controller.abort(); };
    // `load` is derived from `key`; `attempt` asks again after a failure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt]);
  if (!key) return { value: null, loading: false, error: '' as const };
  if (state.key === key) return state;
  return known && Date.now() - known.at < ANSWER_MS
    ? { value: known.value as T | null, loading: false, error: '' as const } : { value: null, loading: true, error: '' as const };
}

export interface TransitLookup extends TransitSearch {
  /** A MATO lookup for this query's line is still running. */
  pending: boolean;
  /** A requested line could not be retrieved. */
  unavailable?: 'offline' | 'failed';
  /** Ask MATO again for the line. */
  retry(): void;
}

/**
 * Stops and lines for typed text. A stop code and stop names are answered from the list on the
 * device; only a public line name reaches MATO, never the typed words or a position. Names are
 * looked for around `mapCenter`: within walking distance beside a place search, across the
 * metropolitan area when the text asks for a stop. `center` (which may be the device) ranks the
 * answers and is where "vicino a me" looks. Null text searches nothing.
 */
export function useTransitLookup(text: string | null, center: Coordinate, options: { mapCenter?: Coordinate; radiusMeters?: number } = {}): TransitLookup {
  const { mapCenter = center, radiusMeters } = options;
  const intent = useMemo(() => text ? parseTransitQuery(text) : null, [text]);
  const wanted = transitLookups(intent);
  const [attempt, setAttempt] = useState(0);
  const list = useStopListRevision();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `list` stands for the stop list read inside.
  const code = useMemo(() => wanted.code ? stopByCode(wanted.code) : null, [wanted.code, list]);
  // "472" that is a listed stop's code is that stop: its digits are not also sent to MATO as a possible line.
  // One or two digits are more often a line, and a line's name is public.
  const lineName = code && intent?.code && !intent.preferLine ? undefined : wanted.line;
  const line = useAnswer<LineStops>(lineName && `line:${lineName.toLowerCase()}`, attempt, signal => fetchLineStops(lineName!, signal));
  // "fermate vicino a me" looks around the reference point, a name around the map: "fermata Castello" and a
  // metro station ("Marconi metro") wherever they are in town, "Castello" beside places only within a walk.
  const named = !!intent?.named?.words.length;
  const townwide = named && !intent.nearby && (intent.only || intent.named?.mode === 'metro');
  const area = useAreaStops(!wanted.area ? null : intent?.nearby || !named ? center : mapCenter, townwide ? STATION_SEARCH_RADIUS_METERS : AREA_RADIUS_METERS, false);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const { latitude, longitude } = center;
  const result = useMemo(() => {
    const point = { latitude, longitude };
    const resolved = resolveTransitSearch(intent, { code, line: line.value, area }, point);
    if (radiusMeters === undefined) return resolved;
    // A named district limits name matches to its own approximate area.
    return { ...resolved, named: resolved.named.filter(stop => distanceMeters(point, stop.coordinate) <= radiusMeters) };
  }, [intent, code, line.value, area, latitude, longitude, radiusMeters]);
  if (!intent) return { ...EMPTY_TRANSIT_SEARCH, pending: false, retry };
  return { ...result, pending: line.loading, retry, ...(line.error ? { unavailable: line.error } : {}) };
}
