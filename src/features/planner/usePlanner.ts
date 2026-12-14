import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Keyboard } from 'react-native';
import type { Coordinate, Place, RouteStep, TransitTime, TravelMode } from '../../domain/types';
import { navigationLocationForReplan } from '../../domain/navigation';
import { pointAsPlace } from '../../services/coordinate-query';
import { diagnostics } from '../../services/diagnostics';
import { disputedEndpoint } from '../../services/saved-journey-check';
import { journeyKey, savedTravel, type SavedJourney, type SavedTravelSnapshot } from '../../services/saved-travel';
import { createFeatureContext } from '../app/feature-context';
import type { ResumedTask } from '../app/task-resume';
import type { SheetState } from '../app/sheet';
import { mapEndpoint, plannerTask, topTask, type PlannerEndpoint, type PlannerTask, type TaskState } from '../app/task-model';
import { useTaskTransitions, type TaskModel } from '../app/useTaskModel';
import { IMPRECISE_ORIGIN, originUnavailableMessage, usableForOrigin } from '../map/browsing-fix';
import type { DeviceLocation } from '../map/useDeviceLocation';
import type { MapCamera } from '../map/useMapCamera';
import type { NavigationModel } from '../navigation/useNavigation';
import { routeQueryKey } from './route-state';
import { guidanceStart } from './transit-journey';
import { useRoutePlans } from './useRoutePlans';

export interface Planner {
  /** The open planning task, including its origin step. */
  task: PlannerTask | null;
  mode: TravelMode;
  transitTime: TransitTime;
  routes: ReturnType<typeof useRoutePlans>;
  /** Kept outside the task reducer so editing doesn't create a new navigation step. */
  editor: { text: string; resumed: boolean };
  editText(text: string): void;
  submitEditor(): void;
  steps: readonly RouteStep[];
  openSteps(): void;
  inspectStep(index: number): void;
  /** A saved copy with the same endpoints, mode and departure, possibly older. */
  matchingJourney: SavedJourney | undefined;
  savedJourney: SavedJourney | undefined;
  journeyBusy: boolean;
  savedTravel: SavedTravelSnapshot;
  /** Identifies a requested planning frame; refreshes keep the same key. */
  fitKey: string | undefined;
  beginRoute(destination?: Place, mode?: TravelMode): Promise<void>;
  pickEndpointOnMap(endpoint: PlannerEndpoint): void;
  /** Commit a tap only while this planner owns the map. */
  choosePoint(coordinate: Coordinate, place?: Place, coveredByPlanner?: boolean): void;
  cancelOriginPicking(): void;
  /** Opens the search for the origin or the destination. */
  editEndpoint(endpoint: PlannerEndpoint): void;
  closeEndpointEditor(): void;
  clearEndpointWarning(): void;
  /** True when the editor accepts the searched or saved place. */
  chooseEndpoint(place: Place): boolean;
  /** Exchanges origin and destination once the origin is settled. */
  swapEndpoints(): void;
  setMode(mode: TravelMode): void;
  submitTransitTime(value: TransitTime): void;
  selectJourney(id: string): void;
  saveJourney(): Promise<boolean>;
  removeJourney(journey: SavedJourney): Promise<boolean>;
  clearUnavailableJourneys(): Promise<void>;
  restoreJourney(journey: SavedJourney): void;
  /** Hands the selected preview to native guidance. */
  startGuidance(): void;
  /** Stops transit guidance and plans again from its last accepted position. */
  replanFromNavigation(): Promise<void>;
  /** Stops route requests synchronously, before React renders. */
  suspend(): void;
}

function plannerQuery(state: TaskState): string | null {
  const planner = plannerTask(state);
  return planner?.origin.ready
    ? routeQueryKey({ from: planner.origin.coordinate, to: planner.destination.coordinate, ...state.travel }) : null;
}

