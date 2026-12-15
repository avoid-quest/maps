import type { RoutePlan } from '../../domain/types';
import { ServiceError } from '../../services/network';
import type { PlanRouteOptions } from '../../services/routing';
import type { SavedJourneyInput } from '../../services/saved-travel';
import { createActiveRefresh, REFRESH_INTERVALS, type ActiveRefresh, type RefreshTiming } from '../app/active-refresh';
import { hasPlannerOnStack, plannerInFront, plannerTask, type TaskState } from '../app/task-model';
import { emptyRouteState, routeQueryKey, routeReducer, selectedRoute, type RouteRecovery, type RouteState } from './route-state';

type Load = (query: PlanRouteOptions) => Promise<RoutePlan[]>;
interface Session {
  key: string;
  state: RouteState;
  refresh: ActiveRefresh;
  select(id: string): void;
  interrupted: boolean;
}

export function planningQuery(state: TaskState): PlanRouteOptions | null {
  const planner = plannerTask(state);
  return planner?.origin.ready ? { from: planner.origin.coordinate, to: planner.destination.coordinate, ...state.travel } : null;
}

/**
 * Keep exactly one result and cadence per planner still on the Back stack. A walk to a
 * platform can temporarily cover an itinerary without replacing the selected departure,
 * disclosing a saved route on return, or letting hidden sessions poll in the background.
 */
export function createRouteSessions(load: Load, timing?: RefreshTiming) {
  const sessions = new Map<number, Session>();
  const listeners = new Set<() => void>();
  const notify = () => { for (const listener of listeners) listener(); };
  let sequence = 0;
  let front: Session | undefined;

  function create(query: PlanRouteOptions, restored?: { type: 'restore'; plan: RoutePlan } | ({ type: 'resume' } & RouteRecovery)): Session {
    const queryKey = routeQueryKey(query);
    let request = ++sequence;
    const dispatch = (action: Parameters<typeof routeReducer>[1]) => {
      const next = routeReducer(session.state, action);
      if (next === session.state) return;
      session.state = next;
      notify();
    };
    const session: Session = {
      key: queryKey,
      state: restored ? routeReducer(emptyRouteState, { ...restored, queryKey, request }) : emptyRouteState,
      interrupted: false,
      select: id => dispatch({ type: 'select', id }),
      refresh: createActiveRefresh({
        timing,
        intervalMs: query.mode === 'transit' ? REFRESH_INTERVALS.transit : null,
        load: async signal => {
          request = ++sequence;
          dispatch({ type: 'start', queryKey, request });
          const plans = await load({ ...query, signal });
          return { value: plans, fetchedAt: plans[0]?.fetchedAt ?? Date.now() };
        },
        onSuccess: plans => dispatch({ type: 'success', queryKey, request, plans }),
        onError: error => dispatch({ type: 'failure', queryKey, request,
          kind: error instanceof ServiceError ? error.kind : undefined,
          error: error instanceof Error ? error.message : 'Percorso non disponibile.' }),
        onRetryDelayed: seconds => dispatch({ type: 'failure', queryKey, request, kind: 'rate-limit',
          error: `Limite di richieste. Nuovo tentativo tra ${seconds} s.` }),
        onLoadingChange: loading => {
          if (!loading && session.state.loading) dispatch({ type: 'settled', queryKey, request });
        },
      }),
    };
    // Arm an ordinary plan while inactive. A saved preview stays local until a deliberate refresh.
    if (!restored) session.refresh.refresh();
    return session;
  }
  function suspend() {
    if (!front) return;
    if (front.state.loading && !front.state.plans.length) front.interrupted = true;
    front.refresh.setActive(false);
  }
  function remove(id: number, entry: Session) {
    if (entry === front) front = undefined;
    sessions.delete(id);
    entry.refresh.dispose();
  }

  return {
    subscribe(callback: () => void) { listeners.add(callback); return () => { listeners.delete(callback); }; },
    read(id: number, queryKey: string): RouteState {
      const entry = sessions.get(id);
      return entry && entry.key === queryKey ? entry.state : emptyRouteState;
    },
    /** Called synchronously by the task store, before React can render a changed destination. */
    transition(next: TaskState) {
      const planner = plannerTask(next);
      const query = planningQuery(next);
      for (const [id, entry] of sessions) {
        if (!hasPlannerOnStack(next, id)
          || (planner?.session === id && (!query || routeQueryKey(query) !== entry.key))) remove(id, entry);
      }
      if (!plannerInFront(next) || !planner || sessions.get(planner.session) !== front) suspend();
    },
    show(id: number, query: PlanRouteOptions | null, active: boolean) {
      const previous = sessions.get(id);
      if (previous && (!query || routeQueryKey(query) !== previous.key)) remove(id, previous);
      let current = sessions.get(id);
      if (!current && query) {
        current = create(query);
        sessions.set(id, current);
      }
      if (front !== current) suspend();
      front = current;
      if (!front || !active) { suspend(); return; }
      if (front.interrupted) {
        front.interrupted = false;
        front.refresh.refresh('automatic');
      }
      front.refresh.setActive(true);
    },
    restore(id: number, { query, plan }: SavedJourneyInput) {
      const previous = sessions.get(id);
      if (previous) remove(id, previous);
      sessions.set(id, create(query, { type: 'restore', plan }));
      notify();
    },
    /** Preload before the first render, including any planner beneath a board.
     * A too-large preview still keeps the endpoints without disclosing them. */
    resume(id: number, query: PlanRouteOptions, recovery: RouteRecovery) {
      sessions.set(id, create(query, { type: 'resume', ...recovery }));
    },
    preview(id: number, query: PlanRouteOptions): RouteRecovery | null {
      const session = sessions.get(id);
      // A withdrawn departure is only kept on screen for comparison with
      // alternatives. The single-plan task codec cannot represent that state.
      if (!session || session.key !== routeQueryKey(query)) return null;
      const { state } = session;
      const plan = state.retainedSelection ? null : selectedRoute(state);
      const failureKind = state.useSavedRoad ? 'network' : state.failureKind;
      if (!plan && !state.savedSourceKey && !failureKind) return null;
      return { plan, savedSourceKey: state.savedSourceKey, ...(!plan && failureKind ? { failureKind } : {}) };
    },
    /**
     * Whether an action captured while planner [id] showed [queryKey] still targets the session on
     * screen. A refresh of that session keeps it; a changed query or another planner does not.
     */
    owns(id: number, queryKey: string) {
      const entry = sessions.get(id);
      return !!entry && entry === front && entry.key === queryKey;
    },
    refresh() { front?.refresh.refresh(); },
    select(id: string) { front?.select(id); },
    suspend,
    dispose() { for (const [id, entry] of sessions) remove(id, entry); },
  };
}
