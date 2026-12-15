import type { Coordinate, Place, RoutePlan, Stop, TransitBoardSnapshot } from '../../domain/types';
import { distanceMeters, validCoordinate } from '../../services/geo';
import { savedPlace } from '../../services/saved-place';
import { disputedPin } from '../../services/branch-review';
import { disputedEndpoint } from '../../services/saved-journey-check';
import { encodeJourney, journeyKey, readJourney, transitTime, withinBytes, type SavedJourneyInput } from '../../services/saved-travel';
import { getRailPilotStation } from '../../services/transitous-stations';
import { isMatoId } from '../../services/mato-transit';
import { parseViewport, serializeViewport } from '../map/viewport-store';
import { routeQueryKey, type RouteRecovery } from '../planner/route-state';
import { categoryTitle } from '../search/categories';
import { taskPath, type CameraBookmark, type TaskPage } from './task-history';
import {
  hasEndpointDraft, initialTaskState, isValidTaskState, ORIGIN_LABELS, plannerTask, type DetailTask, type PlannerTask,
  type RootTask, type TaskState, type TravelChoice,
} from './task-model';

type Query = SavedJourneyInput['query'];
export interface ResumedRoute extends RouteRecovery { id: number; query: Query }
export interface ResumedTask {
  state: TaskState;
  view: CameraBookmark;
  pages: TaskPage[];
  routes: ResumedRoute[];
  query: string;
  editor: string;
  railEvent?: TransitBoardSnapshot['event'];
  filters: { stop: Stop; line?: string }[];
}
export interface TaskSnapshot {
  state: TaskState;
  view: CameraBookmark;
  pages: readonly TaskPage[];
  query: string;
  editor: string;
  railEvent?: TransitBoardSnapshot['event'];
  filters: readonly { stop: Stop; line?: string }[];
  preview(id: number, query: Query): RouteRecovery | null;
}

// A single, short-lived Android task. No AsyncStorage history, native locations,
// live boards, guidance commands, link intents, settings or diagnostic payloads.
const MAX_BYTES = 128 * 1024;
const MAX_AGE = 4 * 60 * 60 * 1000;
/** The snapshot is restaged after every pan. Encode an unchanged plan's geometry only once. */
const encodedPreviews = new WeakMap<RoutePlan, { key: string; data: string }>();
function encodePreview(plan: RoutePlan, input: Parameters<typeof encodeJourney>[0] & object) {
  const key = JSON.stringify([input.query, input.originLabel, input.destinationLabel, input.savedAt]);
  const cached = encodedPreviews.get(plan);
  if (cached?.key === key) return cached.data;
  const data = encodeJourney(input);
  encodedPreviews.set(plan, { key, data });
  return data;
}
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const short = (value: unknown) => typeof value === 'string' && value.length <= 512 ? value : '';
const point = (value: unknown): Coordinate | undefined => {
  if (!record(value)) return;
  const { latitude, longitude } = value;
  if (typeof latitude === 'number' && typeof longitude === 'number' && validCoordinate({ latitude, longitude })) return { latitude, longitude };
};
function viewSnapshot(view: CameraBookmark) {
  return { map: serializeViewport(view.center, view.zoom), area: serializeViewport(view.searchCenter, view.zoom), moved: view.areaChanged };
}
function readView(value: unknown): CameraBookmark | undefined {
  if (!record(value)) return;
  const map = parseViewport(short(value.map)), area = parseViewport(short(value.area));
  if (map && area) return { ...map, searchCenter: area.center, areaChanged: value.moved === true };
}
function choice(value: unknown): TravelChoice {
  if (!record(value)) return initialTaskState.travel;
  const { mode } = value;
  if (mode !== 'walk' && mode !== 'car' && mode !== 'transit' && mode !== 'bicycle') return initialTaskState.travel;
  return { mode, transitTime: transitTime(value.transitTime) };
}
const deviceNames = new Set<string>([ORIGIN_LABELS.device, ORIGIN_LABELS.initial, ORIGIN_LABELS.replan, ORIGIN_LABELS.savedDevice]);
function devicePoint(place: Place) {
  return (place.id.startsWith('point:') || place.id === 'saved-journey-destination') && deviceNames.has(place.name);
}

