import { useEffect, useState } from 'react';
import { AppState, Linking, PermissionsAndroid, Platform } from 'react-native';
import { ListRow } from '../../ui';
import { Text } from '../../ui/Text';
import { useMapContext } from '../map/useMapModel';

type Permission = 'precise' | 'approximate' | 'denied';

/** Android's current grant, read without asking, and again when the user returns from system settings. */
function useLocationPermission() {
  const [permission, setPermission] = useState<Permission | null>(null);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const { ACCESS_FINE_LOCATION: fine, ACCESS_COARSE_LOCATION: coarse } = PermissionsAndroid.PERMISSIONS;
    const read = () => {
      Promise.all([PermissionsAndroid.check(fine), PermissionsAndroid.check(coarse)]).then(
        ([precise, approximate]) => setPermission(precise ? 'precise' : approximate ? 'approximate' : 'denied'),
        () => setPermission(null));
    };
    read();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') read(); });
    return () => subscription.remove();
  }, []);
  return permission;
}

const LABELS: Record<Permission, string> = {
  precise: 'Consentita · precisa', approximate: 'Consentita · approssimativa', denied: 'Non consentita',
};

/** Posizione: the grant, a way to change it in Android, and the remembered map view. */
export function LocationSettings() {
  const permission = useLocationPermission();
  const { camera } = useMapContext();
  const [forgotten, setForgotten] = useState<boolean | null>(null);
  const android = Platform.OS === 'android';
  return <>
    <ListRow title="Permesso di posizione" icon="location-outline" kind={android ? 'external' : 'none'}
      subtitle={android ? permission ? LABELS[permission] : 'Lettura…' : 'Gestito dal browser'}
      accessibilityHint={android ? 'Apre le impostazioni Android dell’app' : undefined}
      onPress={android ? () => { void Linking.openSettings(); } : undefined} />
    <ListRow title="Dimentica l’ultima vista" subtitle="All’avvio senza posizione, la mappa riapre l’ultima zona" icon="refresh-outline" kind="none"
      onPress={() => { void camera.forgetLastView().then(setForgotten); }} />
    {forgotten !== null ? <Text accessibilityLiveRegion="polite" className={`px-4 pt-2 text-sm ${forgotten ? 'text-success' : 'text-danger'}`}>
      {forgotten ? 'Vista dimenticata. Senza posizione l’app si aprirà su Torino.' : 'Cancellazione non riuscita. Riprova.'}
    </Text> : null}
  </>;
}
