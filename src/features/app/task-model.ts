import type { Coordinate, Place, Stop, TransitTime, TravelMode } from '../../domain/types';
import { ORIGIN_LABELS, savedEndpointLabel } from '../../domain/route-endpoints';
import { distanceMeters } from '../../services/geo';
import type { RailPilotStation } from '../../services/transitous-stations';

/**
 * Which screen the user is in, as a small stack: one root, the detail tasks opened
 * from it, and settings as an overlay on top. The model owns task choices only.
 * Fetched payloads, GPS samples and per-keystroke search text stay in feature hooks.
 */
export type RootTask =
  | { kind: 'browse' }
  /** `category` is a shortcut choice; typed text lives in the search hook. */
  | { kind: 'search'; category: string; inputOpen: boolean }
  | { kind: 'transit' }
  | { kind: 'saved'; section?: SavedSection };
export type SavedSection = 'places' | 'stops' | 'journey';
export type RootTab = 'browse' | 'transit' | 'saved';

/** idle: origin settled or unset; locating: awaiting a fresh fix; picking: awaiting a map tap. */
export type OriginStep = 'idle' | 'locating' | 'picking';
/** `place` is set when the origin was chosen from search or saved places (or swapped from the destination). */
export interface PlannerOrigin { coordinate: Coordinate; label: string; ready: boolean; place?: Place }
export type PlannerEndpoint = 'origin' | 'destination';
export interface PlannerTask {
  kind: 'planner';
  /** Changes whenever a different planning session replaces this one. */
  session: number;
  destination: Place;
  origin: PlannerOrigin;
  originStep: OriginStep;
  /** The origin or destination field being searched; absent while neither is edited. */
  editing?: PlannerEndpoint;
  /** Explicit map selection is cancellable without changing either endpoint. */
  mapPick?: PlannerEndpoint;
  /** Cancelling a map fallback returns to the populated field. The text belongs to the editor. */
  keepDraft?: true;
  /** Tied to this choice only. A corrective tap or Back clears it. */
  endpointWarning?: string;
  /** A walk opened from a board is a detour, with its own travel options. */
  returnTravel?: TravelChoice;
}
export interface PlaceTask { kind: 'place'; place: Place }
export interface StopTask { kind: 'stop'; stop: Stop }
/** A stop board opened from a journey; closing it returns to its planner. */
export interface JourneyStopTask { kind: 'journeyStop'; stop: Stop }
/** A rail pilot station's board (Transitous), opened from Trasporti. */
export interface StationTask { kind: 'station'; station: RailPilotStation }
/** Directions list and step inspection share the same planning session. */
export interface RoadStepsTask { kind: 'roadSteps'; index?: number }
export type DetailTask = RoadStepsTask | PlaceTask | StopTask | PlannerTask | JourneyStopTask | StationTask;
/** Settings show their groups; privacy, sources, diagnostics and the map layers open as pages above them. */
export type SettingsPage = 'privacy' | 'sources' | 'diagnostics' | 'layers';
export interface SettingsTask { kind: 'settings'; page?: SettingsPage }
export type Task = RootTask | DetailTask | SettingsTask;

export interface TravelChoice { mode: TravelMode; transitTime: TransitTime }
/** A local lookup temporarily covers its source. These parents live only
 * in memory, separate from the active task Android can restore. */
export interface SearchParent {
  root: RootTask;
  details: readonly DetailTask[];
  travel: TravelChoice;
}
const MAX_SEARCH_PARENTS = 4;
export interface TaskState {
  root: RootTask;
  /** Detail tasks in Back order. A journey board may open its own directions. */
  details: readonly DetailTask[];
  settings: boolean;
  /** A page opened from settings; Back returns to the settings list. */
  settingsPage?: SettingsPage;
  /** The page was opened straight from the map (the layers button): Back returns to the map task. */
  settingsDirect?: true;
  /** Independent plans keep the mode. Date and time belong to one planning session. */
  travel: TravelChoice;
  sessions: number;
  searchParents?: readonly SearchParent[];
}

export { ORIGIN_LABELS };

