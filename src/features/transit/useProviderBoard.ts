import { useCallback, useLayoutEffect, useReducer, useRef } from 'react';
import type { TransitBoardSnapshot } from '../../domain/types';
import { createActiveRefresh, type ActiveRefresh } from '../app/active-refresh';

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
  | { type: 'failure'; identity: string; error: string };
export function emptyResource<T>(identity = ''): RetainedResource<T> {
  return { identity, data: null, loading: false, error: '' };
}
/** A failure keeps the last answer and its age; a new identity hides both at once. */
export function retainedResourceReducer<T>(state: RetainedResource<T>, action: ResourceAction<T>): RetainedResource<T> {
  if (action.type === 'identity') {
    if (state.identity === action.identity) return state;
    return action.keepRefresh ? { ...state, identity: action.identity, data: null } : emptyResource(action.identity);
  }
  if (state.identity !== action.identity) return state;
  if (action.type === 'success') return { ...state, data: action.data, loading: false, error: '' };
  if (action.type === 'failure') return { ...state, loading: false, error: action.error };
  // Keep a failure visible until a successful response supersedes it.
  return { ...state, loading: action.loading };
}
export function visibleResource<T>(state: RetainedResource<T>, identity: string): RetainedResource<T> {
  return state.identity === identity ? state : emptyResource(identity);
}

export interface ProviderBoardState {
  board: TransitBoardSnapshot | null;
  loading: boolean;
  error: string;
  refresh(): void;
  suspend(): void;
}

/**
 * An explicitly requested online board (Transitous). The first request follows the user's action
 * once `enabled`. With `intervalMs` the board then refreshes at that pace only while it is visible
 * and the app is in front; without it, later requests follow only the refresh control. The client's
 * cache answers refreshes inside its minimum interval with the same snapshot.
 */
export function useProviderBoard({ identity, enabled, active, load, intervalMs = null }: {
  /** Stop/station and event; a change discards the shown board. */
  identity: string;
  enabled: boolean;
  active: boolean;
  load: (signal: AbortSignal) => Promise<TransitBoardSnapshot>;
  /** Null never refreshes on its own. */
  intervalMs?: number | null;
}): ProviderBoardState {
  const [state, update] = useReducer(retainedResourceReducer<TransitBoardSnapshot>, emptyResource<TransitBoardSnapshot>());
  const controller = useRef<ActiveRefresh | null>(null);
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const activity = useRef(active);
  activity.current = active;
  const key = enabled ? identity : '';
  const pace = useRef(intervalMs);
  pace.current = intervalMs;
  useLayoutEffect(() => {
    update({ type: 'identity', identity: key });
    if (!key) return;
    const next = createActiveRefresh<TransitBoardSnapshot>({
      intervalMs: pace.current,
      load: async signal => { const board = await latestLoad.current(signal); return { value: board, fetchedAt: board.retrievedAt }; },
      onSuccess: board => update({ type: 'success', identity: key, data: board }),
      onError: error => update({ type: 'failure', identity: key, error: error instanceof Error ? error.message : 'Orari non disponibili.' }),
      onRetryDelayed: seconds => update({ type: 'failure', identity: key, error: `Limite di richieste. Nuovo tentativo tra ${seconds} s.` }),
      onLoadingChange: loading => update({ type: 'loading', identity: key, loading }),
    });
    controller.current = next;
    next.setActive(activity.current);
    next.refresh();
    return () => { next.dispose(); if (controller.current === next) controller.current = null; };
  }, [key]);
  // The pace can change under an open board: the same controller keeps its state, and no request follows the change.
  useLayoutEffect(() => { controller.current?.setInterval(intervalMs); }, [intervalMs]);
  useLayoutEffect(() => { controller.current?.setActive(active); }, [active, key]);
  // A request interrupted by leaving the app is repeated on return, once; later ones stay manual.
  const hasData = !!visibleResource(state, key).data;
  useLayoutEffect(() => { if (active && key && !hasData) controller.current?.refresh('automatic'); }, [active, key, hasData]);
  const refresh = useCallback(() => { controller.current?.refresh(); }, []);
  const suspend = useCallback(() => { controller.current?.setActive(false); }, []);
  const visible = visibleResource(state, key);
  return { board: key ? visible.data : null, loading: !!key && visible.loading, error: key ? visible.error : '', refresh, suspend };
}
