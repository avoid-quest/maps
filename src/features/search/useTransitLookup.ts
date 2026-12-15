import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Coordinate, Stop } from '../../domain/types';
import { distanceMeters } from '../../services/geo';
import { fetchLineStops, fetchStopByCode, type LineStops } from '../../services/mato-transit';
import { isOffline } from '../../services/network';
import { EMPTY_TRANSIT_SEARCH, parseTransitQuery, resolveTransitSearch, transitLookups, type TransitSearch } from '../../services/transit-search';
import { lookupDelays, useAreaStops } from '../transit/useAreaStops';

/** Codes and line maps change rarely: keep answers for the session, bounded. Failures are not kept. */
const answers = new Map<string, { value: Stop | LineStops | null; at: number }>();
const ANSWER_MS = 30 * 60_000;

function useAnswer<T extends Stop | LineStops>(key: string | undefined, attempt: number, load: (signal: AbortSignal) => Promise<T | null>) {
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
  /** A MATO lookup for this query is still running. */
  pending: boolean;
  /** A requested stop code, line or stop list could not be retrieved. */
  unavailable?: 'offline' | 'failed';
  /** Ask MATO again for whatever failed. */
  retry(): void;
}

/**
 * Stops and lines for typed text. MATO receives a stop ID, a public line name or, for stop names,
 * `mapCenter` rounded: never the typed words and never the device position. `center` (which may be
 * the device) only ranks and limits the answers on the phone. Null text searches nothing.
 */
export function useTransitLookup(text: string | null, center: Coordinate, options: { mapCenter?: Coordinate; radiusMeters?: number } = {}): TransitLookup {
  const { mapCenter = center, radiusMeters } = options;
  const intent = useMemo(() => text ? parseTransitQuery(text) : null, [text]);
  const wanted = transitLookups(intent);
  const [attempt, setAttempt] = useState(0);
  const code = useAnswer<Stop>(wanted.code && `code:${wanted.code}`, attempt, signal => fetchStopByCode(wanted.code!, signal));
  const line = useAnswer<LineStops>(wanted.line && `line:${wanted.line.toLowerCase()}`, attempt, signal => fetchLineStops(wanted.line!, signal));
  const area = useAreaStops(wanted.area ? mapCenter : null);
  const { retry: retryArea, error: areaError } = area;
  const retry = useCallback(() => {
    setAttempt(value => value + 1);
    if (areaError) retryArea();
  }, [retryArea, areaError]);
  const { latitude, longitude } = center;
  const result = useMemo(() => {
    const point = { latitude, longitude };
    const resolved = resolveTransitSearch(intent, { code: code.value, line: line.value, area: area.stops }, point);
    if (radiusMeters === undefined) return resolved;
    // A named district limits name matches to its own approximate area.
    return { ...resolved, named: resolved.named.filter(stop => distanceMeters(point, stop.coordinate) <= radiusMeters) };
  }, [intent, code.value, line.value, area.stops, latitude, longitude, radiusMeters]);
  // Plain names also try nearby stop names; only a transport request reports a missing answer.
  const failures = [code.error, line.error, wanted.area && intent?.only ? area.error : ''].filter(Boolean);
  // Stop names beside a place search are an addition: only a transport request waits for them.
  const pending = code.loading || line.loading || (wanted.area && !!intent?.only && area.loading);
  if (!intent) return { ...EMPTY_TRANSIT_SEARCH, pending: false, retry };
  return {
    ...result, pending, retry,
    ...(failures.length ? { unavailable: failures.includes('offline') ? 'offline' as const : 'failed' as const } : {}),
  };
}
