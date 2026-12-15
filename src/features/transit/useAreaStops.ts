import { useCallback, useEffect, useRef, useState } from 'react';
import type { Coordinate, Stop } from '../../domain/types';
import { distanceMeters } from '../../services/geo';
import { areaKey, fetchAreaStops, roundedArea } from '../../services/mato-transit';
import { isOffline } from '../../services/network';
import { transitCache } from '../../services/transit-cache';

/** Stop lists change rarely: an answer for the same rounded centre is reused this long. */
const AREA_FRESH_MS = 30 * 60_000;
/** A settled map closer than this to the last answered centre reuses that answer. */
const SAME_AREA_METERS = 250;
/** Waits before a request: the map must stop moving, typed text must stop changing. Tests shorten them. */
export const lookupDelays = { settleMs: 600, typingMs: 300 };

export interface AreaStops {
  stops: Stop[];
  loading: boolean;
  /** Set when the last request failed; `stops` may then be an earlier answer. */
  error: '' | 'offline' | 'failed';
  /** When the shown stops were received. */
  fetchedAt?: number;
  retry(): void;
}

/**
 * MATO stops around a map centre, rounded before the request leaves the device. The request waits
 * for the centre to settle; a stored answer for the area is shown first and when offline.
 */
export function useAreaStops(center: Coordinate | null): AreaStops {
  const key = center ? areaKey(center) : '';
  const [state, setState] = useState<Omit<AreaStops, 'retry'> & { key: string }>({ key: '', stops: [], loading: false, error: '' });
  const [attempt, setAttempt] = useState(0);
  const forced = useRef(false);
  const last = useRef<{ center: Coordinate; at: number } | null>(null);
  const point = useRef(center);
  point.current = center;
  useEffect(() => {
    const target = point.current;
    const retrying = forced.current;
    forced.current = false;
    if (!key || !target) { setState({ key: '', stops: [], loading: false, error: '' }); return; }
    const rounded = roundedArea(target);
    const cached = transitCache.area(rounded);
    const recent = last.current && Date.now() - last.current.at < AREA_FRESH_MS
      && distanceMeters(last.current.center, rounded) < SAME_AREA_METERS;
    const settled = !retrying && ((cached?.exact && Date.now() - cached.fetchedAt < AREA_FRESH_MS) || !!recent);
    // A pending request counts as loading from the start, so an empty list never flashes first.
    setState(current => cached ? { key, stops: cached.stops, fetchedAt: cached.fetchedAt, loading: !settled, error: '' }
      : recent ? { ...current, key, loading: !settled, error: '' } : { key, stops: [], loading: !settled, error: '' });
    if (settled) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      fetchAreaStops(rounded, controller.signal).then(stops => {
        const fetchedAt = Date.now();
        transitCache.putArea(rounded, stops, fetchedAt);
        last.current = { center: rounded, at: fetchedAt };
        setState({ key, stops, fetchedAt, loading: false, error: '' });
      }, error => {
        if (controller.signal.aborted) return;
        setState(current => ({ ...current, loading: false, error: isOffline(error) ? 'offline' : 'failed' }));
      });
    }, retrying ? 0 : lookupDelays.settleMs);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [key, attempt]);
  const retry = useCallback(() => { forced.current = true; setAttempt(value => value + 1); }, []);
  const shown = state.key === key ? state : { stops: [], loading: false, error: '' as const };
  return { stops: shown.stops, loading: shown.loading, error: shown.error, fetchedAt: 'fetchedAt' in shown ? shown.fetchedAt : undefined, retry };
}