export const initialTaskState: TaskState = {
  root: { kind: 'browse' }, details: [], settings: false,
  travel: { mode: 'walk', transitTime: { kind: 'now' } }, sessions: 0,
};

export type TaskAction =
  /** Changes the root and closes every task above it, including settings. */
  | { type: 'openTab'; tab: RootTab }
  | { type: 'savedSection'; section: SavedSection }
  | { type: 'focusSearch' }
  | { type: 'editQuery' }
  /** Find a civic, verify an address or find a changed stop by name. */
  | { type: 'followUpSearch' }
  | { type: 'chooseCategory'; category: string }
  | { type: 'openPlace'; place: Place }
  | { type: 'openStop'; stop: Stop; fromPlace?: boolean }
  | { type: 'openStation'; station: RailPilotStation; fromPlace?: boolean }
  /** Plans to `destination`, or to the open place. `locating` reflects a usable device position. */
  | { type: 'beginRoute'; destination?: Place; mode?: TravelMode; viewport: Coordinate; locating: boolean }
  | { type: 'restoreJourney'; destination: Place; origin: { coordinate: Coordinate; label: string }; travel: TravelChoice }
  /** Rebuilds a transit planner after guidance stopped; `from` is the last accepted guidance position. */
  | { type: 'replan'; destination?: Place; from?: Coordinate; viewport: Coordinate }
  | { type: 'locateOrigin' }
  | { type: 'originLocated'; coordinate: Coordinate }
  | { type: 'guidanceStarted'; session: number }
  | { type: 'originLocateFailed' }
  | { type: 'locationRequestCancelled' }
  | { type: 'pickOrigin' }
  | { type: 'pickEndpoint'; endpoint: PlannerEndpoint; keepDraft?: boolean }
  | { type: 'setOrigin'; coordinate: Coordinate }
  | { type: 'clearEndpointWarning' }
  | { type: 'cancelOriginPicking' }
  /** Opens the search field for the planner's origin or destination. */
  | { type: 'editEndpoint'; endpoint: PlannerEndpoint }
  | { type: 'closeEndpointEditor' }
  /** A searched or saved place becomes the origin. */
  | { type: 'setOriginPlace'; place: Place }
  /** A searched or saved place becomes the destination, keeping the origin. */
  | { type: 'setDestination'; place: Place }
  /** Exchanges a settled origin and the destination. */
  | { type: 'swapEndpoints' }
  | { type: 'setTravelMode'; mode: TravelMode }
  | { type: 'setTransitTime'; transitTime: TransitTime }
  | { type: 'openJourneyStop'; stop: Stop }
  | { type: 'openSteps' }
  | { type: 'showStep'; index: number }
  | { type: 'toggleSettings' }
  | { type: 'openSettingsPage'; page: SettingsPage }
  /** The map's layers button: opens or closes the layers page over whatever task is open. */
  | { type: 'toggleLayers' }
  /** Closes place, stop and planner tasks, keeping the root and settings. */
  | { type: 'closeDetails' }
  /** The sheet's back arrow: closes the top task, or returns an idle root to the map. */
  | { type: 'closeTopTask' }
  /** Android Back: like closeTopTask, but origin picking is its own step. */
  | { type: 'back' };

