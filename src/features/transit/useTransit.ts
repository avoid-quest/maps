import { useCallback, useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { Keyboard } from 'react-native';
import { dataUpdates } from '../../services/data-updates';
import { LEGACY_CLEANUP_DELAY_MS } from '../../services/legacy-timetable-files';
import { removeLegacyTimetable } from '../../services/legacy-timetable';
import { transitous } from '../../services/transitous-runtime';
import { transitousConsent, type TransitousConsentSnapshot } from '../../services/transitous-consent';
import { nearestRailPilotStations, type RailPilotStation } from '../../services/transitous-stations';
import type { RouteLeg, Stop } from '../../domain/types';
import { matchJourneyStop } from '../../services/transit-stop-matching';
import { savedTravel, type SavedStopEntry, type SavedTravelSnapshot } from '../../services/saved-travel';
import { createFeatureContext } from '../app/feature-context';
import type { ResumedTask } from '../app/task-resume';
import { boardInFront, boardStop, plannerInFront, selectedStation, type TaskState } from '../app/task-model';
import { useTaskTransitions, type TaskModel } from '../app/useTaskModel';
import type { DeviceLocation } from '../map/useDeviceLocation';
import type { MapCamera } from '../map/useMapCamera';
import type { NavigationModel } from '../navigation/useNavigation';
import { boardingCheckAt, followBoarding } from '../navigation/transit-follow';
import { useAreaStops, type AreaStops } from './useAreaStops';
import { useProviderBoard, type ProviderBoardState } from './useProviderBoard';
import { useStopBoard, type StopBoardState } from './useStopBoard';

/** A little over the Transitous client's one-minute cache, so each refresh is a new answer. */
const RAIL_REFRESH_MS = 75_000;

type StationOptions = { fromPlace?: boolean; event?: 'departure' | 'arrival' };
const NEARBY_LIMIT = 15;

export interface Transit {
  /** MATO stops around the settled map centre, while Trasporti is open. */
  nearbyStops: Stop[];
  nearby: Pick<AreaStops, 'loading' | 'error' | 'fetchedAt' | 'retry'>;
  /** The stop whose board is open, if any. */
  stop: Stop | null;
  board: StopBoardState;
  /** Public lines of the open stop: from its board once loaded, else from where it was opened. */
  stopLines: string[];
  /**
   * The next boarding of a followed transit journey: its plan leg, its MATO stop and that stop's
   * board, polled only while following is on screen.
   */
  follow: { leg: RouteLeg | null; stop: Stop | null; board: StopBoardState };
  /** Pilot rail stations near the map, from the bundled mapping, computed on the device. */
  nearbyStations: (RailPilotStation & { distanceMeters: number })[];
  /** The open rail station board (Transitous), departures or arrivals. */
  rail: { station: RailPilotStation | null; event: 'departure' | 'arrival'; paused: boolean; setEvent(event: 'departure' | 'arrival'): void; board: ProviderBoardState };
  consent: TransitousConsentSnapshot;
  acceptTransitous(): void;
  openStation(station: RailPilotStation, options?: StationOptions): void;
  savedTravel: SavedTravelSnapshot;
  stopsBusy: boolean;
  savedStop(id: string): SavedStopEntry | undefined;
  /** Runs one saved-stop change at a time. */
  mutateSavedStops(action: () => Promise<boolean>): Promise<void>;
  openStop(stop: Stop, line?: string, options?: { fromPlace: boolean }): void;
  /** A line search or journey boarding opens that line's departures, with a way back to all lines. */
  boardLine?: string;
  filters: readonly { stop: Stop; line?: string }[];
  selectBoardLine(line?: string): void;
  /** Opens a journey's stop board above its planner. */
  openJourneyStop(stop: Stop, line?: string): void;
  /** Stops board requests synchronously, before React renders. */
  suspend(): void;
}

function boardIdentity(state: TaskState): string | null {
  const stop = boardStop(state);
  return stop ? `${state.details[state.details.length - 1]?.kind}:${stop.id}` : null;
}

/** A future trip shouldn't keep fetching the next hours of unrelated vehicles. */
function useBoardWindow(leg: RouteLeg | null, active: boolean) {
  const from = boardingCheckAt(leg);
  const [revision, tick] = useReducer((current: number) => current + 1, 0);
  useEffect(() => {
    if (!active || from === undefined) return;
    const delay = from - Date.now();
    if (delay <= 0) return;
    const timer = setTimeout(tick, Math.min(delay, 2_000_000_000));
    return () => clearTimeout(timer);
  }, [from, active, revision]);
  return from === undefined || from <= Date.now();
}

export function useTransit({ tasks, camera, location, appActive, navigation, initial }: {
  initial?: Pick<ResumedTask, 'filters' | 'railEvent'>;
  tasks: TaskModel; camera: Pick<MapCamera, 'viewCenter' | 'focus'>; location: Pick<DeviceLocation, 'cancel'>; appActive: boolean; navigation: NavigationModel;
}): Transit {
  const navigationVisible = navigation.visible;
  useEffect(() => {
    const timer = setTimeout(() => void removeLegacyTimetable(), LEGACY_CLEANUP_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  const showingNearby = tasks.state.root.kind === 'transit' && appActive;
  // The settled map centre: a pan refreshes the list once the map stops, never per frame.
  const area = useAreaStops(showingNearby ? camera.viewCenter : null);
  const nearbyStops = useMemo(() => area.stops.slice(0, NEARBY_LIMIT), [area.stops]);
  const { loading, error, fetchedAt, retry } = area;
  const nearby = useMemo(() => ({ loading, error, fetchedAt, retry }), [loading, error, fetchedAt, retry]);
  const center = camera.viewCenter;
  const nearbyStations = useMemo(() => showingNearby ? nearestRailPilotStations(center, { radiusMeters: 3000, limit: 3 }) : [], [showingNearby, center]);
  const stop = boardStop(tasks.state);
  const consent = useSyncExternalStore(transitousConsent.subscribe, transitousConsent.getSnapshot, transitousConsent.getSnapshot);
  // A board can open a planner and another board. Back restores the parent's filter, even at the same stop.
  const boardDepth = tasks.state.details.filter(task => task.kind === 'stop' || task.kind === 'journeyStop').length;
  const [filters, setFilters] = useState<{ stop: Stop; line?: string }[]>(initial?.filters ?? []);
  const filter = filters[boardDepth - 1];
  const board = useStopBoard({
    stop, active: !!stop && appActive && !navigationVisible && boardInFront(tasks.state),
  });
  const stopLines = board.board && stop && board.board.stop.id === stop.id ? board.board.stop.lines : stop?.lines ?? [];
  const requestedLine = filter?.stop === stop ? filter.line : undefined;
  // A requested line stays selected until the board shows the stop's own lines.
  const boardLine = requestedLine && (!board.board || stopLines.includes(requestedLine)) ? requestedLine : undefined;
  const selectBoardLine = useCallback((line?: string) => {
    if (stop) setFilters(current => [...current.slice(0, boardDepth - 1), { stop, line }]);
  }, [stop, boardDepth]);
  const station = selectedStation(tasks.state);
  // Keep the result under an open walking plan. Restoring a task or reading
  // stored consent never authorizes a new station request by itself.
  const railSource = tasks.state.details.find(item => item.kind === 'station')?.station;
  const [railEvent, setRailEvent] = useState<'departure' | 'arrival'>(initial?.railEvent ?? 'departure');
  const [requestedRail, requestRail] = useState(false);
  const chooseRailEvent = useCallback((event: 'departure' | 'arrival') => {
    setRailEvent(event);
    requestRail(true);
  }, []);
  // An open station board follows its trains about once a minute, unless automatic updates are off.
  const { automatic } = useSyncExternalStore(dataUpdates.subscribe, dataUpdates.getSnapshot, dataUpdates.getSnapshot);
  const railBoard = useProviderBoard({
    identity: railSource ? `${railSource.key}:${railEvent}` : '', enabled: requestedRail && !!railSource && consent.accepted,
    active: !!station && appActive && !navigationVisible && !tasks.state.settings,
    load: signal => transitous.getRailStationBoard(railSource!, { event: railEvent, signal }),
    intervalMs: automatic ? RAIL_REFRESH_MS : null,
  });
  const following = followBoarding(navigation.snapshot, navigation.transitPlan);
  const followLeg = following?.leg ?? null;
  const followStop = useMemo(() => followLeg ? matchJourneyStop(followLeg.fromStop, followLeg.line) : null, [followLeg]);
  const canCheck = useBoardWindow(followLeg, !!followStop && appActive && navigationVisible);
  const followBoard = useStopBoard({
    stop: canCheck ? followStop : null,
    active: canCheck && !!followStop && appActive && navigationVisible && navigation.snapshot.mode === 'transit',
  });
  const { suspend: suspendStopBoard } = board;
  const { suspend: suspendFollowBoard } = followBoard;
  const { suspend: suspendRail } = railBoard;
  // Suspend each transport before a late provider response can reach a hidden view.
  const suspend = useCallback(() => {
    suspendStopBoard(); suspendFollowBoard(); suspendRail();
  }, [suspendStopBoard, suspendFollowBoard, suspendRail]);
  // A board stops before React renders a different stop or a task in front of it.
  useTaskTransitions(tasks, (previous, next) => {
    const before = boardIdentity(previous);
    if (before && (before !== boardIdentity(next) || (boardInFront(previous) && !boardInFront(next)))) suspendStopBoard();
  });
  const snapshot = useSyncExternalStore(savedTravel.subscribe, savedTravel.getSnapshot, savedTravel.getSnapshot);
  const [stopsBusy, setStopsBusy] = useState(false);
  const mutateSavedStops = useCallback(async (action: () => Promise<boolean>) => {
    if (stopsBusy) return;
    setStopsBusy(true);
    try { await action(); }
    finally { setStopsBusy(false); }
  }, [stopsBusy]);
  const savedStop = useCallback((id: string) => snapshot.stops.find(item => item.saved.id === id), [snapshot.stops]);
  const { dispatch, getState } = tasks;
  const openStop = useCallback((next: Stop, line?: string, options?: { fromPlace: boolean }) => {
    setFilters([{ stop: next, line }]);
    Keyboard.dismiss();
    location.cancel();
    dispatch({ type: 'openStop', stop: next, fromPlace: options?.fromPlace });
    camera.focus(next.coordinate);
  }, [camera, location, dispatch]);
  const openStation = useCallback((next: RailPilotStation, options?: StationOptions) => {
    Keyboard.dismiss();
    location.cancel();
    chooseRailEvent(options?.event ?? 'departure');
    dispatch({ type: 'openStation', station: next, fromPlace: options?.fromPlace });
    camera.focus(next.coordinate);
  }, [camera, location, dispatch, chooseRailEvent]);
  const acceptTransitous = useCallback(() => {
    if (station) requestRail(true);
    void transitousConsent.accept();
  }, [station]);
  const openJourneyStop = useCallback((next: Stop, line?: string) => {
    // A native tap can arrive after an editor or another board has already claimed the sheet.
    const currentTask = getState();
    if (navigationVisible || currentTask.travel.mode !== 'transit' || !plannerInFront(currentTask)) return;
    setFilters(current => [...current.slice(0, boardDepth), { stop: next, line }]);
    Keyboard.dismiss();
    location.cancel();
    dispatch({ type: 'openJourneyStop', stop: next });
    camera.focus(next.coordinate);
  }, [camera, location, dispatch, getState, boardDepth, navigationVisible]);
  return {
    nearbyStops, nearby, stop, board, stopLines, boardLine, filters, selectBoardLine,
    follow: { leg: followLeg, stop: followStop, board: followBoard },
    nearbyStations, rail: { station, event: railEvent, paused: !requestedRail, setEvent: chooseRailEvent, board: railBoard }, consent, acceptTransitous, openStation,
    savedTravel: snapshot, stopsBusy, savedStop, mutateSavedStops, openStop, openJourneyStop, suspend };
}

export const [TransitProvider, useTransitContext] = createFeatureContext<Transit>('Transit');