export function usePlanner({ tasks, camera, location, navigation, sheet, appActive, suspendBoard, initial }: {
  tasks: TaskModel; camera: MapCamera; location: DeviceLocation; navigation: NavigationModel;
  sheet: SheetState; appActive: boolean; suspendBoard: () => void;
  initial?: ResumedTask;
}): Planner {
  const task = plannerTask(tasks.state);
  const { mode, transitTime } = tasks.state.travel;
  // The planner already suspends on a pending origin. An unrelated browsing
  // fix (e.g. on resume) cannot block or cancel a manually chosen route.
  const travel = useSyncExternalStore(savedTravel.subscribe, savedTravel.getSnapshot, savedTravel.getSnapshot);
  const routes = useRoutePlans(tasks, appActive && !navigation.visible, travel.journeys, initial?.routes);
  const [editor, setEditor] = useState(() => ({ text: initial?.editor ?? '', resumed: !!initial?.editor }));
  // A native submit can arrive after the field unmounts and even after
  // the same endpoint has reopened. Only its current owner may send text.
  const field = useRef(0);
  const generation = field.current;
  const ownsField = useCallback(() => field.current === generation, [generation]);
  // Keep the entire restored draft local, including corrections. A new search
  // after clearing, or an explicit submission, follows the normal preference.
  const editText = useCallback((text: string) => {
    if (ownsField()) setEditor(previous => ({ text, resumed: previous.resumed && !!text.trim() }));
  }, [ownsField]);
  const submitEditor = useCallback(() => {
    if (ownsField()) setEditor(previous => ({ ...previous, resumed: false }));
  }, [ownsField]);
  useTaskTransitions(tasks, (previous, next) => {
    const before = plannerTask(previous), after = plannerTask(next);
    if (before?.session !== after?.session || before?.editing !== after?.editing || before?.mapPick !== after?.mapPick) field.current++;
    if (!before?.editing && !before?.keepDraft) return;
    const endpoint = before.editing ?? before.mapPick;
    if (after?.session !== before.session || endpoint !== (after.editing ?? (after.keepDraft ? after.mapPick : undefined))) {
      setEditor({ text: '', resumed: false });
    } else if (after.keepDraft && !before.keepDraft) {
      // Returning from the picker must never repeat an earlier lookup.
      setEditor(previous => ({ ...previous, resumed: true }));
    }
  });
  const { suspend, refresh, select, restore, owns } = routes;

  const { dispatch, getState } = tasks;
  const { cancel: cancelLocation } = location;
  const session = task?.session;
  useEffect(() => {
    if (session && navigation.snapshot.status === 'navigating') dispatch({ type: 'guidanceStarted', session });
  }, [session, navigation.snapshot.status, dispatch]);
  const route = routes.route;
  const steps = useMemo(() => route && route.mode !== 'transit' ? route.legs.flatMap(leg => leg.steps) : [], [route]);
  const openSteps = useCallback(() => {
    if (steps.length) dispatch({ type: 'openSteps' });
  }, [steps, dispatch]);
  const inspectStep = useCallback((index: number) => {
    const step = steps[index];
    if (!step?.coordinate || topTask(getState()).kind !== 'roadSteps') return;
    cancelLocation();
    dispatch({ type: 'showStep', index });
    camera.focus(step.coordinate);
  }, [camera, steps, getState, dispatch, cancelLocation]);
  // A failed Start's message belongs to that attempt: a new query, mode or selected alternative
  // clears it, so it never lingers beside a different plan (or a later, unrelated Avvia).
  const planKey = `${plannerQuery(tasks.state) ?? ''}|${route?.id ?? ''}`;
  const { dismissError } = navigation;
  useEffect(() => { dismissError(); }, [planKey, dismissError]);
  const query = task ? { from: task.origin.coordinate, to: task.destination.coordinate, mode, transitTime } : null;
  const key = query && route ? journeyKey({ query, plan: route }) : undefined;
  const matchingJourney = key ? travel.journeys.find(item => journeyKey(item) === key) : undefined;
  const savedJourney = matchingJourney && matchingJourney.plan.id === route?.id
    && matchingJourney.plan.fetchedAt === route.fetchedAt ? matchingJourney : undefined;
  // A restored preview must not resurrect a removed trip on process recreation.
  const missingSource = routes.savedSourceKey && travel.journeyStatus === 'ready'
    && !travel.journeys.some(item => journeyKey(item) === routes.savedSourceKey);
  useLayoutEffect(() => {
    // Let the *current* view react to committed storage. A delayed removal
    // cannot dismiss a new plan or leave a deleted departure open.
    if (missingSource && plannerTask(getState())?.session === session && plannerQuery(getState()) === plannerQuery(tasks.state)) {
      cancelLocation();
      dispatch({ type: 'closeDetails' });
    }
  }, [missingSource, session, tasks.state, getState, cancelLocation, dispatch]);
  const fitKey = query && task?.origin.ready ? `${routeQueryKey(query)}:${camera.frameRevision}` : undefined;

  const [journeyBusy, setJourneyBusy] = useState(false);
  const saveJourney = useCallback(async () => {
    if (!route || !task || journeyBusy || routes.retainedSelection || routes.loading) return false;
    setJourneyBusy(true);
    try {
      return await savedTravel.saveJourney({
        query: { from: task.origin.coordinate, to: task.destination.coordinate, mode, transitTime },
        originLabel: task.origin.label, destinationLabel: task.destination.name, plan: route,
      });
    } finally { setJourneyBusy(false); }
  }, [route, task, journeyBusy, routes.retainedSelection, routes.loading, mode, transitTime]);
  const removeJourney = useCallback(async (item: SavedJourney) => {
    if (journeyBusy || !savedTravel.getSnapshot().journeys.includes(item)) return false;
    setJourneyBusy(true);
    try { return await savedTravel.removeJourney(item); }
    finally { setJourneyBusy(false); }
  }, [journeyBusy]);
  const clearUnavailableJourneys = useCallback(async () => {
    if (journeyBusy || savedTravel.getSnapshot().journeyStatus !== 'unavailable') return;
    setJourneyBusy(true);
    try { await savedTravel.clearJourneys(); }
    finally { setJourneyBusy(false); }
  }, [journeyBusy]);

  const acquireOrigin = useCallback(async () => {
    const outcome = await location.acquire();
    if (!outcome) return;
    if ('coordinate' in outcome && usableForOrigin(outcome, Date.now())) dispatch({ type: 'originLocated', coordinate: outcome.coordinate });
    else {
      dispatch({ type: 'originLocateFailed' });
      location.setMessage('coordinate' in outcome ? originUnavailableMessage(outcome, Date.now()) : 'Posizione non aggiornata. Riprova oppure scegli il punto di partenza sulla mappa.');
    }
  }, [location, dispatch]);
  const beginRoute = useCallback(async (destination?: Place, travelMode?: TravelMode) => {
    Keyboard.dismiss();
    const hasFix = location.usableForDistances;
    // With location already granted, start from a fresh device fix as other map apps do.
    // Without a grant, the user chooses: Locate asks for permission, or a map or search origin.
    const useDevice = hasFix || location.authorized;
    // Any earlier request must not settle this planner's origin.
    location.cancel();
    dispatch({ type: 'beginRoute', destination, mode: travelMode, viewport: camera.viewport(), locating: useDevice });
    if (!useDevice) {
      if (location.coordinate) location.setMessage(IMPRECISE_ORIGIN);
      return;
    }
    await acquireOrigin();
  }, [location, camera, dispatch, acquireOrigin]);
  // Android recreated the app around a plan from the device position.
  const resumedLocating = useRef(plannerTask(tasks.state)?.originStep === 'locating' && !!initial);
  useEffect(() => {
    if (!resumedLocating.current) return;
    resumedLocating.current = false;
    // Never prompt here: only an existing grant restarts the origin request.
    // The user may choose another origin before Android answers.
    const stillLocating = () => plannerTask(getState())?.originStep === 'locating';
    void location.checkAuthorized().then(granted => {
      if (!stillLocating()) return;
      if (granted) void acquireOrigin(); else dispatch({ type: 'originLocateFailed' });
    }, () => { if (stillLocating()) dispatch({ type: 'originLocateFailed' }); });
  }, [location, acquireOrigin, dispatch, getState]);
  const pickEndpointOnMap = useCallback((endpoint: PlannerEndpoint) => {
    if (!ownsField()) return;
    Keyboard.dismiss();
    location.cancel();
    dispatch({ type: 'pickEndpoint', endpoint, keepDraft: !!editor.text.trim() });
  }, [location, dispatch, editor.text, ownsField]);
  const choosePoint = useCallback((coordinate: Coordinate, place?: Place, coveredByPlanner = false) => {
    const endpoint = mapEndpoint(getState());
    if (!endpoint) return;
    location.cancel();
    if (endpoint === 'destination') dispatch({ type: 'setDestination', place: place ?? pointAsPlace(coordinate, 'Punto scelto sulla mappa') });
    else if (place) dispatch({ type: 'setOriginPlace', place });
    else dispatch({ type: 'setOrigin', coordinate });
    // A valid destination can immediately start picking an origin. Only
    // staying on the same endpoint means the pick was rejected.
    const next = getState();
    if (mapEndpoint(next) === endpoint) return;
    const updated = plannerTask(next);
    if (coveredByPlanner && endpoint === 'destination' && updated && !updated.origin.ready) {
      camera.restoreView({ ...camera.bookmark(), center: updated.destination.coordinate });
    }
    sheet.collapse();
  }, [location, getState, dispatch, camera, sheet]);
  const cancelOriginPicking = useCallback(() => dispatch({ type: 'cancelOriginPicking' }), [dispatch]);
  const editEndpoint = useCallback((endpoint: PlannerEndpoint) => {
    // A pending fix must not replace the origin the user is about to search for.
    if (endpoint === 'origin') location.cancel();
    dispatch({ type: 'editEndpoint', endpoint });
  }, [location, dispatch]);
  const closeEndpointEditor = useCallback(() => {
    if (!ownsField()) return;
    Keyboard.dismiss();
    dispatch({ type: 'closeEndpointEditor' });
  }, [dispatch, ownsField]);
  const chooseEndpoint = useCallback((place: Place) => {
    if (!ownsField()) return false;
    const editing = plannerTask(getState())?.editing;
    if (!editing) return false;
    if (editing === 'origin') { location.cancel(); dispatch({ type: 'setOriginPlace', place }); }
    else dispatch({ type: 'setDestination', place });
    const updated = plannerTask(getState());
    if (!updated || updated.editing) return false;
    // With no origin there is no route to frame. Show the explicit choice
    // now so a later pan to choose the departure always wins.
    if (editing === 'destination' && !updated.origin.ready) camera.focus(updated.destination.coordinate, updated.destination);
    Keyboard.dismiss();
    sheet.collapse();
    return true;
  }, [getState, location, dispatch, camera, sheet, ownsField]);
  const swapEndpoints = useCallback(() => dispatch({ type: 'swapEndpoints' }), [dispatch]);
  const setMode = useCallback((next: TravelMode) => dispatch({ type: 'setTravelMode', mode: next }), [dispatch]);
  const submitTransitTime = useCallback((value: TransitTime) => {
    if (JSON.stringify(value) === JSON.stringify(getState().travel.transitTime)) refresh();
    else dispatch({ type: 'setTransitTime', transitTime: value });
  }, [getState, refresh, dispatch]);
  const selectJourney = useCallback((id: string) => { select(id); camera.frameRoute(); }, [select, camera]);
  const restoreJourney = useCallback((journey: SavedJourney) => {
    location.cancel();
    Keyboard.dismiss();
    const disputed = disputedEndpoint(journey.destinationLabel, journey.query.to)
      ?? disputedEndpoint(journey.originLabel, journey.query.from);
    if (disputed) {
      camera.touch();
      dispatch({ type: 'openPlace', place: disputed });
      return;
    }
    dispatch({
      type: 'restoreJourney',
      destination: {
        id: 'saved-journey-destination', name: journey.destinationLabel,
        coordinate: journey.query.to, source: journey.plan.source,
        attributions: ['Dati © OpenStreetMap contributors'],
      },
      origin: { coordinate: journey.query.from, label: journey.originLabel },
      travel: { mode: journey.query.mode, transitTime: journey.query.transitTime },
    });
    camera.focus(journey.query.to);
    sheet.collapse();
    restore(getState().sessions, journey);
  }, [location, camera, sheet, restore, dispatch, getState]);
  const startGuidance = useCallback(() => {
    if (routes.offlineCopy) return;
    // Never start the route a swap, mode change or another saved trip has just replaced.
    if (!owns()) { diagnostics.record({ type: 'navigation', state: 'start-ignored' }); return; }
    const start = guidanceStart(mode, route, routes.retainedSelection, task ? { origin: task.origin.coordinate, destination: task.destination.coordinate } : null);
    if (!start) { diagnostics.record({ type: 'navigation', state: 'start-ignored' }); return; }
    // Transit following needs no position: a pending origin fix is simply cancelled, never awaited.
    location.cancel(); suspend(); suspendBoard(); camera.follow();
    if (start.kind === 'transit') void navigation.startTransit(start.options);
    else void navigation.start(start.options);
  }, [owns, route, routes.retainedSelection, routes.offlineCopy, task, location, suspend, suspendBoard, camera, mode, navigation]);
  const replanFromNavigation = useCallback(async () => {
    const current = navigation.snapshot;
    location.cancel();
    suspend(); suspendBoard();
    // Keep preview requests suspended while Stop settles and the new origin is chosen.
    const before = plannerTask(getState());
    dispatch({ type: 'pickOrigin' });
    if (!await navigation.stop()) {
      // Guidance continues; leave the planner beneath it as it was, not awaiting a map tap.
      if (before?.originStep === 'idle' && before.origin.ready) dispatch({ type: 'cancelOriginPicking' });
      return;
    }
    const from = navigationLocationForReplan(current);
    if (from) {
      // The browsing fix is aged by the device clock: date it when it reached the interface.
      const fix = current.location;
      if (fix) location.accept({ coordinate: from, accuracy: fix.accuracyMeters, fixedAt: fix.receivedAt ?? fix.timestamp });
      camera.moveTo(from);
    }
    dispatch({
      type: 'replan', from: from ?? undefined, viewport: camera.viewport(),
      destination: current.destination
        ? { id: 'navigation-destination', name: 'Destinazione del viaggio', coordinate: current.destination, source: 'MATO / 5T', attributions: [] }
        : undefined,
    });
  }, [navigation, location, suspend, suspendBoard, camera, getState, dispatch]);

  return {
    task, mode, transitTime, routes, editor, editText, submitEditor, steps, openSteps, inspectStep, matchingJourney, savedJourney, journeyBusy,
    clearEndpointWarning: () => dispatch({ type: 'clearEndpointWarning' }),
    savedTravel: travel, fitKey,
    beginRoute, pickEndpointOnMap, choosePoint, cancelOriginPicking, editEndpoint, closeEndpointEditor, chooseEndpoint, swapEndpoints, setMode, submitTransitTime, selectJourney,
    saveJourney, removeJourney, clearUnavailableJourneys, restoreJourney, startGuidance, replanFromNavigation, suspend,
  };
}

export const [PlannerProvider, usePlannerContext] = createFeatureContext<Planner>('Planner');
