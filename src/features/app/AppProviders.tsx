import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, type ReactNode } from 'react';
import { searchHistory } from '../../services/search-history';
import { savedTravel } from '../../services/saved-travel';
import { searchPreferences } from '../../services/search-preferences';
import { transitCache } from '../../services/transit-cache';
import { transitousConsent } from '../../services/transitous-consent';
import { useDeviceLocation } from '../map/useDeviceLocation';
import { useMapCamera } from '../map/useMapCamera';
import { MapProvider, useMapModel } from '../map/useMapModel';
import { NavigationProvider, useNavigation } from '../navigation/useNavigation';
import { PlacesProvider, usePlaces } from '../places/usePlaces';
import { PlannerProvider, usePlanner } from '../planner/usePlanner';
import { useHistoryRecorder } from '../search/useHistoryRecorder';
import { SearchProvider, useSearch } from '../search/useSearch';
import { TransitProvider, useTransit } from '../transit/useTransit';
import { FeedbackProvider, useAppFeedback } from './feedback';
import { SheetProvider, useSheetState } from './sheet';
import { useAndroidBack } from './useAndroidBack';
import { useAppActive } from './useAppActive';
import { useGeoLinks } from './useGeoLinks';
import { ShellActionsProvider, useShellController } from './useShellActions';
import { TaskStateProvider, useTaskModel } from './useTaskModel';
import { useRestoredTask, useTaskRecovery } from './useTaskRecovery';

/**
 * Composes the feature hooks in dependency order and exposes each through its own
 * context. Lifecycle suspension and Android Back are wired here, once.
 */
export function AppProviders({ children }: { children: ReactNode }) {
  const suspendActiveWork = useRef(() => {});
  const appActive = useAppActive(active => { if (!active) suspendActiveWork.current(); });
  const navigation = useNavigation(appActive);
  const initial = useRestoredTask();
  const tasks = useTaskModel(initial?.state);
  const feedback = useAppFeedback(tasks);
  const camera = useMapCamera(initial?.view);
  const sheet = useSheetState(tasks, camera, initial?.pages);
  const location = useDeviceLocation({ tasks, camera, appActive, navigationVisible: navigation.visible });
  const map = useMapModel({ tasks, camera, location });
  const places = usePlaces({ tasks, camera, location, feedback });
  const search = useSearch({ tasks, camera, location, sheet, saved: places.saved, pinNames: places.pinNames,
    initialQuery: initial?.query, appActive, navigationVisible: navigation.visible });
  const transit = useTransit({ tasks, camera, location, appActive, navigation, initial });
  const planner = usePlanner({ tasks, camera, location, navigation, sheet, appActive, suspendBoard: transit.suspend, initial });
  const shell = useShellController({ tasks, camera, location, sheet, search });
  const stage = useTaskRecovery({ tasks, camera, sheet, search, planner, transit, navigating: navigation.visible });
  suspendActiveWork.current = () => { stage.current(); search.suspend(); planner.suspend(); transit.suspend(); };
  useAndroidBack({ tasks, navigation, sheet, search, location });
  useHistoryRecorder(tasks);
  useGeoLinks({ appActive, tasks, navigation, search, places });
  useEffect(() => {
    void searchPreferences.initialize(AsyncStorage);
    void searchHistory.initialize(AsyncStorage);
    void savedTravel.initialize(AsyncStorage);
    void transitousConsent.initialize(AsyncStorage);
    void transitCache.load(AsyncStorage);
  }, []);
  return (
    <TaskStateProvider value={tasks.state}>
      <ShellActionsProvider value={shell}>
        <SheetProvider value={sheet}>
          <FeedbackProvider value={feedback}>
            <NavigationProvider value={navigation}>
              <MapProvider value={map}>
                <SearchProvider value={search}>
                  <PlacesProvider value={places}>
                    <TransitProvider value={transit}>
                      <PlannerProvider value={planner}>
                        {children}
                      </PlannerProvider>
                    </TransitProvider>
                  </PlacesProvider>
                </SearchProvider>
              </MapProvider>
            </NavigationProvider>
          </FeedbackProvider>
        </SheetProvider>
      </ShellActionsProvider>
    </TaskStateProvider>
  );
}
