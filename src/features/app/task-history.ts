import type { Coordinate } from '../../domain/types';
import type { SheetSnap } from '../../ui/sheet-snaps';
import { showSummary, type SheetPosition } from '../../ui/sheet-position';
import { leftSearchArea } from '../map/map-presentation';
import { returningTo, searchParent, type SearchParent, type TaskState } from './task-model';

export interface CameraBookmark {
  center: Coordinate;
  zoom: number;
  areaChanged: boolean;
  searchCenter: Coordinate;
  /** Only comparable in the current process. Android saves no interaction history. */
  exploration?: number;
}
export interface TaskPage {
  key: string;
  snap: SheetSnap | null;
  scroll: SheetPosition;
  view?: CameraBookmark;
}

/** Only keep the active stack. Closing a search drops its view, scroll position and selection. */
export function taskPath(state: TaskState) {
  const keys: string[] = [state.root.kind];
  for (const task of state.details) {
    switch (task.kind) {
      case 'place': keys.push('place:' + task.place.id); break;
      case 'stop': case 'journeyStop': keys.push(task.kind + ':' + task.stop.id); break;
      case 'station': keys.push('station:' + task.station.key); break;
      case 'roadSteps':
        keys.push('steps');
        if (task.index !== undefined) keys.push('step');
        break;
      case 'planner':
        keys.push('planner:' + task.session);
        if (task.editing) keys.push('editor:' + task.editing);
        if (task.mapPick) keys.push('editor:map:' + task.mapPick);
        break;
    }
  }
  if (state.settings) keys.push('settings');
  return keys;
}

const newPage = (key: string): TaskPage => ({ key, snap: null, scroll: { current: 0 } });

/** Lowering the sheet locks its scroller. A list can stay on the selected
 * row, but a document must bring its controls back into the visible area. */
export function lockContent({ key, scroll }: TaskPage) {
  if (key === 'search' || key === 'transit' || key === 'saved' || key === 'steps') {
    scroll.reveal = false;
  } else {
    showSummary(scroll);
  }
}

/**
 * Restoring a page is a Back operation. A replacement, a new tab or closing to the map
 * must never resurrect the previous view. An editor or settings only obscures its parent.
 */
export function createTaskHistory(initial: TaskState, restored?: readonly TaskPage[]) {
  // Two searches can have identical paths and unrelated scroll positions.
  // Keep the covered pages out of Android's snapshot of the visible task.
  const covered = new WeakMap<SearchParent, TaskPage[]>();
  let parent = searchParent(initial);
  let pages = taskPath(initial).map((key, index) => {
    const page = restored?.[index];
    return page?.key === key ? page : newPage(key);
  });
  const current = () => pages[pages.length - 1]!;
  return {
    current,
    pages: () => pages,
    move(next: TaskState, view: CameraBookmark): CameraBookmark | undefined {
      const keys = taskPath(next);
      const previousParent = parent;
      parent = searchParent(next);
      if (parent !== previousParent) {
        const saved = previousParent && returningTo(previousParent, next) && covered.get(previousParent);
        if (saved) {
          pages = saved;
          const before = current().view;
          if (!before || view.exploration === undefined || before.exploration === view.exploration) return before;
          // A pan or Locate during the lookup wins. Keep the original
          // reference for distances and for "Cerca in questa zona".
          const { searchCenter } = before;
          return { ...view, searchCenter, areaChanged: leftSearchArea(view.center, searchCenter, view.zoom) };
        }
        if (parent) {
          current().view = view;
          covered.set(parent, pages);
        }
        pages = keys.map(newPage);
        return;
      }
      let shared = 0;
      while (shared < keys.length && keys[shared] === pages[shared]?.key) shared++;
      if (shared === pages.length && shared === keys.length) return;
      const back = shared === keys.length;
      const previous = current().key;
      if (shared === pages.length) current().view = view;
      pages = [...pages.slice(0, shared), ...keys.slice(shared).map(newPage)];
      if (!back || previous === 'settings' || previous.startsWith('editor:')) return;
      if (current().key !== 'browse') return current().view;
      // Inspect a label from the bare map and leave exactly where you started.
      // An intervening pan, rotation, zoom or Locate keeps the new view.
      if ((previous.startsWith('place:') || previous.startsWith('stop:')) &&
          view.exploration !== undefined && current().view?.exploration === view.exploration) return current().view;
    },
  };
}
