import { useCallback, useEffect, useMemo, useReducer, useState, useSyncExternalStore } from 'react';
import { Keyboard } from 'react-native';
import { transitous } from '../../services/transitous-runtime';
import { transitousConsent, type TransitousConsentSnapshot } from '../../services/transitous-consent';
import { nearestRailPilotStations, type RailPilotStation } from '../../services/transitous-stations';
import type { RouteLeg, Stop } from '../../domain/types';
import { matchJourneyLine, matchJourneyStop, samePlatform } from '../../services/transit-stop-matching';
import { getNearbyStops } from '../../services/transit';
import { catalogStop, catalogVersion, subscribeCatalog } from '../../transit-data/stop-catalog';
import { savedTravel, type SavedStopEntry, type SavedTravelSnapshot } from '../../services/saved-travel';
import { createFeatureContext } from '../app/feature-context';
import type { ResumedTask } from '../app/task-resume';
import { boardInFront, boardStop, plannerInFront, selectedStation, type TaskState } from '../app/task-model';
import { useTaskTransitions, type TaskModel } from '../app/useTaskModel';
import type { DeviceLocation } from '../map/useDeviceLocation';
import type { MapCamera } from '../map/useMapCamera';
import type { NavigationModel } from '../navigation/useNavigation';
import { boardingCheckAt, followBoarding } from '../navigation/transit-follow';
import { useProviderBoard, type ProviderBoardState } from './useProviderBoard';
import { useStopBoard } from './useStopBoard';

type StationOptions = { fromPlace?: boolean; event?: 'departure' | 'arrival' };

