import { requireOptionalNativeModule } from 'expo';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import type { MapCamera } from '../map/useMapCamera';
import type { Planner } from '../planner/usePlanner';
import type { Search } from '../search/useSearch';
import type { Transit } from '../transit/useTransit';
import type { SheetState } from './sheet';
import { encodeTask, resumeTask } from './task-resume';
import type { TaskModel } from './useTaskModel';

interface NativeTask {
  takeRestored(): string | null;
  stage(snapshot: string | null): void;
}
const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeTask>('AvoidTask') : null;

export function useRestoredTask() {
  const [initial, release] = useState(() => {
    try { return resumeTask(native?.takeRestored() ?? null); }
    catch { return undefined; }
  });
  // Each feature takes ownership of its own initial data at mount.
  useEffect(() => { if (initial) release(undefined); }, [initial]);
  return initial;
}

/** Stage while visible, before Android freezes the activity. Also flush on
 * background so a last edit or scroll between commits survives. No I/O. */
export function useTaskRecovery({ tasks, camera, sheet, search, planner, transit, navigating }: {
  tasks: TaskModel; camera: MapCamera; sheet: SheetState; search: Search; planner: Planner; transit: Transit; navigating: boolean;
}) {
  const latest = useRef(() => {});
  useLayoutEffect(() => {
    latest.current = () => {
      if (!native) return;
      const snapshot = navigating || !camera.canResume() ? null : encodeTask({
        state: tasks.state, view: camera.bookmark(), pages: sheet.pages(), query: search.query, editor: planner.editor.text,
        filters: transit.filters, railEvent: transit.rail.event, preview: planner.routes.preview,
      });
      try { native.stage(snapshot); } catch { /* Optional recovery never blocks the foreground app. */ }
    };
  });
  const enabled = !navigating && camera.canResume() && (tasks.state.root.kind !== 'browse' || tasks.state.details.length > 0);
  useEffect(() => {
    if (!native) return;
    if (!enabled) { latest.current(); return; }
    const timer = setTimeout(() => latest.current(), 160);
    return () => clearTimeout(timer);
  }, [enabled, tasks.state, camera.viewCenter, camera.searchCenter, camera.areaChanged, sheet.requested,
    search.query, planner.editor.text, planner.routes.route, planner.routes.retainedSelection, transit.filters, transit.rail.event]);
  return latest;
}
