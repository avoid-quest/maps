import { distinctSnap, SHEET_SNAPS, type SheetHeights, type SheetSnap } from '../../ui/sheet-snaps';
import { boardingLabel } from '../map/map-selection';
import { needsFullWidthName } from '../places/place-detail-model';
import { hasTaskAboveRoot, searchRoot, selectedPlace, sheetVisible, taskReducer, topTask, type TaskState } from './task-model';

export { SHEET_SNAPS, type SheetHeights, type SheetSnap };

/**
 * Space kept above the fully expanded sheet, in dp from the safe-area top: the search bar row
 * (8 + 48 + 8 = 64), the sheet's own bottom inset (8, which the library subtracts from the top) and
 * a 4 dp gap, so "full" sits just under the search bar.
 */
export const SHEET_TOP_RESERVE = 76;
const MIN_HEIGHT = 120;

const rank = (snap: SheetSnap) => SHEET_SNAPS.indexOf(snap);

export function placeNameInBody(tasks: TaskState, width: number, fontScale: number): boolean {
  const top = topTask(tasks);
  return top.kind === 'place' && !top.place.id.startsWith('point:') &&
    needsFullWidthName(top.place.name, width, fontScale, sheetHeaderNavigation(tasks).back);
}

/** Leave the primary action visible when a long title moves below the
 * header, even with hours, or an address and a separate position warning. */
export function peekContentHeight(tasks: TaskState, hasSearch: boolean, width: number, fontScale: number): number {
  if (placeNameInBody(tasks, width, fontScale)) return 272;
  const search = searchRoot(tasks);
  return search?.inputOpen && !hasSearch && !selectedPlace(tasks) && !hasTaskAboveRoot(tasks) ? 152 : 220;
}

/** Leave room for a direction as well as a departure time. The stop
 * code, actions and service status can each wrap at large font sizes.
 * Size once, before the schedule or live data arrive, keeping a strip
 * of map for the platform marker and location controls. */
export function stopBoardHeight(availableHeight: number, fontScale: number) {
  const minimum = 320 + Math.round(160 * Math.min(1, Math.max(0, fontScale - 1)));
  return Math.min(minimum, Math.max(0, availableHeight - 124));
}

/**
 * Fixed heights per task and window, so asynchronous content never moves the sheet. A smaller window
 * (keyboard, split screen) shrinks the upper snaps first and never inverts their order.
 */
export function sheetHeights({ availableHeight, fontScale, peekContent, searchBar = true, minimumHalf = 0, peekHeight }: {
  availableHeight: number; fontScale: number; peekContent: number; searchBar?: boolean; minimumHalf?: number; peekHeight?: number;
}): SheetHeights {
  // Whole dp: the library unlocks content scrolling only when the sheet position equals its top
  // detent exactly (a float comparison); integer snaps keep that comparison exact.
  const full = Math.max(MIN_HEIGHT, Math.floor(availableHeight - (searchBar ? SHEET_TOP_RESERVE : 16)));
  // Keep the number of native detents constant. Gorhom reads the new index before
  // Reanimated publishes the new detents when Android closes the keyboard.
  const gap = Math.min(44, Math.max(1, Math.floor((full - MIN_HEIGHT) / 2)));
  const peek = Math.min(full - gap * 2, Math.max(MIN_HEIGHT, peekHeight ?? Math.round(peekContent * Math.min(Math.max(fontScale, 1), 1.5))));
  const half = Math.min(full - gap, Math.max(peek + gap, minimumHalf, Math.round(availableHeight * 0.5)));
  return { peek, half, full };
}

/** Where a task opens: content-first tasks (results, stops, routes) share the screen; a place peeks. */
export function defaultSnap(tasks: TaskState): SheetSnap {
  const top = topTask(tasks);
  switch (top.kind) {
    // Layer switches show their effect on the map beside them.
    case 'settings': return top.page === 'layers' ? 'half' : 'full';
    // The operator disclosure or first trains should be reachable in the
    // initial viewport. The map can still be uncovered with one tap.
    case 'station': return 'full';
    case 'roadSteps': return top.index === undefined ? 'full' : 'peek';
    case 'place': return boardingLabel(top.place) ? 'half' : 'peek';
    // Shortcut chips wrap to three rows on most phones. Keep them within
    // reach on Android Back and when the user has a hardware keyboard.
    case 'search': return 'half';
    case 'browse': return 'peek';
    // Searching for an endpoint needs room for results above the keyboard.
    case 'planner': return top.editing ? 'full' : 'half';
    default: return 'half';
  }
}

export const resolveSnap = (requested: SheetSnap | null, fallback: SheetSnap): SheetSnap => requested ?? fallback;
export function nextSnapUp(snap: SheetSnap): SheetSnap { return SHEET_SNAPS[Math.min(rank(snap) + 1, SHEET_SNAPS.length - 1)]!; }
export function nextSnapDown(snap: SheetSnap): SheetSnap { return SHEET_SNAPS[Math.max(rank(snap) - 1, 0)]!; }
/**
 * The header control: expand to the next visibly taller snap, or from the top return to the task's
 * resting height (or the next lower one when the task rests at the top). Snaps sharing a height in a
 * short window are skipped so the control always moves the sheet.
 */
export function toggledSnap(snap: SheetSnap, fallback: SheetSnap, heights?: SheetHeights): SheetSnap {
  const sizes = heights ?? { peek: 0, half: 1, full: 2 };
  const up = distinctSnap(sizes, snap, 1);
  if (up !== snap) return up;
  if (sizes[fallback] < sizes[snap]) return fallback;
  return distinctSnap(sizes, snap, -1);
}

/** Whether the explicit control expands (true) or reduces (false) the sheet from `snap`. */
export function toggleExpands(snap: SheetSnap, fallback: SheetSnap, heights?: SheetHeights): boolean {
  const sizes = heights ?? { peek: 0, half: 1, full: 2 };
  return sizes[toggledSnap(snap, fallback, heights)] > sizes[snap];
}

/**
 * Android Back after the keyboard and active guidance: a sheet the user raised above its resting
 * height comes down first, then the task stack unwinds, and only the bare map exits the app.
 */
export type SheetBackStep = 'collapse' | 'task' | 'exit';
export function sheetBackStep(tasks: TaskState, snap: SheetSnap, resting: SheetSnap, heights?: SheetHeights | null): SheetBackStep {
  const raised = heights ? heights[snap] > heights[resting] : rank(snap) > rank(resting);
  if (sheetVisible(tasks) && raised) return 'collapse';
  if (!sheetVisible(tasks)) return 'exit';
  return 'task';
}

/**
 * The sheet header's way out. Close always returns to the map; Back appears only when the task
 * beneath is something other than the map, so the two controls never do the same thing.
 */
export function sheetHeaderNavigation(tasks: TaskState): { back: boolean; close: true } {
  const beneath = taskReducer(tasks, { type: 'closeTopTask' });
  return { back: hasTaskAboveRoot(tasks) && sheetVisible(beneath), close: true };
}

/**
 * Expanding to full with the header control dismisses the keyboard so the whole sheet shows. A
 * height the sheet library reports never does: when the keyboard opens over a sheet it reports its
 * highest snap, and dismissing then blurred the search field the user had just tapped.
 */
export function dismissesKeyboard(current: SheetSnap | null, next: SheetSnap, explicit: boolean): boolean {
  return explicit && next === 'full' && current !== 'full';
}
