import { useEffect, useRef, useSyncExternalStore } from 'react';
import { dataUpdates } from '../../services/data-updates';
import { parking, PARKING_REFRESH_MS, type ParkingSnapshot } from '../../services/parking';
import { useAppActive } from '../app/useAppActive';

/**
 * The free spaces behind the Parcheggi layer. While the layer is shown and the app is in front the
 * feed is asked when the layer comes up and then every five minutes; with automatic updates off it
 * is asked only by an explicit action (switching the layer on, the refresh row of a car park).
 */
export function useParking(shown: boolean): ParkingSnapshot {
  const snapshot = useSyncExternalStore(parking.subscribe, parking.getSnapshot, parking.getSnapshot);
  const { automatic } = useSyncExternalStore(dataUpdates.subscribe, dataUpdates.getSnapshot, dataUpdates.getSnapshot);
  // Set in the event handler: a timer due between leaving the app and React's cleanup asks nothing.
  const front = useRef(true);
  const active = useAppActive(visible => { front.current = visible; if (!visible) parking.cancel(); });
  useEffect(() => {
    if (!shown || !active || !automatic) return;
    const ask = () => { if (front.current) void parking.refresh(); };
    ask();
    const timer = setInterval(ask, PARKING_REFRESH_MS);
    return () => clearInterval(timer);
  }, [shown, active, automatic]);
  return snapshot;
}
