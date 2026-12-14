import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore } from 'react';
import type { Stop, TransitAlertSnapshot } from '../../domain/types';
import { ARRIVALS_REFRESH_MS, getScheduledBoard, getStopBoard, getTransitAlerts, RealtimeUnavailableError, updateSchedulesNow } from '../../services/transit';
import type { StopBoard } from '../../transit-data/board-model';
import { bundledManifest } from '../../transit-data/bundled';
import { timetableService } from '../../transit-data/runtime';
import { createActiveRefresh, REFRESH_INTERVALS, type ActiveRefresh } from '../app/active-refresh';

export interface RetainedResource<T> {
  identity: string;
  data: T | null;
  loading: boolean;
  error: string;
}
type ResourceAction<T> =
  | { type: 'identity'; identity: string; keepRefresh?: boolean }
  | { type: 'loading'; identity: string; loading: boolean }
  | { type: 'success'; identity: string; data: T }
  /** Local scheduled rows: shown immediately, never replacing a newer realtime board. */
  | { type: 'placeholder'; identity: string; data: T }
  | { type: 'failure'; identity: string; error: string };
export function emptyResource<T>(identity = ''): RetainedResource<T> {
  return { identity, data: null, loading: false, error: '' };
}
export function retainedResourceReducer<T>(state: RetainedResource<T>, action: ResourceAction<T>): RetainedResource<T> {
  if (action.type === 'identity') {
    if (state.identity === action.identity) return state;
    return action.keepRefresh ? { ...state, identity: action.identity, data: null } : emptyResource(action.identity);
  }
  if (state.identity !== action.identity) return state;
  if (action.type === 'placeholder') return state.data ? state : { ...state, data: action.data };
  if (action.type === 'success') return { ...state, data: action.data, loading: false, error: '' };
  if (action.type === 'failure') return { ...state, loading: false, error: action.error };
  // Keep a failure visible until a successful response supersedes it.
  return { ...state, loading: action.loading };
}
export function visibleResource<T>(state: RetainedResource<T>, identity: string): RetainedResource<T> {
  return state.identity === identity ? state : emptyResource(identity);
}

/**
 * A stop's board: local scheduled rows first, then the shared citywide realtime feed at the arrivals
 * cadence while `active`. `alerts: false` skips service alerts (the transit following screen needs
 * only the next departure).
 */
