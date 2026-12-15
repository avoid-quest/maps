import { requireOptionalNativeModule } from 'expo';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { LocationManager } from '@maplibre/maplibre-react-native';
import { diagnostics } from '../services/diagnostics';
import { createLocationLookup, LocationError, waitForLocation } from './location-request';
import { providerDiagnostic, providerLocationError, type LocationProviderStatus } from './location-provider-status';
export { LocationError, type CurrentLocation } from './location-request';

const nativeStatus = Platform.OS === 'android' ? requireOptionalNativeModule<{ getLocationProviderStatus?: () => Promise<LocationProviderStatus> }>('AvoidNavigation') : null;
async function readProviderStatus(): Promise<LocationProviderStatus | null> {
  // Older APKs do not expose this read-only diagnostic yet; their acquisition remains usable.
  try {
    const status = await nativeStatus?.getLocationProviderStatus?.();
    if (!status) return null;
    diagnostics.record({ type: 'location', state: providerDiagnostic(status) });
    return status;
  } catch { return null; }
}

/** The diagnostic state of a failed request: an approximate grant is recorded as such. */
const locationState = (error: LocationError) => error.code === 'imprecise' ? 'approximate' as const : error.code;

const lookup = createLocationLookup(async (request, needsPrecision) => {
  if (Platform.OS === 'android') {
    const coarse = PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION;
    const fine = PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION;
    const [hasCoarse, hasFine] = await Promise.all([PermissionsAndroid.check(coarse), PermissionsAndroid.check(fine)]);
    // Only an explicit request for a task that needs precision asks to upgrade an approximate grant.
    // Android shows its precise-location dialog when both permissions are requested together.
    if (hasCoarse && !hasFine && request && needsPrecision) {
      const results = await PermissionsAndroid.requestMultiple([coarse, fine]);
      const upgraded = results[fine] === PermissionsAndroid.RESULTS.GRANTED;
      diagnostics.record({ type: 'location', state: upgraded ? 'precise' : 'approximate' });
      return upgraded ? true : 'approximate';
    }
    if (hasCoarse || hasFine) {
      diagnostics.record({ type: 'location', state: hasFine ? 'precise' : 'approximate' });
      return hasFine ? true : 'approximate';
    }
    if (!request) return false;
    const results = await PermissionsAndroid.requestMultiple([coarse, fine]);
    const precise = results[fine] === PermissionsAndroid.RESULTS.GRANTED;
    const authorized = precise || results[coarse] === PermissionsAndroid.RESULTS.GRANTED;
    if (authorized) diagnostics.record({ type: 'location', state: precise ? 'precise' : 'approximate' });
    return precise ? true : authorized ? 'approximate' : false;
  }
  // The MapLibre iOS API cannot check permission without potentially prompting.
  return request && await LocationManager.requestPermissions();
}, async options => {
  diagnostics.record({ type: 'location', state: 'requested' });
  try {
    const unavailable = providerLocationError(await readProviderStatus(), false);
    if (unavailable) throw unavailable;
    const position = await waitForLocation(LocationManager, inactive => {
      const subscription = AppState.addEventListener('change', state => { if (state !== 'active') inactive(); });
      if (AppState.currentState === 'background' || AppState.currentState === 'inactive') inactive();
      return () => subscription.remove();
    }, options);
    diagnostics.record({ type: 'location', state: 'fix' });
    return position;
  } catch (error) {
    if (error instanceof LocationError && error.code === 'timeout') error = providerLocationError(await readProviderStatus(), true) ?? error;
    diagnostics.record({ type: 'location', state: error instanceof LocationError ? locationState(error) : 'unavailable' });
    throw error;
  }
});

export const getAuthorizedLocation = lookup.getAuthorizedLocation;
export const locationAuthorized = lookup.isAuthorized;
export async function getCurrentLocation(options?: { precise?: boolean }) {
  try { return await lookup.getCurrentLocation(options); }
  catch (error) {
    if (error instanceof LocationError && error.code === 'denied') diagnostics.record({ type: 'location', state: 'denied' });
    throw error;
  }
}
