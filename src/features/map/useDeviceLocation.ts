import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Coordinate } from '../../domain/types';
import { getAuthorizedLocation, getCurrentLocation, locationAuthorized } from '../../platform/location';
import type { TaskModel } from '../app/useTaskModel';
import { browsingFix, isCurrentFix, locationZoom, usableForDistances, type BrowsingFix } from './browsing-fix';
import { DISTANCE_FIX_MAX_AGE_MS } from './distance-reference';
import { createLocationRequests, type LocationOutcome } from './location-requests';
import type { MapCamera } from './useMapCamera';

export type { LocationOutcome };
export interface DeviceLocation {
  /** The last browsing fix; never a navigation-quality position. */
  coordinate: Coordinate | null;
  /** Source timestamp, including the age of a cached sample. */
  fixedAt: number | null;
  accuracy: number | null;
  usableForDistances: boolean;
  /** Android already granted precise location: a planner may request a fresh origin without asking. */
  authorized: boolean;
  /** Reads the current precise grant without prompting. */
  checkAuthorized(): Promise<boolean>;
  locating: boolean;
  message: string;
  setMessage(message: string): void;
  /** A user choice supersedes any pending request, including a planner origin request and a pending Locate centre. */
  cancel(): void;
  /**
   * Requests a fresh fix; resolves null when a later request or cancellation superseded it.
   * `recenter` (Locate) centres the camera on the first fix this request leads to and resolves with
   * it, including one that arrives after Android's permission dialog suspended the request.
   * `precise` (an explicit route origin) asks Android to upgrade an approximate grant and fails at once
   * with `Posizione imprecisa` when it stays approximate. Automatic requests never prompt for precision.
   */
  acquire(options?: { recenter?: boolean; precise?: boolean }): Promise<LocationOutcome | null>;
  /** Adopts a position accepted elsewhere, such as the last guidance position. */
  accept(fix: BrowsingFix): void;
}

/**
 * Foreground browsing location. While the app is active and guidance is not visible,
 * an already-authorized fix is requested once; explicit requests go through acquire.
 */
export function useDeviceLocation({ tasks, camera, appActive, navigationVisible }: {
  tasks: TaskModel; camera: MapCamera; appActive: boolean; navigationVisible: boolean;
}): DeviceLocation {
  const [fix, setFix] = useState<BrowsingFix | null>(null);
  const [locating, setLocating] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [message, setMessage] = useState('');
  const { dispatch } = tasks;
  const { adoptInitialFix, centerOnFix } = camera;
  const record = useCallback((sample: BrowsingFix | null) => setFix(previous =>
    previous && sample && isCurrentFix(previous, Date.now()) && previous.fixedAt > sample.fixedAt ? previous : sample), []);
  // Expire the browsing marker even if the user leaves the map untouched in the foreground.
  useEffect(() => {
    if (!fix) return;
    const timer = setTimeout(() => setFix(current => current === fix ? null : current),
      Math.max(0, fix.fixedAt + DISTANCE_FIX_MAX_AGE_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [fix]);
  const latest = useRef({ record, centerOnFix, adoptInitialFix, dispatch });
  useLayoutEffect(() => { latest.current = { record, centerOnFix, adoptInitialFix, dispatch }; });
  const [requests] = useState(() => createLocationRequests({
    locate: async options => browsingFix(await getCurrentLocation(options)),
    now: Date.now,
    record: sample => latest.current.record(sample),
    center: sample => latest.current.centerOnFix(sample.coordinate, locationZoom(sample)),
    adopt: sample => latest.current.adoptInitialFix(sample.coordinate, locationZoom(sample)),
    setLocating,
    cancelled: () => latest.current.dispatch({ type: 'locationRequestCancelled' }),
  }));
  const { suspend, acquire } = requests;
  // A chosen alternative supersedes both the pending fix and its recovery advice.
  const cancel = useCallback(() => { setMessage(''); requests.cancel(); }, [requests]);

  useEffect(() => {
    if (!appActive) { suspend(); record(null); return; }
    if (navigationVisible) return;
    let active = true;
    void locationAuthorized().then(granted => { if (active) setAuthorized(granted); }, () => undefined);
    const id = requests.current();
    setLocating(true);
    void getAuthorizedLocation().then(position => {
      if (!active) return;
      // Only this check's own outcome may end the intent; a newer Locate is not cancelled by it.
      if (!position) { requests.foregroundFailed(id); return; }
      if (id === requests.current()) setMessage('');
      requests.foregroundFix(browsingFix(position), id);
    }).catch(error => {
      if (active && id === requests.current()) {
        setMessage(error instanceof Error ? error.message : 'Posizione non disponibile. Riprova dal pulsante posizione.');
        requests.foregroundFailed(id, error);
      }
    }).finally(() => {
      if (active && id === requests.current()) setLocating(false);
    });
    return () => { active = false; };
  }, [appActive, navigationVisible, suspend, record, requests]);

  const now = Date.now();
  const current = appActive && isCurrentFix(fix, now) ? fix : null;
  return { coordinate: current?.coordinate ?? null, fixedAt: current?.fixedAt ?? null, accuracy: current?.accuracy ?? null,
    usableForDistances: usableForDistances(current, now), authorized, checkAuthorized: locationAuthorized, locating, message, setMessage, cancel, acquire, accept: record };
}
