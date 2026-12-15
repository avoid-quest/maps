import { requireOptionalNativeModule } from 'expo';
import { PermissionsAndroid, Platform } from 'react-native';
import type { NavigationPlatform, NavigationSnapshot, NavigationStart, TransitAction, TransitNavigationStart } from '../domain/navigation';
import { idleNavigation } from '../domain/navigation';
import { prepareNavigation } from '../domain/navigation-permissions';
import { nativeRoadStart, nativeTransitStart } from '../domain/navigation-payload';

interface NativeNavigation {
  getLocationProviderStatus?(): Promise<{ guidanceEnabled: boolean }>;
  startNavigation(options: ReturnType<typeof nativeRoadStart>): Promise<NavigationSnapshot>;
  startTransitNavigation(options: ReturnType<typeof nativeTransitStart>): Promise<NavigationSnapshot>;
  confirmTransitStep(sessionId: string, action: TransitAction): Promise<NavigationSnapshot>;
  stopNavigation(sessionId: string | null): Promise<NavigationSnapshot>;
  retryNavigation(sessionId: string): Promise<NavigationSnapshot>;
  setMuted(sessionId: string, muted: boolean): Promise<NavigationSnapshot>;
  getSnapshot(): Promise<NavigationSnapshot>;
  addListener(event: 'onNavigationState', listener: (snapshot: NavigationSnapshot) => void): { remove(): void };
}
const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeNavigation>('AvoidNavigation') : null;
const unavailable = () => Promise.reject(new Error('navigation-unavailable'));
export const navigationPlatform: NavigationPlatform = {
  supported: native !== null,
  async prepareStart(options, current) {
    if (!native) throw new Error('navigation-unavailable');
    const fine = PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION;
    await prepareNavigation(options, current, {
      precise: () => PermissionsAndroid.check(fine),
      requestPrecise: async () => {
        const result = await PermissionsAndroid.requestMultiple([PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION, fine]);
        return result[fine] === PermissionsAndroid.RESULTS.GRANTED;
      },
      positioningAvailable: async () => (await native.getLocationProviderStatus?.().catch(() => null))?.guidanceEnabled === true,
      requestNotifications: Number(Platform.Version) >= 33
        ? () => PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS) : undefined,
    });
  },
  // Explicit, bridge-safe payloads: the native bridge rejects nested undefined/null before Kotlin runs.
  startNavigation: async (options: NavigationStart) => native ? native.startNavigation(nativeRoadStart(options)) : unavailable(),
  startTransitNavigation: async (options: TransitNavigationStart) => native ? native.startTransitNavigation(nativeTransitStart(options)) : unavailable(),
  confirmTransitStep: (sessionId, action) => native?.confirmTransitStep(sessionId, action) ?? unavailable(),
  stopNavigation: sessionId => native?.stopNavigation(sessionId) ?? Promise.resolve(idleNavigation),
  retryNavigation: sessionId => native?.retryNavigation(sessionId) ?? unavailable(),
  setMuted: (sessionId, muted) => native?.setMuted(sessionId, muted) ?? unavailable(),
  getSnapshot: () => native?.getSnapshot() ?? Promise.resolve(idleNavigation),
  subscribe: listener => {
    const subscription = native?.addListener('onNavigationState', listener);
    return () => subscription?.remove();
  },
};
