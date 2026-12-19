import { useCallback } from 'react';
import { Keyboard } from 'react-native';
import type { DeviceLocation } from '../map/useDeviceLocation';
import type { MapCamera } from '../map/useMapCamera';
import type { Search } from '../search/useSearch';
import { createFeatureContext } from './feature-context';
import type { SheetState } from './sheet';
import { hasTaskAboveRoot, searchParent, topTask, type RootTab, type SavedSection, type SettingsPage } from './task-model';
import type { TaskModel } from './useTaskModel';

export interface ShellActions {
  /** Starts a root task from the map, closing everything else. */
  openTab(tab: RootTab): void;
  showSaved(section: SavedSection): void;
  /** Returns to the unselected map. */
  closeTask(): void;
  /** The sheet's back arrow. */
  closeTopTask(): void;
  toggleSettings(): void;
  openSettingsPage(page: SettingsPage): void;
  /** The map's layers button. */
  toggleLayers(): void;
}

export function useShellController({ tasks, camera, location, sheet, search }: {
  tasks: TaskModel; camera: MapCamera; location: DeviceLocation; sheet: SheetState; search: Search;
}): ShellActions {
  const { dispatch, getState } = tasks;
  const openTab = useCallback((tab: RootTab) => {
    camera.touch();
    sheet.collapse();
    if (tab === 'browse') search.clear();
    if (tab === 'transit') camera.searchHere();
    location.cancel();
    Keyboard.dismiss();
    dispatch({ type: 'openTab', tab });
  }, [camera, sheet, search, location, dispatch]);
  const closeTask = useCallback(() => {
    openTab('browse');
    search.inputRef.current?.blur();
  }, [openTab, search.inputRef]);
  const closeTopTask = useCallback(() => {
    const state = getState();
    if (!hasTaskAboveRoot(state)) {
      if (!searchParent(state)) { closeTask(); return; }
      Keyboard.dismiss();
      search.inputRef.current?.blur();
    }
    const top = topTask(state);
    // Closing the endpoint editor keeps the planner and any pending origin fix.
    if (top.kind === 'planner' && !top.editing) location.cancel();
    dispatch({ type: 'closeTopTask' });
  }, [getState, closeTask, location, dispatch, search.inputRef]);
  const toggleSettings = useCallback(() => {
    Keyboard.dismiss();
    dispatch({ type: 'toggleSettings' });
  }, [dispatch]);
  const toggleLayers = useCallback(() => {
    Keyboard.dismiss();
    dispatch({ type: 'toggleLayers' });
  }, [dispatch]);
  const showSaved = useCallback((section: SavedSection) => dispatch({ type: 'savedSection', section }), [dispatch]);
  const openSettingsPage = useCallback((page: SettingsPage) => dispatch({ type: 'openSettingsPage', page }), [dispatch]);
  return { openTab, showSaved, closeTask, closeTopTask, toggleSettings, openSettingsPage, toggleLayers };
}

export const [ShellActionsProvider, useShellActions] = createFeatureContext<ShellActions>('ShellActions');