export function useStopBoard({ stop, active, line, alerts: withAlerts = true, openSheet = false }: {
  stop: Stop | null; active: boolean; line?: string; alerts?: boolean; openSheet?: boolean;
}) {
  const identity = stop ? JSON.stringify([stop.id, stop.code, stop.coordinate.latitude, stop.coordinate.longitude]) : '';
  const [arrivals, updateArrivals] = useReducer(retainedResourceReducer<StopBoard>, emptyResource<StopBoard>());
  const [alerts, updateAlerts] = useReducer(retainedResourceReducer<TransitAlertSnapshot>, emptyResource<TransitAlertSnapshot>());
  const schedules = useSyncExternalStore(timetableService.subscribe, timetableService.status, timetableService.status);
  const controllers = useRef<{ arrivals: ActiveRefresh; alerts?: ActiveRefresh } | null>(null);
  const activity = useRef(active);
  activity.current = active;
  // Hide old rows and warnings in the same render that observes a package change.
  // A first SQLite import can already serve the bundled schedule while preparing.
  const packageHash = schedules.meta?.packageHash ?? bundledManifest.package_hash;
  const sourceKey = identity ? `${identity}\u0000${packageHash}` : '';
  const includeStopLive = openSheet && schedules.refresh.stopLive;
  const boardKey = sourceKey ? `${sourceKey}\u0000${line ?? ''}\u0000${includeStopLive}` : '';
  const selection = useRef({ key: boardKey, line, includeStopLive });
  useLayoutEffect(() => {
    selection.current = { key: boardKey, line, includeStopLive };
    // A line filter changes the rows, never the feed, alert poll or retry cooldown. On a stop
    // change the previous controllers have already been disposed in layout cleanup.
    updateArrivals({ type: 'identity', identity: boardKey, keepRefresh: !!controllers.current });
    if (!stop) return;
    const scheduled = new AbortController();
    // Scheduled-first: the local timetable renders before any network request completes.
    void getScheduledBoard(stop, { signal: scheduled.signal, line })
      .then(data => { if (!scheduled.signal.aborted) updateArrivals({ type: 'placeholder', identity: boardKey, data }); })
      .catch(() => undefined);
    controllers.current?.arrivals.refresh('automatic');
    return () => scheduled.abort();
  }, [stop, boardKey, line, includeStopLive]);
  useLayoutEffect(() => {
    updateAlerts({ type: 'identity', identity: sourceKey });
    if (!stop) return;
    let requestedKey = '';
    const next = {
      arrivals: createActiveRefresh({
        intervalMs: ARRIVALS_REFRESH_MS,
        load: async signal => {
          let board: StopBoard;
          do {
            const selected = selection.current;
            requestedKey = selected.key;
            board = await getStopBoard(stop, { signal, line: selected.line, includeStopLive: selected.includeStopLive });
            // A filter changed while loading. Apply it against the just-cached citywide feed.
          } while (!signal.aborted && requestedKey !== selection.current.key);
          return { value: board, fetchedAt: board.realtime.retrievedAt ?? board.generatedAt };
        },
        onSuccess: data => updateArrivals({ type: 'success', identity: requestedKey, data }),
        onError: error => {
          // Realtime failed: keep fresh scheduled rows while the controller backs off.
          if (error instanceof RealtimeUnavailableError) updateArrivals({ type: 'success', identity: requestedKey, data: error.board });
          updateArrivals({ type: 'failure', identity: selection.current.key, error: error instanceof Error ? error.message : 'Arrivi non disponibili.' });
        },
        onRetryDelayed: seconds => updateArrivals({ type: 'failure', identity: selection.current.key, error: `Limite di richieste. Nuovo tentativo tra ${seconds} s.` }),
        onLoadingChange: loading => updateArrivals({ type: 'loading', identity: selection.current.key, loading }),
      }),
      alerts: !withAlerts ? undefined : createActiveRefresh({
        intervalMs: REFRESH_INTERVALS.alerts,
        load: async signal => {
          const snapshot = await getTransitAlerts(stop, { signal });
          return { value: snapshot, fetchedAt: snapshot.fetchedAt };
        },
        onSuccess: data => updateAlerts({ type: 'success', identity: sourceKey, data }),
        onError: () => updateAlerts({ type: 'failure', identity: sourceKey, error: 'Avvisi di servizio non disponibili.' }),
        onRetryDelayed: seconds => updateAlerts({ type: 'failure', identity: sourceKey, error: `Limite di richieste. Nuovo tentativo tra ${seconds} s.` }),
        onLoadingChange: loading => updateAlerts({ type: 'loading', identity: sourceKey, loading }),
      }),
    };
    controllers.current = next;
    const all = [next.arrivals, ...(next.alerts ? [next.alerts] : [])];
    for (const controller of all) {
      controller.setActive(activity.current);
      controller.refresh();
    }
    return () => {
      for (const controller of all) controller.dispose();
      if (controllers.current === next) controllers.current = null;
    };
  }, [stop, sourceKey, withAlerts]);
  useLayoutEffect(() => {
    const current = controllers.current;
    if (current) { current.arrivals.setActive(active); current.alerts?.setActive(active); }
  }, [active, identity]);
  // Opening or resuming a board checks the schedule manifest when the last success is over 6 h old.
  useEffect(() => { if (active && identity) void timetableService.check('open'); }, [active, identity]);
  const suspend = useCallback(() => {
    const current = controllers.current;
    if (current) { current.arrivals.setActive(false); current.alerts?.setActive(false); }
  }, []);
  const refreshArrivals = useCallback(() => { controllers.current?.arrivals.refresh(); }, []);
  const refreshAlerts = useCallback(() => { controllers.current?.alerts?.refresh(); }, []);
  const updateSchedules = useCallback(() => { updateSchedulesNow(); }, []);
  const setSchedulesWifiOnly = useCallback((value: boolean) => { void timetableService.setWifiOnly(value); }, []);
  const setStopLive = useCallback((value: boolean) => { void timetableService.setStopLive(value); }, []);
  const board = visibleResource(arrivals, boardKey);
  const notices = visibleResource(alerts, sourceKey);
  return {
    board: board.data, alerts: notices.data,
    arrivalsLoading: board.loading, alertsLoading: notices.loading,
    arrivalsError: board.error, alertsError: notices.error,
    refreshArrivals, refreshAlerts, suspend,
    schedules, updateSchedules, setSchedulesWifiOnly, setStopLive,
  };
}