/** Store only the visible choice for each planner. The normal saved-journey
 * codec compacts the road geometry and revalidates the whole preview on read. */
function detailSnapshots(input: TaskSnapshot) {
  const details: unknown[] = [];
  const plans: Record<number, { data: string }> = {};
  let board = 0;
  const { state } = input;
  for (const [index, task] of state.details.entries()) {
    if (task.kind === 'place') {
      if (devicePoint(task.place)) break;
      details.push({ kind: task.kind, place: task.place });
    } else if (task.kind === 'stop' || task.kind === 'journeyStop') {
      const filter = input.filters[board++];
      const { id, code, name, coordinate, lines, mode } = task.stop;
      details.push({ kind: task.kind, id, code, name, coordinate, lines: lines.slice(0, 40), mode, line: filter?.stop === task.stop ? filter.line : undefined });
    } else if (task.kind === 'station') {
      details.push({ kind: task.kind, key: task.station.key, event: input.railEvent });
    } else if (task.kind === 'roadSteps') {
      details.push({ kind: task.kind, index: task.index });
    } else {
      if (devicePoint(task.destination)) break;
      const { origin, destination, editing, returnTravel, mapPick } = task;
      const keep = origin.ready && !deviceNames.has(origin.label) && !(origin.place && devicePoint(origin.place));
      // A child walk temporarily owns state.travel. Its parent must have
      // its own choice even if GPS or a changed stop prunes that child.
      const child = state.details.slice(index + 1).find(item => item.kind === 'planner');
      const travel = child?.returnTravel ?? state.travel;
      // A device origin is recorded only as a label, never as a position.
      // Only the live device origin restarts; "Posizione iniziale" and replans are history.
      const fromDevice = (origin.ready && origin.label === ORIGIN_LABELS.device && !origin.place) || task.originStep === 'locating';
      const savedOrigin = keep ? origin : fromDevice ? { label: ORIGIN_LABELS.device } : null;
      const detail = { kind: task.kind, destination, origin: savedOrigin, editing, mapPick, keepDraft: task.keepDraft, returnTravel, travel };
      if (!keep) {
        // A saved GPS trip can be reopened explicitly from Viaggi. Do not
        // silently turn it into a new planner waiting for an origin tap.
        if (destination.id !== 'saved-journey-destination') details.push(detail);
        break;
      }
      const query = { from: origin.coordinate, to: destination.coordinate, ...travel };
      const preview = input.preview(task.session, query);
      // These small fields belong to the manual endpoints, even if Android
      // drops a large preview. A device fix can never reach this branch.
      const savedSourceKey = preview?.savedSourceKey ?? undefined;
      if (savedSourceKey && savedSourceKey.length > MAX_BYTES / 4) break;
      details.push({ ...detail, savedSourceKey, failureKind: preview?.failureKind });
      if (preview?.plan && preview.plan.geometry.length <= 5000) {
        try {
          const { plan } = preview;
          const data = encodePreview(plan, { plan, query, originLabel: origin.label, destinationLabel: destination.name, savedAt: plan.fetchedAt });
          plans[index] = { data };
        } catch { /* An oversized preview can be recalculated from the two manual endpoints. */ }
      }
    }
  }
  return { details, plans };
}

export function encodeTask(input: TaskSnapshot, now = Date.now()): string | null {
  const { state, view } = input;
  if (state.root.kind === 'browse' && !state.details.length) return null;
  try {
    const { plans, details } = detailSnapshots(input);
    const task = {
      version: 1, at: now, root: state.root, details, travel: state.travel, view: viewSnapshot(view),
      query: state.root.kind === 'search' ? short(input.query) : '',
      editor: hasEndpointDraft(plannerTask(state)) ? short(input.editor) : '',
    };
    // Neither identifier is storage-safe. List keys can include the exact
    // sensor fix, and a swapped destination can contain it in a point ID.
    const pages = input.pages.filter(page => page.key !== 'settings').map(page => ({
      snap: page.snap, offset: Math.round(page.scroll.current),
      view: page.view && viewSnapshot(page.view),
    }));
    // A long route may exceed Android's limit. Keep the whole Back stack
    // and endpoints first. Never send a clipped route to guidance.
    for (const extra of [{ pages, plans }, { pages }, {}]) {
      const raw = JSON.stringify({ ...task, ...extra });
      try { withinBytes(raw, MAX_BYTES); return raw; } catch { /* try a lighter snapshot */ }
    }
  } catch { /* No optional recovery data should prevent backgrounding the app. */ }
  return null;
}

