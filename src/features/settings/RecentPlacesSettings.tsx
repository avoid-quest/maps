import { View } from 'react-native';
import { RECENT_LIMIT, recentPlaces } from '../../services/recent-places';
import { Button, Notice } from '../../ui';
import { Text } from '../../ui/Text';
import { RecentWriteError, useRecentPlaces } from '../search/RecentPlaces';
import { PreferenceSwitch } from './PreferenceSwitch';

export function RecentPlacesSettings() {
  const { ready, enabled, error, places } = useRecentPlaces();
  const status = !ready ? 'Caricamento…' : error ? 'Sospesa' : !enabled ? 'Disattivata' : !places.length
    ? 'Attiva · elenco vuoto' : `Attiva · ${places.length} ${places.length === 1 ? 'luogo' : 'luoghi'}`;
  return <View className="gap-3">
    <PreferenceSwitch label="Ricorda i luoghi recenti" status={status} value={enabled}
      disabled={!ready || (!enabled && !!error)} onChange={value => { void recentPlaces.setEnabled(value); }} />
    <Text className="text-sm leading-5 text-secondary">
      Conserva sul dispositivo gli ultimi {RECENT_LIMIT} luoghi scelti nei risultati, anche quando imposti un percorso. Non registra il testo digitato. Se disattivi questa opzione, i recenti vengono cancellati.
    </Text>
    {error === 'read' ? <Notice tone="danger" text="Luoghi recenti non leggibili. La raccolta è sospesa."
      action="Cancella i dati dei recenti" onAction={() => { void recentPlaces.clear(); }} /> : null}
    {error === 'write' ? <RecentWriteError /> : null}
    {places.length ? <Button variant="secondary" icon="trash-outline" onPress={() => { void recentPlaces.clear(); }}>
      Cancella i luoghi recenti
    </Button> : null}
  </View>;
}
