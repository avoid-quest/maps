import { searchHistory, type SearchHistory } from '../../services/search-history';
import { isWatchPlace } from '../../services/surveillance';
import { plannerTask, topTask, type DetailTask, type TaskState } from '../app/task-model';
import { useTaskTransitions, type TaskModel } from '../app/useTaskModel';

/** A place, stop or route destination the user newly opened. Back to an earlier task is not a new visit.
 * A camera or zone inspected on a layer is a look at the map, not a place visited. */
export function recordVisit(previous: TaskState, next: TaskState, history: Pick<SearchHistory, 'record'> = searchHistory) {
  const top = topTask(next);
  const fresh = top !== topTask(previous) && !previous.details.includes(top as DetailTask);
  if (fresh && top.kind === 'place' && !isWatchPlace(top.place)) void history.record({ kind: 'place', place: top.place });
  if (fresh && (top.kind === 'stop' || top.kind === 'journeyStop')) void history.record({ kind: 'stop', stop: top.stop });
  const destination = plannerTask(next)?.destination;
  if (destination && destination !== plannerTask(previous)?.destination) void history.record({ kind: 'route', place: destination });
}

/** Records from task changes, so every way of opening a place, stop or route counts once. */
export function useHistoryRecorder(tasks: TaskModel) {
  useTaskTransitions(tasks, recordVisit);
}