function readRoot(value: unknown): RootTask | undefined {
  if (!record(value)) return;
  if (value.kind === 'browse' || value.kind === 'transit') return { kind: value.kind };
  if (value.kind === 'saved') {
    const section = value.section;
    return { kind: 'saved', section: section === 'places' || section === 'stops' || section === 'journey' ? section : undefined };
  }
  if (value.kind === 'search') {
    const category = short(value.category);
    return { kind: 'search', category: categoryTitle(category) ? category : '', inputOpen: false };
  }
}

function readPages(value: unknown, state: TaskState): TaskPage[] {
  if (!Array.isArray(value)) return [];
  // Recovery may shorten the stack at its top or renumber planner sessions.
  // Rebuild only the path that survived, with the new page identities.
  return taskPath(state).map((key, index) => {
    const page: unknown = value[index];
    if (!record(page)) return { key, snap: null, scroll: { current: 0 } };
    const { snap, offset } = page;
    return { key, snap: snap === 'peek' || snap === 'half' || snap === 'full' ? snap : null,
      scroll: { current: typeof offset === 'number' && offset > 0 && offset <= 100_000 ? offset : 0 },
      view: readView(page.view) };
  });
}

function readPlanner(value: Record<string, unknown>, session: number, view: CameraBookmark): PlannerTask | undefined {
  const destination = savedPlace(value.destination);
  if (!destination || devicePoint(destination)) return;
  const raw = record(value.origin) ? value.origin : {};
  const coordinate = point(raw.coordinate), label = short(raw.label);
  const place = savedPlace(raw.place);
  const ready = coordinate && label && !deviceNames.has(label) && !(place && disputedPin(place)) && distanceMeters(coordinate, destination.coordinate) >= 1;
  const endpoint = (item: unknown) => item === 'origin' || item === 'destination' ? item : undefined;
  const editing = endpoint(value.editing);
  const mapPick = editing ? undefined : endpoint(value.mapPick);
  return {
    kind: 'planner', session, destination, editing, mapPick,
    ...(mapPick && value.keepDraft === true ? { keepDraft: true } : {}),
    origin: ready ? { coordinate, label, ready: true, place: place && distanceMeters(place.coordinate, coordinate) < 1 ? place : undefined }
      : { coordinate: view.center, label: ORIGIN_LABELS.unset, ready: false },
    // A device origin is never stored. The planner asks for a fresh fix again when
    // location is still granted, and falls back to choosing an origin otherwise.
    originStep: ready ? 'idle' : label === ORIGIN_LABELS.device && !editing && !mapPick ? 'locating' : 'picking',
    returnTravel: value.returnTravel ? choice(value.returnTravel) : undefined,
  };
}

function readPreview(value: unknown, query: Query): RoutePlan | null {
  if (typeof value !== 'string') return null;
  try {
    const journey = readJourney(value);
    return routeQueryKey(journey.query) === routeQueryKey(query) ? journey.plan : null;
  } catch { return null; }
}

/** The stop as it was shown. Its board asks MATO again, which confirms it. */
function resumedStop(value: Record<string, unknown>): Stop | null {
  const id = short(value.id), name = short(value.name), at = point(value.coordinate);
  if (!isMatoId(id) || !name || !at || typeof value.code !== 'string' || value.code.length > 16) return null;
  const lines = Array.isArray(value.lines) ? value.lines.filter((line): line is string => typeof line === 'string' && !!line && line.length <= 32).slice(0, 40) : [];
  const mode = (['metro', 'tram', 'bus', 'rail'] as const).find(item => item === value.mode);
  return { id, code: value.code, name, coordinate: at, lines, ...(mode ? { mode } : {}) };
}

