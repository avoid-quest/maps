import { useCallback, useLayoutEffect, useReducer, useRef } from 'react';
import type { Stop } from '../../domain/types';
import { fetchStopBoard, type StopBoard } from '../../services/mato-transit';
import { isOffline } from '../../services/network';
import { transitCache } from '../../services/transit-cache';
import { createActiveRefresh, type ActiveRefresh } from '../app/active-refresh';

/** A visible board refreshes at this cadence while the app is active. */
export const ARRIVALS_REFRESH_MS = 30_000;

export interface BoardState {
  identity: string;
  board: StopBoard | null;
  loading: boolean;
  error: string;
  /** The last request failed for lack of a connection. */
  offline: boolean;
}
type BoardAction =
  | { type: 'open'; identity: string; board: StopBoard | null }
  | { type: 'loading'; identity: string; loading: boolean }
  | { type: 'success'; identity: string; board: StopBoard }
  | { type: 'failure'; identity: string; error: string; offline: boolean };

const empty = (identity = '', board: StopBoard | null = null): BoardState => ({ identity, board, loading: false, error: '', offline: false });
export function boardReducer(state: BoardState, action: BoardAction): BoardState {
  if (action.type === 'open') return state.identity === action.identity ? state : empty(action.identity, action.board);
  if (state.identity !== action.identity) return state;
  if (action.type === 'loading') return { ...state, loading: action.loading };
  if (action.type === 'success') return { ...state, board: action.board, loading: false, error: '', offline: false };
  // Keep the last board: the UI states its age and that it could not be refreshed.
  return { ...state, loading: false, error: action.error, offline: action.offline };
}

export function failureMessage(error: unknown): { error: string; offline: boolean } {
  const offline = isOffline(error);
  return {
    offline,
    error: offline ? 'Partenze non disponibili senza connessione.'
      : error instanceof Error && error.message ? error.message : 'Partenze non disponibili.',
  };
}

/**
 * One stop's MATO board: the last stored answer at once, then a request on open and every 30 s
 * while `active` (visible, app in the foreground). Nothing polls in the background.
 */
export function useStopBoard({ stop, active }: { stop: Stop | null; active: boolean }) {
  const identity = stop?.id ?? '';
  const [state, dispatch] = useReducer(boardReducer, empty());
  const controller = useRef<ActiveRefresh | null>(null);
  const activity = useRef(active);
  activity.current = active;
  useLayoutEffect(() => {
    dispatch({ type: 'open', identity, board: identity ? transitCache.board(identity) ?? null : null });
    if (!identity) return;
    const next = createActiveRefresh<StopBoard>({
      intervalMs: ARRIVALS_REFRESH_MS,
      load: async signal => {
        const board = await fetchStopBoard(identity, signal);
        return { value: board, fetchedAt: board.fetchedAt };
      },
      onSuccess: board => { transitCache.putBoard(board); dispatch({ type: 'success', identity, board }); },
      onError: error => dispatch({ type: 'failure', identity, ...failureMessage(error) }),
      onRetryDelayed: seconds => dispatch({ type: 'failure', identity, error: `Limite di richieste. Nuovo tentativo tra ${seconds} s.`, offline: false }),
      onLoadingChange: loading => dispatch({ type: 'loading', identity, loading }),
    });
    controller.current = next;
    next.setActive(activity.current);
    next.refresh();
    return () => {
      next.dispose();
      if (controller.current === next) controller.current = null;
    };
  }, [identity]);
  const fetchedAt = state.identity === identity ? state.board?.fetchedAt : undefined;
  const age = useRef(fetchedAt);
  age.current = fetchedAt;
  useLayoutEffect(() => {
    const current = controller.current;
    current?.setActive(active);
    // Back on screen without a current answer: ask now rather than at the next 30 s tick.
    if (active && (age.current === undefined || Date.now() - age.current >= ARRIVALS_REFRESH_MS)) current?.refresh('automatic');
  }, [active, identity]);
  const suspend = useCallback(() => { controller.current?.setActive(false); }, []);
  const refresh = useCallback(() => { controller.current?.refresh(); }, []);
  const current = state.identity === identity ? state : empty(identity);
  return { ...current, refresh, suspend };
}
export type StopBoardState = ReturnType<typeof useStopBoard>;