const settingsTask: SettingsTask = { kind: 'settings' };
const settingsPages: Record<SettingsPage, SettingsTask> = {
  privacy: { kind: 'settings', page: 'privacy' }, sources: { kind: 'settings', page: 'sources' }, diagnostics: { kind: 'settings', page: 'diagnostics' },
  layers: { kind: 'settings', page: 'layers' },
};
function withoutSettingsPage(state: TaskState): TaskState {
  if (!state.settingsPage && !state.settingsDirect) return state;
  const { settingsPage: _page, settingsDirect: _direct, ...rest } = state;
  return rest;
}
const browse: RootTask = { kind: 'browse' };
function tabRoot(tab: RootTab): RootTask { return tab === 'browse' ? browse : { kind: tab }; }
function last<T>(items: readonly T[]): T | undefined { return items[items.length - 1]; }
export function searchParent(state: TaskState) {
  return state.searchParents && last(state.searchParents);
}
export function returningTo(parent: SearchParent, state: TaskState) {
  return parent.root === state.root && parent.details === state.details;
}
function withoutSearchParents(state: TaskState): TaskState {
  if (!state.searchParents) return state;
  const next = { ...state };
  delete next.searchParents;
  return next;
}
function details(state: TaskState, next: readonly DetailTask[]): TaskState {
  if (!next.length && !state.details.length) return state;
  const removed = state.details.slice(next.length).find((item): item is PlannerTask => item.kind === 'planner' && !!item.returnTravel);
  return { ...state, details: next, travel: removed?.returnTravel ?? state.travel };
}
function updatePlanner(state: TaskState, update: (planner: PlannerTask) => PlannerTask | null): TaskState {
  const index = plannerIndex(state);
  const planner = state.details[index] as PlannerTask | undefined;
  if (!planner) return state;
  const next = update(planner);
  if (next === planner) return state;
  // Removing a planner also removes the journey stop opened from it.
  return details(state, next ? [...state.details.slice(0, index), next, ...state.details.slice(index + 1)] : state.details.slice(0, index));
}
function newPlanner(state: TaskState, destination: Place, origin: PlannerOrigin, originStep: OriginStep): [TaskState, PlannerTask] {
  const sessions = state.sessions + 1;
  return [{ ...state, sessions }, { kind: 'planner', session: sessions, destination, origin, originStep }];
}
function openPlace(state: TaskState, place: Place): TaskState {
  const root = state.root.kind === 'search' && state.root.inputOpen ? { ...state.root, inputOpen: false } : state.root;
  return { ...state, root, details: [{ kind: 'place', place }] };
}
function sameCoordinate(a: Coordinate, b: Coordinate) {
  return a.latitude === b.latitude && a.longitude === b.longitude;
}
function closeTop(state: TaskState): TaskState {
  if (state.settings && state.settingsPage && !state.settingsDirect) return withoutSettingsPage(state);
  if (state.settings) return withoutSettingsPage({ ...state, settings: false });
  // An open endpoint editor is the top step: closing it returns to the plan, for Back and the sheet arrow alike.
  const top = last(state.details);
  if (top?.kind === 'roadSteps' && top.index !== undefined) return details(state, [...state.details.slice(0, -1), { kind: 'roadSteps' }]);
  if (top?.kind === 'planner' && (top.editing || top.mapPick)) return updatePlanner(state, cancelEditor);
  if (state.details.length) return details(state, state.details.slice(0, -1));
  const parent = searchParent(state);
  if (parent) {
    // Keep the session counter monotonic even if a second route was opened
    // in the interim. Only the covered journey owns its old mode and time.
    const restored = { ...state, root: parent.root, details: parent.details,
      travel: parent.details.some(item => item.kind === 'planner') ? parent.travel : state.travel };
    const remaining = state.searchParents!.slice(0, -1);
    return remaining.length ? { ...restored, searchParents: remaining } : withoutSearchParents(restored);
  }
  return state.root.kind === 'browse' ? state : { ...state, root: browse };
}
function cancelPicking(planner: PlannerTask): PlannerTask | null {
  return planner.origin.ready ? { ...withoutEditor(planner), originStep: 'idle' } : null;
}
function withoutEditor(planner: PlannerTask): PlannerTask {
  if (!planner.editing && !planner.mapPick && !planner.endpointWarning) return planner;
  const next = { ...planner };
  delete next.editing;
  delete next.mapPick;
  delete next.keepDraft;
  delete next.endpointWarning;
  return next;
}
/** A tap on the opposite pin must leave the field active and the existing plan intact.
 * Allow short trips across barriers. Only positions within coordinate rounding count as identical. */