export function resumeTask(raw: string | null, now = Date.now()): ResumedTask | undefined {
  if (!raw) return;
  try {
    withinBytes(raw, MAX_BYTES);
    const input: unknown = JSON.parse(raw);
    if (!record(input) || input.version !== 1 || typeof input.at !== 'number' ||
        now < input.at || now - input.at > MAX_AGE || !Array.isArray(input.details) || input.details.length > 16) return;
    const root = readRoot(input.root), view = readView(input.view);
    if (!root || !view) return;
    const details: DetailTask[] = [], filters: ResumedTask['filters'] = [];
    let travel = choice(input.travel);
    const routes: ResumedRoute[] = [];
    let railEvent: ResumedTask['railEvent'];
    let sessions = 0;
    for (const value of input.details) {
      if (!record(value)) return;
      if (value.kind === 'place') {
        const place = savedPlace(value.place);
        if (!place || devicePoint(place)) return;
        details.push({ kind: 'place', place });
      } else if (value.kind === 'stop' || value.kind === 'journeyStop') {
        const stop = resumedStop(value);
        if (!stop) break;
        const line = short(value.line);
        filters.push({ stop, line: line || undefined });
        details.push({ kind: value.kind, stop });
      } else if (value.kind === 'station') {
        const station = getRailPilotStation(short(value.key));
        if (!station) break;
        railEvent = value.event === 'arrival' ? 'arrival' : 'departure';
        details.push({ kind: 'station', station });
      } else if (value.kind === 'planner') {
        const planner = readPlanner(value, ++sessions, view);
        if (!planner) return;
        // A newly detected conflict invalidates the plan. Keep the saved
        // place and its warning available for a fresh local address lookup.
        if (disputedPin(planner.destination)) break;
        // A legacy saved plan no longer carries its original place ID. Never
        // let Android task restoration bypass a newly discovered conflict.
        if (root.kind === 'saved' && details.length === 0 && (
          disputedEndpoint(planner.destination.name, planner.destination.coordinate)
          || (planner.origin.ready && disputedEndpoint(planner.origin.label, planner.origin.coordinate))
        )) break;
        travel = choice(value.travel);
        details.push(planner);
        if (!planner.origin.ready || planner.mapPick || planner.editing) break;
      } else if (value.kind === 'roadSteps') {
        details.push({ kind: 'roadSteps', index: typeof value.index === 'number' ? value.index : undefined });
      } else return;
    }
    const state = { root, details, settings: false, travel, sessions };
    if (!isValidTaskState(state)) return;
    let options = travel;
    for (let index = details.length - 1; index >= 0; index--) {
      const task = details[index]!;
      if (task.kind !== 'planner') continue;
      if (task.origin.ready) {
        const query = { from: task.origin.coordinate, to: task.destination.coordinate, ...options };
        const preview = record(input.plans) ? input.plans[index] : undefined;
        const plan = record(preview) ? readPreview(preview.data, query) : null;
        // Deleting a trip opened from Salvati also dismisses that view.
        // A separate plan with the same endpoints does not own the saved view.
        const detail: unknown = input.details[index];
        if (!record(detail)) return;
        const failure = detail.failureKind;
        const failureKind = failure === 'network' || failure === 'unavailable' || failure === 'invalid' || failure === 'rate-limit' ? failure : undefined;
        let savedSourceKey: string | null = null;
        if (root.kind === 'saved' && index === 0) {
          const key = detail.savedSourceKey;
          if (typeof key === 'string') {
            const expected = routeQueryKey(query);
            if (query.mode === 'transit' ? !key.startsWith(expected + ':') : key !== expected) return;
            savedSourceKey = key;
          } else if (plan && record(preview) && preview.fromSaved === true) {
            savedSourceKey = journeyKey({ query, plan });
          }
        }
        routes.push({ id: task.session, query, plan, savedSourceKey, failureKind });
        const steps = details[index + 1];
        if (steps?.kind === 'roadSteps') {
          const list = plan?.mode === 'transit' ? [] : plan?.legs.flatMap(leg => leg.steps);
          if (!list?.length) details.pop();
          else if (steps.index !== undefined && !list[steps.index]?.coordinate) delete steps.index;
        }
      }
      options = task.returnTravel ?? options;
    }
    const query = root.kind === 'search' && !root.category ? short(input.query) : '';
    const editor = hasEndpointDraft(plannerTask(state)) ? short(input.editor) : '';
    return { state, routes, view, filters, railEvent, pages: readPages(input.pages, state), query, editor };
  } catch { return; }
}
