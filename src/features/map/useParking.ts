import { useEffect, useRef, useSyncExternalStore } from 'react';
import { dataUpdates } from '../../services/data-updates';
import { parking, PARKING_REFRESH_MS, type ParkingData } from '../../services/parking';
import { useAppActive } from '../app/useAppActive';

const selectParkingData = () => parking.getSnapshot().data;
const selectAutomatic = () => dataUpdates.getSnapshot().automatic;

/**
 * The free spaces behind the Parcheggi layer. While the layer is shown and the app is in front the
 * feed is asked when the layer comes up and then every five minutes; with automatic updates off it
 * is asked only by an explicit action (switching the layer on, the refresh row of a car park).
 * Subscribes only to `data`, so loading/error transitions never re-render the map.
 */
export function useParking(shown: boolean): ParkingData | null {
  const data = useSyncExternalStore(parking.subscribe, selectParkingData, selectParkingData);
  const automatic = useSyncExternalStore(dataUpdates.subscribe, selectAutomatic, selectAutomatic);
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
  return data;
}
