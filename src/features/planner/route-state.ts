import type { RoutePlan } from '../../domain/types';
import { journeyKeyForPlan, routeQueryKey } from '../../domain/route-endpoints';
import type { ServiceError } from '../../services/network';
import type { SavedJourneyInput } from '../../services/saved-travel';
export { routeQueryKey };

export interface RouteState {
  queryKey: string;
  request: number;
  plans: RoutePlan[];
  selectedId: string | null;
  /** An explicit choice or restored journey survives a refresh. A default can be replaced. */
  chosen: boolean;
  /** Keep the displayed journey when fresh alternatives no longer contain it. */
  retainedSelection: RoutePlan | null;
  loading: boolean;
  error: string;
  failureKind?: ServiceError['kind'];
  /** While retrying a connection failure, keep any matching offline plan visible. */
  useSavedRoad?: boolean;
  saved: boolean;
  /** Android task state. This is neither a fresh plan nor an explicit save. */
  resumed: boolean;
  /** The trip opened from Salvati, even after refreshing or comparing departures. */
  savedSourceKey: string | null;
}
export interface RouteRecovery {
  plan: RoutePlan | null;
  savedSourceKey: string | null;
  /** Only a classified failure may survive recreation. Never store provider error text. */
  failureKind?: ServiceError['kind'];
}
export const emptyRouteState: RouteState = {
  queryKey: '', request: 0, plans: [], selectedId: null, chosen: false, retainedSelection: null, loading: false, error: '', saved: false, resumed: false, savedSourceKey: null,
};
type RouteAction =
  | { type: 'start'; queryKey: string; request: number }
  | { type: 'success'; queryKey: string; request: number; plans: RoutePlan[] }
  | { type: 'failure'; queryKey: string; request: number; error: string; kind?: ServiceError['kind'] }
  | { type: 'settled'; queryKey: string; request: number }
  | { type: 'select'; id: string }
  | { type: 'restore'; queryKey: string; request: number; plan: RoutePlan }
  | ({ type: 'resume'; queryKey: string; request: number } & RouteRecovery)
  | { type: 'reset' };

export function routeReducer(state: RouteState, action: RouteAction): RouteState {
  if (action.type === 'reset') return emptyRouteState;
  if (action.type === 'restore' || action.type === 'resume') return {
    ...emptyRouteState, queryKey: action.queryKey, request: action.request, plans: action.plan ? [action.plan] : [],
    selectedId: action.plan?.id ?? null, chosen: !!action.plan,
    saved: action.type === 'restore', resumed: action.type === 'resume',
    savedSourceKey: action.type === 'restore' ? journeyKeyForPlan(action.queryKey, action.plan) : action.savedSourceKey,
    ...(action.type === 'resume' && action.failureKind && !action.plan ? {
      error: routeFailureHint(action.failureKind) + '.', failureKind: action.failureKind, useSavedRoad: action.failureKind === 'network',
    } : {}),
  };
  if (action.type === 'select') return state.plans.some(plan => plan.id === action.id)
    ? { ...state, selectedId: action.id, chosen: true, retainedSelection: null,
      saved: state.retainedSelection ? false : state.saved, resumed: state.retainedSelection ? false : state.resumed } : state;
  if (action.type === 'start') return {
    ...(state.queryKey === action.queryKey ? state : emptyRouteState),
    queryKey: action.queryKey, request: action.request, loading: true, error: '', failureKind: undefined,
  };
  if (action.queryKey !== state.queryKey || action.request !== state.request) return state;
  if (action.type === 'failure') return {
    ...state, loading: false, error: action.error, failureKind: action.kind,
    useSavedRoad: action.kind === 'network' && !state.plans.length,
  };
  if (action.type === 'settled') return { ...state, loading: false };
  const previous = selectedRoute(state);
  const refreshed = action.plans.find(plan => plan.id === state.selectedId);
  // Only transit has a choice of departures. On the road an explicit recalculation
  // replaces the single preview even if the provider changed its geometry and ID.
  const retainedSelection = state.chosen && previous?.mode === 'transit' && !refreshed ? previous : null;
  return {
    ...state, plans: action.plans, loading: false, error: '', failureKind: undefined, useSavedRoad: false, retainedSelection,
    saved: retainedSelection ? state.saved : false, resumed: retainedSelection ? state.resumed : false,
    selectedId: retainedSelection?.id ?? refreshed?.id ?? action.plans[0]?.id ?? null,
  };
}

export function selectedRoute(state: RouteState): RoutePlan | null {
  return state.retainedSelection ?? state.plans.find(plan => plan.id === state.selectedId) ?? null;
}

/** Reuse only an exact road query. Never substitute a different mode, the
 * reverse path or a departure from an earlier day. Read through the current
 * collection so removal takes effect even while a retry is pending. */
export function savedRoadPreview(state: RouteState, journeys: readonly SavedJourneyInput[]) {
  const openedFromSaved = state.resumed && state.savedSourceKey === state.queryKey;
  if ((!state.useSavedRoad && !openedFromSaved) || state.plans.length || state.retainedSelection) return;
  return journeys.find(({ query, plan }) => plan.mode !== 'transit' && plan.distanceMeters >= 0.5
    && routeQueryKey(query) === state.queryKey)?.plan;
}

/** Keep a useful recovery hint visible even with the card at its shortest. */
export function routeFailureHint(kind: RouteState['failureKind'], compact = false) {
  switch (kind) {
    case 'network': return compact ? 'Controlla la rete' : 'Controlla la connessione';
    case 'rate-limit': return compact ? 'Attendi e riprova' : 'Attendi prima di riprovare';
    case 'invalid': return 'Dati non validi';
    default: return compact ? 'Cambia percorso' : 'Riprova o cambia percorso';
  }
}

/** Separate pins can both snap to the same point on the road network.
 * The remedy is to move a pin, including when opening a legacy saved preview. */
export function routePreview(state: RouteState) {
  const route = selectedRoute(state);
  if (route && route.distanceMeters < 0.5 && !route.legs.some(leg => leg.transitLeg)) {
    return { route: null, changeEndpoint: true, error: 'Il percorso inizia e finisce nello stesso punto. Sposta la partenza o la destinazione.' };
  }
  return { route, changeEndpoint: false, error: state.error };
}

/** Hide a previous query immediately, including the render before effects run. */
export function visibleRouteState(state: RouteState, queryKey: string): RouteState {
  return state.queryKey === queryKey ? state : emptyRouteState;
}