export interface Transit {
  /** Stops around the explicit search area. */
  nearbyStops: Stop[];
  /** The stop whose board is open, if any. */
  stop: Stop | null;
  board: ReturnType<typeof useStopBoard>;
  /**
   * The next boarding of a followed transit journey: its plan leg, the GTT stop it validates to
   * (strict matcher) and that stop's board, polled only while following is on screen.
   */
  follow: { leg: RouteLeg | null; stop: Stop | null; board: ReturnType<typeof useStopBoard> };
  /** Pilot rail stations near the search area, from the bundled mapping, computed on the device. */
  nearbyStations: (RailPilotStation & { distanceMeters: number })[];
  /** The open rail station board (Transitous), departures or arrivals. */
  rail: { station: RailPilotStation | null; event: 'departure' | 'arrival'; paused: boolean; setEvent(event: 'departure' | 'arrival'): void; board: ProviderBoardState };
  /**
   * "Cerca su Transitous" for the open GTT stop: an explicit replacement of the board's online
   * source, never merged with GTT rows. While shown, GTT realtime requests for that board pause.
   */
  fallback: { stopId: string | null; open(): void; close(): void; board: ProviderBoardState };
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
  /** A package switch removed the selected line or is still replacing the stop list. */
  missingBoardLine?: string;
  checkingPlatform: boolean;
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

const catalogPackageHash = () => catalogVersion().packageHash;

/** A future trip shouldn't keep fetching the next three hours of unrelated vehicles. */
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
  tasks: TaskModel; camera: MapCamera; location: DeviceLocation; appActive: boolean; navigation: NavigationModel;
}): Transit {
  const navigationVisible = navigation.visible;
  const searchCenter = camera.searchCenter;
  // Recomputed when the active timetable package (and so its stop catalog) changes.
  const catalogHash = useSyncExternalStore(subscribeCatalog, catalogPackageHash, catalogPackageHash);
  const showingNearby = tasks.state.root.kind === 'transit';
  const nearbyStops = useMemo(() => {
    void catalogHash;
    return showingNearby ? getNearbyStops(searchCenter, { limit: 15, radiusMeters: 1800 }) : [];
  }, [showingNearby, searchCenter, catalogHash]);
  const nearbyStations = useMemo(() => showingNearby ? nearestRailPilotStations(searchCenter, { radiusMeters: 3000, limit: 3 }) : [], [showingNearby, searchCenter]);
  const opened = boardStop(tasks.state);
  // A new timetable can reuse a stop ID or change the lines serving the platform while
  // its sheet is open. Keep the task for Back, but never offer the new platform as the old one.
  const current = opened && catalogStop(opened.id);
  const stop = opened && current && samePlatform(opened, current) ? current : null;
  const consent = useSyncExternalStore(transitousConsent.subscribe, transitousConsent.getSnapshot, transitousConsent.getSnapshot);
  const [fallbackFor, setFallbackFor] = useState<string | null>(null);
  const fallbackStopId = stop && fallbackFor === stop.id ? stop.id : null;
  // A board can open a planner and another board. Back restores the parent's filter, even at the same stop.
  const boardDepth = tasks.state.details.filter(task => task.kind === 'stop' || task.kind === 'journeyStop').length;
  const [filters, setFilters] = useState<{ stop: Stop; line?: string }[]>(initial?.filters ?? []);
  const filter = filters[boardDepth - 1];
  const requestedLine = filter?.stop === opened ? filter.line : undefined;
  const boardLine = requestedLine && stop?.lines.includes(requestedLine) ? requestedLine : undefined;
  const selectBoardLine = useCallback((line?: string) => {
    if (opened && stop && (line === undefined || stop.lines.includes(line))) {
      setFilters(current => [...current.slice(0, boardDepth - 1), { stop: opened, line }]);
    }
  }, [stop, opened, boardDepth]);
  const board = useStopBoard({
    stop: stop && opened, line: boardLine, openSheet: true,
    active: !!stop && appActive && !navigationVisible && boardInFront(tasks.state) && !fallbackStopId,
  });
  const checkingPlatform = !!stop && !!board.schedules.meta && board.schedules.meta.packageHash !== catalogHash;
  const fallbackBoard = useProviderBoard({
    identity: fallbackStopId ?? '', enabled: !!fallbackStopId && consent.accepted,
    active: !!fallbackStopId && appActive && !navigationVisible && boardInFront(tasks.state),
    load: signal => transitous.getGttStopFallbackBoard(stop!, { signal }),
  });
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
  const railBoard = useProviderBoard({
    identity: railSource ? `${railSource.key}:${railEvent}` : '', enabled: requestedRail && !!railSource && consent.accepted,
    active: !!station && appActive && !navigationVisible && !tasks.state.settings,
    load: signal => transitous.getRailStationBoard(railSource!, { event: railEvent, signal }),
  });
  const following = followBoarding(navigation.snapshot, navigation.transitPlan);
  const followLeg = following?.leg ?? null;
  const followStop = useMemo(() => { void catalogHash; return followLeg ? matchJourneyStop(followLeg.fromStop) : null; }, [followLeg, catalogHash]);
  // At busy stops, other lines can exhaust the board limit before the selected departure appears.
  const followLine = followStop ? matchJourneyLine(followStop, followLeg?.line) : undefined;
  const canCheck = useBoardWindow(followLeg, !!followStop && appActive && navigationVisible);
  const followBoard = useStopBoard({
    stop: canCheck ? followStop : null, line: followLine, alerts: false,
    active: canCheck && !!followStop && appActive && navigationVisible && navigation.snapshot.mode === 'transit',
  });
  const { suspend: suspendStopBoard } = board;
  const { suspend: suspendFollowBoard } = followBoard;
  const { suspend: suspendRail } = railBoard;
  const { suspend: suspendFallback } = fallbackBoard;
  // Suspend each transport before a late provider response can reach a hidden view.
  const suspend = useCallback(() => {
    suspendStopBoard(); suspendFollowBoard(); suspendRail(); suspendFallback();
  }, [suspendStopBoard, suspendFollowBoard, suspendRail, suspendFallback]);
  // A board stops before React renders a different stop or a task in front of it.
  useTaskTransitions(tasks, (previous, next) => {
    const before = boardIdentity(previous);
    if (before && (before !== boardIdentity(next) || (boardInFront(previous) && !boardInFront(next)))) suspendStopBoard();
    // Another stop (or none) closes the Transitous replacement: each stop starts from GTT again.
    if (before && before !== boardIdentity(next)) setFallbackFor(null);
  });
  const snapshot = useSyncExternalStore(savedTravel.subscribe, savedTravel.getSnapshot, savedTravel.getSnapshot);
  const [stopsBusy, setStopsBusy] = useState(false);
  const mutateSavedStops = useCallback(async (action: () => Promise<boolean>) => {
    if (stopsBusy) return;
    setStopsBusy(true);
    try { await action(); }
    finally { setStopsBusy(false); }
  }, [stopsBusy]);
  const savedStop = useCallback((id: string) => {
    const entry = snapshot.stops.find(item => item.saved.id === id);
    return entry?.current ? entry : undefined;
  }, [snapshot.stops]);
  const { dispatch, getState } = tasks;
  const openStop = useCallback((next: Stop, line?: string, options?: { fromPlace: boolean }) => {
    setFilters([{ stop: next, line: line && next.lines.includes(line) ? line : undefined }]);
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
  const fallback = useMemo(() => ({
    stopId: fallbackStopId, board: fallbackBoard,
    open: () => { if (stop) setFallbackFor(stop.id); },
    close: () => setFallbackFor(null),
  }), [fallbackStopId, fallbackBoard, stop]);
  const acceptTransitous = useCallback(() => {
    if (station) requestRail(true);
    void transitousConsent.accept();
  }, [station]);
  const openJourneyStop = useCallback((next: Stop, requested?: string) => {
    // A native tap can arrive after an editor or another board has already claimed the sheet.
    const currentTask = getState();
    if (navigationVisible || currentTask.travel.mode !== 'transit' || !plannerInFront(currentTask)) return;
    const line = next.lines.length > 1 ? matchJourneyLine(next, requested) : undefined;
    setFilters(current => [...current.slice(0, boardDepth), { stop: next, line }]);
    Keyboard.dismiss();
    location.cancel();
    dispatch({ type: 'openJourneyStop', stop: next });
    camera.focus(next.coordinate);
  }, [camera, location, dispatch, getState, boardDepth, navigationVisible]);
  return {
    nearbyStops, stop, board, boardLine, missingBoardLine: boardLine ? undefined : requestedLine,
    checkingPlatform, filters, selectBoardLine, follow: { leg: followLeg, stop: followStop, board: followBoard },
    nearbyStations, rail: { station, event: railEvent, paused: !requestedRail, setEvent: chooseRailEvent, board: railBoard }, fallback, consent, acceptTransitous, openStation,
    savedTravel: snapshot, stopsBusy, savedStop, mutateSavedStops, openStop, openJourneyStop, suspend };
}

export const [TransitProvider, useTransitContext] = createFeatureContext<Transit>('Transit');
