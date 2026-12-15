import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import { Keyboard, type TextInput } from 'react-native';
import type { Coordinate, Place, SearchPolicy, SearchResult } from '../../domain/types';
import { searchHistory } from '../../services/search-history';
import type { TransitSearch } from '../../services/transit-search';
import type { PinNames } from '../../services/pin-names';
import { createFeatureContext } from '../app/feature-context';
import type { SheetState } from '../app/sheet';
import { hasTaskAboveRoot, returningTo, searchParent, searchRoot, topTask, type SearchParent } from '../app/task-model';
import { useTaskTransitions, type TaskModel } from '../app/useTaskModel';
import type { DeviceLocation } from '../map/useDeviceLocation';
import type { MapCamera } from '../map/useMapCamera';
import { canFrameLocalResult, initialSearchFrame, searchFrameReducer } from './search-frame';
import { showsSearch } from './search-rows';
import { usePlaceResults } from './usePlaceResults';

export interface Search {
  inputRef: RefObject<TextInput | null>;
  /** Typed text, owned here rather than by the task model. */
  query: string;
  category: string;
  /** Typed text, else the chosen category. */
  term: string;
  /** Stable centre of the current search, including named areas and explicit nearby requests. */
  center: Coordinate;
  /** The user chose the visible map instead of the previous area or device position. */
  searchArea(): void;
  /** Reveal existing pins without changing the search area or submitting the text. */
  showOnMap(): void;
  /** The term is long enough to show results. */
  hasSearch: boolean;
  result: SearchResult;
  /** GTT stops and lines named by the typed text (bundled catalog, never sent anywhere). */
  transit: TransitSearch;
  policy: SearchPolicy;
  searching: boolean;
  /** The local answer for the latest edit is not ready yet. */
  typing: boolean;
  onlinePaused: boolean;
  error: string;
  /**
   * A submitted search or chosen category the map should frame once: `settled` turns true when the
   * requested result is ready to frame. Editing or clearing withdraws it.
   */
  frame: { key: string; settled: boolean } | null;
  focus(): void;
  /** Show a received name or address locally, without pressing Search on the user's behalf. */
  openLocalQuery(value: string, center?: Coordinate): void;
  /** Refine a selected street locally. Leave the insertion point ready for a house number. */
  findHouseNumber(street: Place): void;
  inputLaidOut(): void;
  changeQuery(value: string): void;
  chooseCategory(category: string): void;
  /** Submits the field. `text` is the submit event's own text, which can be newer than the rendered query. */
  submit(text?: string): void;
  /** Search again for a text from the history, as if typed and submitted. */
  runQuery(text: string): void;
  retry(): void;
  /** Cancels pending network work when the app is backgrounded, preserving finished rows. */
  suspend(): void;
  /** Clears text and category, keeping the field open for the next search. */
  clearQuery(): void;
  /** Clears typed text; closing the search task is a shell action. */
  clear(): void;
}