function chooseOrigin(planner: PlannerTask, origin: PlannerOrigin, located = false): PlannerTask {
  if (distanceMeters(origin.coordinate, planner.destination.coordinate) < 1) {
    return {
      ...planner,
      originStep: located ? (planner.origin.ready ? 'idle' : 'picking') : planner.originStep,
      endpointWarning: located ? 'La posizione coincide con la destinazione. Scegli un’altra partenza.'
        : 'Partenza e destinazione coincidono. Scegli un’altra partenza.',
    };
  }
  // A fresh device origin can arrive while the user is still typing a destination.
  return { ...withoutEditor(planner), ...(located && planner.editing ? { editing: planner.editing } : {}), originStep: 'idle', origin };
}
function finishEditing(planner: PlannerTask): PlannerTask {
  const next = withoutEditor(planner);
  return !next.origin.ready && next.originStep === 'idle' ? { ...next, originStep: 'picking' } : next;
}
function cancelEditor(planner: PlannerTask): PlannerTask {
  if (!planner.mapPick || !planner.keepDraft) return finishEditing(planner);
  return { ...withoutEditor(planner), editing: planner.mapPick };
}

export function hasEndpointDraft(planner: PlannerTask | null | undefined) {
  return !!(planner?.editing || (planner?.mapPick && planner.keepDraft));
}

/** A map tap must never leak through an editor, stop board or settings to a hidden planner. */
export function mapEndpoint(state: TaskState): PlannerEndpoint | null {
  const top = topTask(state);
  if (top.kind !== 'planner' || top.editing) return null;
  const needsOrigin = top.originStep === 'picking' || (!top.origin.ready && top.originStep === 'locating');
  return top.mapPick ?? (needsOrigin ? 'origin' : null);
}

/** Endpoint edits apply only while the planner is the task in front. */
function updateFrontPlanner(state: TaskState, update: (planner: PlannerTask) => PlannerTask): TaskState {
  return topTask(state).kind === 'planner' ? updatePlanner(state, update) : state;
}
/** The origin as a destination: a chosen place keeps its identity; a position or map point gets a stable id. */
function originAsPlace(origin: PlannerOrigin): Place {
  if (origin.place) return origin.place;
  const { latitude, longitude } = origin.coordinate;
  return {
    id: `point:${latitude.toFixed(6)},${longitude.toFixed(6)}`, name: origin.label, coordinate: { ...origin.coordinate },
    source: origin.label === ORIGIN_LABELS.device ? 'Posizione del dispositivo al momento dell’inversione' : 'Punto scelto sulla mappa', attributions: [],
  };
}

