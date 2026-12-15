import React, { useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { Text } from '../../ui/Text';
import type { SearchPolicy } from '../../domain/types';
import { searchPreferences } from '../../services/search-preferences';
import { Button, Notice, useHairlines } from '../../ui';
import { PreferenceSwitch } from './PreferenceSwitch';

export function DiscoverySettings() {
  const snapshot = useSyncExternalStore(searchPreferences.subscribe, searchPreferences.getSnapshot, searchPreferences.getSnapshot);
  const hairlines = useHairlines();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  async function choose(policy: SearchPolicy) {
    setBusy(true);
    const saved = await searchPreferences.setPolicy(policy);
    setFeedback(saved ? 'Salvato.' : 'Salvataggio non riuscito. Scelta attiva solo per questa sessione.');
    setBusy(false);
  }
  return <View style={[hairlines.top, hairlines.bottom]} className="gap-3 py-5">
    <PreferenceSwitch label="Solo ricerca locale" value={snapshot.policy === 'local-only'} disabled={!snapshot.ready || busy}
      status={!snapshot.ready ? 'Caricamento della preferenza…' : !snapshot.preferenceKnown ? 'Attiva per precauzione' : snapshot.policy === 'local-only' ? 'Attiva' : 'Disattivata'}
      onChange={local => void choose(local ? 'local-only' : 'local-and-online')} />
    <Text className="text-sm leading-6 text-secondary">Se attiva, cerca solo nei dati del dispositivo. La copertura è parziale. Se disattiva, Photon riceve i nomi e gli indirizzi digitati e la zona approssimativa della mappa.</Text>
    <Text className="text-sm leading-6 text-secondary">I nomi che dai ai segnaposto restano sul dispositivo. Se la ricerca corrisponde a un nome privato, l’app cerca solo in locale.</Text>
    <Text className="text-sm leading-6 text-secondary">Il caricamento delle mappe online, il calcolo dei percorsi e gli aggiornamenti in tempo reale continuano a usare la rete.</Text>
    {snapshot.ready && !snapshot.preferenceKnown ? <>
      <Notice tone="danger" text="Preferenza non leggibile. Ricerca online sospesa: scegli di nuovo." />
      <Button variant="secondary" disabled={busy} onPress={() => void choose('local-only')}>Conferma solo locale</Button>
    </> : null}
    {feedback ? <View accessibilityLiveRegion="polite"><Notice text={feedback} tone={snapshot.storage === 'unavailable' ? 'danger' : 'success'} /></View> : null}
  </View>;
}