/** Local results immediately, then online results when the search policy allows them. */
export function useSearch({ tasks, camera, location, sheet, appActive, navigationVisible, saved, pinNames, initialQuery }: {
  pinNames?: PinNames | null;
  initialQuery?: string;
  tasks: TaskModel; camera: MapCamera; location: DeviceLocation; sheet: SheetState; appActive: boolean; navigationVisible: boolean;
  saved: readonly Place[];
}): Search {
  const [query, setRenderedQuery] = useState(initialQuery ?? '');
  // The text as of the latest change, ahead of the render that commits it: Android can deliver the
  // submit key before React re-renders after the last keystroke.
  const typed = useRef(query);
  const setQuery = useCallback((value: string) => { typed.current = value; setRenderedQuery(value); }, []);
  // Android may have restored unsubmitted text or imported it from another app.
  // Even edits to that text stay local until submission or clearing the field.
  const [resumed, setResumed] = useState(!!initialQuery);
  const inputRef = useRef<TextInput>(null);
  const pendingCivic = useRef(false);
  const [coveredQueries] = useState(() => new WeakMap<SearchParent, string>());
  const category = searchRoot(tasks.state)?.category ?? '';
  const active = topTask(tasks.state).kind === 'search' && appActive && !navigationVisible;
  const term = query.trim() || category;
  const { center, areaQuery, result, transit, policy, searching, typing, onlinePaused, localLeader, error, retry, submit: flush, suspend } = usePlaceResults(
    query.trim(), camera.searchCenter, active, saved, category, location, resumed, pinNames,
  );
  const hasSearch = showsSearch(term, transit);
  const [frameState, dispatchFrame] = useReducer(searchFrameReducer, initialSearchFrame);
  const pending = frameState.pending;
  useEffect(() => {
    if (!active || !pending || pending.settled) return;
    if (searching) {
      // An incoming link frames its local matches without submitting its text.
      if (!resumed) flush();
      if (!canFrameLocalResult(term, localLeader)) return;
    }
    dispatchFrame({ type: 'settled', revision: pending.revision });
  }, [active, pending, searching, resumed, flush, term, localLeader]);

  useTaskTransitions(tasks, (previous, next) => {
    if (topTask(previous).kind === 'search' && topTask(next).kind !== 'search') {
      pendingCivic.current = false;
      suspend();
      dispatchFrame({ type: 'cancel' });
    }
    const before = searchParent(previous), after = searchParent(next);
    if (before && before !== after && returningTo(before, next)) {
      // Even if the original query was submitted, Back is not a request
      // to send it again. The local rows and explicit lookup remain usable.
      const restored = coveredQueries.get(before) ?? '';
      location.cancel();
      setQuery(restored);
      setResumed(!!restored);
    } else {
      if (after && after !== before && searchRoot(previous)) coveredQueries.set(after, query);
      if (searchRoot(previous) && !searchRoot(next)) { setQuery(''); setResumed(false); }
    }
  });

  const { dispatch, getState } = tasks;
  const owner = searchParent(tasks.state);
  const ownsField = useCallback(() => {
    // A native event can arrive just after Back, including a submit from
    // a removed field. It must not change or disclose the restored query.
    const state = getState();
    return !hasTaskAboveRoot(state) && searchParent(state) === owner;
  }, [getState, owner]);
  const focus = useCallback(() => {
    if (!ownsField()) return;
    camera.touch();
    location.cancel();
    if (!searchRoot(getState())) camera.searchHere();
    dispatch({ type: 'focusSearch' });
  }, [camera, location, dispatch, getState, ownsField]);
  const beginLocalQuery = useCallback(() => {
    const state = getState();
    const top = topTask(state);
    // Imported text starts on the bare map. Only a lookup offered by
    // an existing detail or saved list can cover the source task.
    dispatch({ type: top.kind === 'browse' || top.kind === 'search' ? 'editQuery' : 'followUpSearch' });
    if (state === getState()) return false;
    pendingCivic.current = false;
    suspend();
    location.cancel();
    setResumed(true);
    sheet.collapse();
    return true;
  }, [getState, dispatch, suspend, location, sheet]);
  const openLocalQuery = useCallback((value: string, center?: Coordinate) => {
    if (!beginLocalQuery()) return;
    Keyboard.dismiss();
    camera.touch();
    if (center) camera.focus(center);
    camera.searchHere();
    setQuery(value);
    dispatchFrame({ type: 'request' });
  }, [camera, beginLocalQuery, setQuery]);
  const refocus = useCallback(() => {
    const target = getState().root;
    requestAnimationFrame(() => {
      const top = topTask(getState());
      if (top === target && top.kind === 'search' && top.inputOpen && !top.category) inputRef.current?.focus();
    });
  }, [getState]);
  // A new native field can have a ref and still be 0×0. Android discards
  // showSoftInput before its first layout, even when it accepts key events.
  const inputLaidOut = useCallback(() => {
    if (!pendingCivic.current) return;
    pendingCivic.current = false;
    refocus();
  }, [refocus]);
  const findHouseNumber = useCallback((street: Place) => {
    if (street.kind !== 'street' || !street.name.trim() || !beginLocalQuery()) return;
    setQuery(street.name.trim() + ' ');
    dispatchFrame({ type: 'cancel' });
    // The street's town may differ from both the previous list and the
    // current viewport. A new search owns its own reference and scroll.
    camera.searchHere(street.coordinate);
    pendingCivic.current = true;
  }, [camera, beginLocalQuery, setQuery]);
  const changeQuery = useCallback((value: string) => {
    if (!ownsField()) return;
    location.cancel();
    camera.touch();
    // Panning by itself never sends a request. A new search should use the visible area,
    // including after clearing a submitted city search that moved the viewport.
    if (camera.areaChanged || pending?.settled || !value.trim()) camera.searchHere();
    if (!value.trim()) setResumed(false);
    setQuery(value);
    dispatchFrame({ type: 'cancel' });
    const root = searchRoot(getState());
    if (!root?.inputOpen || root.category) dispatch({ type: 'editQuery' });
  }, [camera, location, getState, dispatch, pending, ownsField, setQuery]);
  const chooseCategory = useCallback((next: string) => {
    Keyboard.dismiss();
    sheet.collapse();
    setResumed(false);
    setQuery('');
    dispatch({ type: 'chooseCategory', category: next });
    camera.searchHere();
    location.cancel();
    dispatchFrame({ type: 'request' });
  }, [camera, location, sheet, dispatch, setQuery]);
  const submitText = useCallback((text: string, fresh = false) => {
    if (!ownsField()) return;
    Keyboard.dismiss();
    sheet.collapse();
    // An explicit search outranks a pending Locate: a late first fix must not move the map.
    location.cancel();
    setResumed(false);
    if (camera.areaChanged) camera.searchHere();
    else if (error && !fresh) retry();
    dispatchFrame({ type: 'request' });
    // Stays on the device; a no-op when the history is off.
    void searchHistory.record({ kind: 'query', text });
  }, [camera, location, sheet, error, retry, ownsField]);
  const submit = useCallback((text?: string) => submitText(text ?? typed.current), [submitText]);
  const clearQuery = useCallback(() => {
    if (!ownsField()) return;
    changeQuery('');
    const field = inputRef.current;
    if (field?.isFocused() && !Keyboard.isVisible()) field.blur();
    refocus();
  }, [changeQuery, refocus, ownsField]);
  const runQuery = useCallback((text: string) => {
    changeQuery(text);
    submitText(text, true);
  }, [changeQuery, submitText]);
  const clear = useCallback(() => { suspend(); setQuery(''); dispatchFrame({ type: 'cancel' }); }, [suspend, setQuery]);
  const searchArea = useCallback(() => {
    if (areaQuery) setQuery(areaQuery);
    dispatchFrame({ type: 'cancel' });
  }, [areaQuery, setQuery]);
  const showOnMap = useCallback(() => {
    if (!ownsField() || topTask(getState()).kind !== 'search') return;
    location.cancel();
    camera.touch();
    // Drop a pending "search this area" prompt while keeping both the
    // original ranking and the online permission of the visible results.
    camera.searchHere(camera.searchCenter);
    sheet.request('peek', { explicit: true });
    dispatchFrame({ type: 'showCurrent' });
  }, [ownsField, getState, location, camera, sheet]);
  const frame = useMemo(() => frameState.pending ? { key: `results:${frameState.pending.revision}`, settled: frameState.pending.settled } : null, [frameState.pending]);
  return { inputRef, inputLaidOut, query, category, term, center, searchArea, showOnMap, hasSearch, result, transit, policy, searching, typing, onlinePaused, error, frame, focus, openLocalQuery, findHouseNumber, changeQuery, chooseCategory, submit, runQuery, retry, suspend, clearQuery, clear };
}

export const [SearchProvider, useSearchContext] = createFeatureContext<Search>('Search');
