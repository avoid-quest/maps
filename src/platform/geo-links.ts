import { requireOptionalNativeModule } from 'expo';
import { Linking, Platform } from 'react-native';

interface GeoLinks {
  take(): string | null;
  addListener(event: 'onResume', listen: () => void): { remove(): void };
  openElsewhere(uri: string): Promise<void>;
}
export const geoLinks = Platform.OS === 'android' ? requireOptionalNativeModule<GeoLinks>('AvoidGeoLinks') : null;

export async function openOtherMap(uri: string): Promise<void> {
  if (Platform.OS !== 'android') return Linking.openURL(uri);
  // A generic Android VIEW would allow this same app to handle its own handoff.
  if (!geoLinks) throw new Error('No map chooser');
  await geoLinks.openElsewhere(uri);
}