export function taskReducer(state: TaskState, action: TaskAction): TaskState {
  switch (action.type) {
    case 'openTab':
      return { ...withoutSettingsPage(withoutSearchParents(details(state, []))), root: tabRoot(action.tab), settings: false };
    case 'savedSection':
      return topTask(state).kind === 'saved' ? { ...state, root: { kind: 'saved', section: action.section } } : state;
    case 'focusSearch': {
      // Focusing keeps a chosen category; typing replaces it.
      const category = state.root.kind === 'search' ? state.root.category : '';
      return { ...state, root: { kind: 'search', category, inputOpen: true }, details: [], settings: false };
    }
    case 'editQuery':
      return { ...state, root: { kind: 'search', category: '', inputOpen: true }, details: [], settings: false };
    case 'followUpSearch': {
      const current = topTask(state);
      if (current.kind !== 'place' && current.kind !== 'stop' && current.kind !== 'journeyStop' && current.kind !== 'saved') return state;
      if (current.kind === 'place' && current.place.kind !== 'street' && !current.place.address) return state;
      const { root, details, travel } = state;
      const searchParents = [...(state.searchParents ?? []), { root, details, travel }].slice(-MAX_SEARCH_PARENTS);
      return { ...state, searchParents, root: { kind: 'search', category: '', inputOpen: true }, details: [] };
    }
    case 'chooseCategory':
      return { ...state, root: { kind: 'search', category: action.category, inputOpen: false } };
    case 'openPlace':
      return openPlace(state, action.place);
    case 'openStop': {
      const current = topTask(state);
      const parent = action.fromPlace && current.kind === 'place' ? [current] : [];
      return { ...state, details: [...parent, { kind: 'stop', stop: action.stop }] };
    }
    case 'openStation': {
      const current = topTask(state);
      const parent = current.kind === 'place' && (action.fromPlace || current.place.id === `rail:${action.station.key}`) ? [current] : [];
      return { ...state, details: [...parent, { kind: 'station', station: action.station }] };
    }
    case 'beginRoute': {
      const current = topTask(state);
      const fromBoard = action.destination && (current.kind === 'stop' || current.kind === 'station' || current.kind === 'journeyStop');
      const base = action.destination && !fromBoard ? openPlace(state, action.destination) : state;
      const destination = action.destination ?? (current.kind === 'place' ? current.place : undefined);
      if (!destination) return state;
      const [next, planner] = newPlanner(base, destination,
        { coordinate: action.viewport, label: ORIGIN_LABELS.unset, ready: false }, action.locating ? 'locating' : 'picking');
      if (fromBoard) planner.returnTravel = state.travel;
      return { ...next, details: [...base.details, planner], travel: { mode: action.mode ?? state.travel.mode, transitTime: { kind: 'now' } } };
    }
    case 'restoreJourney': {
      const label = savedEndpointLabel(action.origin.label);
      const destination = { ...action.destination, name: savedEndpointLabel(action.destination.name) };
      const [next, planner] = newPlanner(state, destination, { ...action.origin, label, ready: true }, 'idle');
      // When Viaggi is the only section it is selected implicitly. Keep the
      // original list identity so Back restores its scroll position.
      const root: RootTask = state.root.kind === 'saved' ? state.root : { kind: 'saved', section: 'journey' };
      return { ...withoutSearchParents(next), root, details: [planner], settings: false, travel: action.travel };
    }
    case 'replan': {
      const current = plannerTask(state);
      const selected = selectedPlace(state);
      const keep = !action.destination || (selected && sameCoordinate(selected.coordinate, action.destination.coordinate));
      const destination = keep ? selected : action.destination;
      // Without any destination no planner opens, so nothing else changes either.
      if (!destination) return state;
      const origin: PlannerOrigin = action.from
        ? { coordinate: action.from, label: ORIGIN_LABELS.replan, ready: true }
        : { coordinate: current?.origin.coordinate ?? action.viewport, label: current?.origin.label ?? ORIGIN_LABELS.unset, ready: false };
      const [next, planner] = newPlanner(state, destination, origin, action.from ? 'idle' : 'picking');
      const placeBelow = keep ? state.details.filter(task => task.kind === 'place') : [];
      return { ...next, details: [...placeBelow, planner], settings: false, travel: { mode: 'transit', transitTime: { kind: 'now' } } };
    }
    case 'locateOrigin': {
      return updateFrontPlanner(state, planner => ({ ...withoutEditor(planner), originStep: 'locating' }));
    }
    case 'originLocated':
      return updatePlanner(state, planner => planner.originStep !== 'locating' ? planner
        : chooseOrigin(planner, { coordinate: action.coordinate, label: ORIGIN_LABELS.device, ready: true }, true));
    case 'guidanceStarted':
      // The route preview survives Stop and arrival. Its origin is now historical.
      return updatePlanner(state, planner => planner.session === action.session && planner.origin.ready &&
        !planner.origin.place && planner.origin.label === ORIGIN_LABELS.device
        ? { ...planner, origin: { ...planner.origin, label: ORIGIN_LABELS.initial } } : planner);
    case 'originLocateFailed':
    case 'locationRequestCancelled':
      return updatePlanner(state, planner => planner.originStep === 'locating' ? { ...planner, originStep: planner.origin.ready ? 'idle' : 'picking' } : planner);
    case 'pickEndpoint':
      return updateFrontPlanner(state, planner => ({
        ...withoutEditor(planner), mapPick: action.endpoint, originStep: 'idle',
        ...(action.keepDraft && planner.editing === action.endpoint ? { keepDraft: true as const } : {}),
      }));
    case 'pickOrigin':
      return updatePlanner(state, planner => planner.originStep === 'picking' && !planner.editing && !planner.mapPick ? planner : { ...withoutEditor(planner), originStep: 'picking' });
    case 'setOrigin':
      if (mapEndpoint(state) !== 'origin') return state;
      return updateFrontPlanner(state, planner => chooseOrigin(planner, { coordinate: action.coordinate, label: ORIGIN_LABELS.map, ready: true }));
    case 'clearEndpointWarning':
      return updateFrontPlanner(state, planner => {
        if (!planner.endpointWarning) return planner;
        const next = { ...planner };
        delete next.endpointWarning;
        return next;
      });
    case 'cancelOriginPicking':
      return updatePlanner(state, planner => planner.originStep === 'picking' ? cancelPicking(planner) : planner);
    case 'editEndpoint':
      return updateFrontPlanner(state, planner => planner.editing === action.endpoint ? planner : {
        ...withoutEditor(planner), editing: action.endpoint,
        // Searching for an origin replaces a pending fix or map tap; the current origin stays until one is chosen.
        originStep: action.endpoint === 'origin' ? 'idle' : planner.originStep,
      });
    case 'closeEndpointEditor':
      return updateFrontPlanner(state, cancelEditor);
    case 'setOriginPlace':
      return updateFrontPlanner(state, planner => chooseOrigin(planner, {
        coordinate: { ...action.place.coordinate }, label: action.place.name, ready: true, place: action.place,
      }));
    case 'setDestination':
      return updateFrontPlanner(state, planner => planner.origin.ready && distanceMeters(planner.origin.coordinate, action.place.coordinate) < 1
        ? { ...planner, endpointWarning: 'Partenza e destinazione coincidono. Scegli un’altra destinazione.' }
        : { ...finishEditing(planner), destination: action.place });
    case 'swapEndpoints':
      return updateFrontPlanner(state, planner => !planner.origin.ready || planner.originStep !== 'idle' || planner.mapPick || planner.editing ? planner : {
        ...withoutEditor(planner), destination: originAsPlace(planner.origin),
        origin: { coordinate: { ...planner.destination.coordinate }, label: planner.destination.name, ready: true, place: planner.destination },
      });
    case 'setTravelMode':
      return state.travel.mode === action.mode ? state : { ...state, travel: { ...state.travel, mode: action.mode } };
    case 'setTransitTime':
      return { ...state, travel: { ...state.travel, transitTime: action.transitTime } };
    case 'openSteps':
      return plannerInFront(state) && state.travel.mode !== 'transit' && plannerTask(state)?.origin.ready
        ? details(state, [...state.details, { kind: 'roadSteps' }]) : state;
    case 'showStep':
      return topTask(state).kind === 'roadSteps' && Number.isInteger(action.index) && action.index >= 0
        ? details(state, [...state.details.slice(0, -1), { kind: 'roadSteps', index: action.index }]) : state;
    case 'openJourneyStop':
      return last(state.details)?.kind === 'planner' && !state.settings
        ? { ...state, details: [...state.details, { kind: 'journeyStop', stop: action.stop }] } : state;
    case 'toggleSettings':
      return withoutSettingsPage({ ...state, settings: !state.settings });
    case 'openSettingsPage':
      return state.settings ? { ...withoutSettingsPage(state), settingsPage: action.page } : state;
    case 'toggleLayers':
      return state.settings && state.settingsPage === 'layers' ? withoutSettingsPage({ ...state, settings: false })
        : { ...state, settings: true, settingsPage: 'layers', settingsDirect: true };
    case 'closeDetails':
      return details(state, []);
    case 'closeTopTask':
      return closeTop(state);
    case 'back': {
      const top = topTask(state);
      if (top.kind === 'planner' && top.originStep === 'picking' && !top.editing && !top.mapPick) return updatePlanner(state, cancelPicking);
      return closeTop(state);
    }
  }
}

