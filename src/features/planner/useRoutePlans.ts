import { useCallback, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { planRoutes } from '../../services/routing';
import type { SavedJourney } from '../../services/saved-travel';
import type { ResumedRoute } from '../app/task-resume';
import { plannerInFront, plannerTask } from '../app/task-model';
import { useTaskTransitions, type TaskModel } from '../app/useTaskModel';
import { createRouteSessions, planningQuery } from './route-sessions';
import { routePreview, routeQueryKey, savedRoadPreview } from './route-state';

/** Bind request lifetime to the visible planning session, independent of coordinate object identity. */
export function useRoutePlans(tasks: TaskModel, enabled: boolean, journeys: readonly SavedJourney[], initial?: readonly ResumedRoute[]) {
  const [sessions] = useState(() => {
    const store = createRouteSessions(planRoutes);
    for (const { id, query, ...recovery } of initial ?? []) store.resume(id, query, recovery);
    return store;
  });
  const query = planningQuery(tasks.state);
  const key = query ? routeQueryKey(query) : '';
  const sessionId = plannerTask(tasks.state)?.session ?? 0;
  const active = enabled && plannerInFront(tasks.state);
  const snapshot = () => sessions.read(sessionId, key);
  const state = useSyncExternalStore(sessions.subscribe, snapshot, snapshot);
  const copy = savedRoadPreview(state, journeys);
  const preview = routePreview(state);

  useTaskTransitions(tasks, (_, next) => sessions.transition(next));
  useLayoutEffect(() => sessions.dispose, [sessions]);
  useLayoutEffect(() => { sessions.show(sessionId, query, active); });

  // A tap is bound to the planner session and query it was rendered for. One queued
  // behind an endpoint swap, a mode change or another saved trip does nothing;
  // a background refresh of the same session keeps it valid.
  const owns = useCallback(() => sessions.owns(sessionId, key), [sessions, sessionId, key]);
  const refresh = useCallback(() => { if (owns()) sessions.refresh(); }, [owns, sessions]);
  const select = useCallback((id: string) => { if (owns()) sessions.select(id); }, [owns, sessions]);

  return {
    plans: copy ? [copy] : state.plans,
    ...preview,
    route: copy ?? preview.route,
    offlineCopy: !!copy && !!state.useSavedRoad,
    failureKind: state.failureKind,
    retainedSelection: state.retainedSelection !== null,
    loading: !!query && active && (state.loading || state.queryKey !== key),
    owns, refresh, select, restore: sessions.restore, suspend: sessions.suspend,
    saved: state.saved || !!copy,
    resumed: state.resumed, preview: sessions.preview,
    savedSourceKey: state.savedSourceKey,
  };
}
