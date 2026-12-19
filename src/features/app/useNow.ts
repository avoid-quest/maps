import { useEffect, useState } from 'react';

/**
 * A coarse clock for relative departure and freshness labels. Disabled clocks schedule no timer
 * and re-sync immediately on the render that re-enables them, so callers never flash a stale time.
 */
export function useNow(intervalMs = 30_000, enabled = true): number {
  const [state, setState] = useState(() => ({ enabled, now: Date.now() }));
  let { now } = state;
  if (enabled && !state.enabled) {
    now = Date.now();
    setState({ enabled: true, now });
  } else if (!enabled && state.enabled) {
    setState({ enabled: false, now });
  }
  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(() => setState(current => current.enabled ? { enabled: true, now: Date.now() } : current), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, enabled]);
  return now;
}