export function topTask(state: TaskState): Task {
  if (state.settings) return state.settingsPage ? settingsPages[state.settingsPage] : settingsTask;
  return last(state.details) ?? state.root;
}
function plannerIndex(state: TaskState): number {
  for (let i = state.details.length - 1; i >= 0; i--) if (state.details[i]?.kind === 'planner') return i;
  return -1;
}
export function plannerTask(state: TaskState): PlannerTask | null {
  const task = state.details[plannerIndex(state)];
  return task?.kind === 'planner' ? task : null;
}
/** A covered journey stays paused and must be mentioned before discarding it. */
export function hasPlannerOnStack(state: TaskState, session?: number) {
  const match = (task: DetailTask) => task.kind === 'planner' && (session === undefined || task.session === session);
  return state.details.some(match) || !!state.searchParents?.some(parent => parent.details.some(match));
}
/** The place shown on the map as the current destination or detail. */
export function selectedPlace(state: TaskState): Place | null {
  const planner = plannerTask(state);
  if (planner) return planner.destination;
  const place = state.details.find((task): task is PlaceTask => task.kind === 'place');
  return place?.place ?? null;
}
export function journeyStop(state: TaskState): Stop | null {
  const task = last(state.details);
  return task?.kind === 'journeyStop' ? task.stop : null;
}
/** The stop whose board is open, whether from Trasporti, Salvati or a journey. */
export function boardStop(state: TaskState): Stop | null {
  const task = last(state.details);
  return task?.kind === 'stop' || task?.kind === 'journeyStop' ? task.stop : null;
}
export function selectedStation(state: TaskState): RailPilotStation | null {
  const task = last(state.details);
  return task?.kind === 'station' ? task.station : null;
}
export function selectedStop(state: TaskState): Stop | null {
  const task = state.details.find((item): item is StopTask => item.kind === 'stop');
  return task?.stop ?? null;
}
/** True when the planner is in front and has no outstanding origin step. */
export function plannerInFront(state: TaskState): boolean {
  const top = topTask(state);
  return top.kind === 'planner' && top.originStep === 'idle' && !top.mapPick && !top.editing;
}
/** True when a stop board is in front of every other task. */
export function boardInFront(state: TaskState): boolean {
  const kind = topTask(state).kind;
  return kind === 'stop' || kind === 'journeyStop';
}
export function searchRoot(state: TaskState): Extract<RootTask, { kind: 'search' }> | null {
  return state.root.kind === 'search' ? state.root : null;
}
export function hasTaskAboveRoot(state: TaskState): boolean {
  return state.settings || state.details.length > 0;
}
export function sheetVisible(state: TaskState): boolean {
  return hasTaskAboveRoot(state) || state.root.kind !== 'browse';
}
/** Identifies sheet content; a change scrolls the sheet to the top and collapses it. */
export function detailKey(state: TaskState): string {
  const top = topTask(state);
  switch (top.kind) {
    case 'settings': return top.page ? `settings:${top.page}` : 'settings';
    case 'roadSteps': return top.index === undefined ? 'road:steps' : 'road:inspect';
    case 'journeyStop': return `journey-stop:${top.stop.id}`;
    // The endpoint editor is its own content: it opens raised for typing and returns to the plan.
    case 'planner': return `route:${top.destination.id}${top.editing ? `:${top.editing}` : top.mapPick ? `:map:${top.mapPick}` : ''}`;
    case 'stop': return `stop:${top.stop.id}`;
    case 'station': return `station:${top.station.key}`;
    case 'place': return `place:${top.place.id}`;
    case 'transit': case 'saved': return `list:${top.kind}`;
    case 'browse': case 'search': return 'list:explore';
  }
}
export function rootTab(state: TaskState): 'explore' | 'transit' | 'saved' {
  return state.root.kind === 'transit' || state.root.kind === 'saved' ? state.root.kind : 'explore';
}

/** Structural invariant of `details`, used by tests and development assertions. */
export function isValidTaskState(state: TaskState): boolean {
  let index = 0;
  if (state.details[index]?.kind === 'place') index++;
  if (state.details[index]?.kind === 'stop' || state.details[index]?.kind === 'station') index++;
  while (index < state.details.length) {
    if (state.details[index++]?.kind !== 'planner') return false;
    if (index === state.details.length) return true;
    const child = state.details[index++]?.kind;
    if (child === 'roadSteps') return index === state.details.length;
    if (child !== 'journeyStop') return false;
  }
  return true;
}
