import { useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { searchPreferences } from '../../services/search-preferences';
import { Notice } from '../../ui';
import { PreferenceSwitch } from './PreferenceSwitch';

/** Ricerca: one switch. What Photon receives is in the privacy page. */
export function SearchSettings() {
  const snapshot = useSyncExternalStore(searchPreferences.subscribe, searchPreferences.getSnapshot, searchPreferences.getSnapshot);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function choose(online: boolean) {
    setBusy(true);
    setFailed(!await searchPreferences.setPolicy(online ? 'local-and-online' : 'local-only'));
    setBusy(false);
  }
  const unknown = snapshot.ready && !snapshot.preferenceKnown;
  const online = snapshot.ready && !unknown && snapshot.policy === 'local-and-online';
  return <View className="gap-2 px-4">
    <PreferenceSwitch label="Ricerca online" value={online} disabled={!snapshot.ready || busy}
      status={!snapshot.ready ? 'Caricamento…' : online ? 'Photon riceve il testo cercato e la zona della mappa' : 'Solo dati sul dispositivo, copertura parziale'}
      onChange={value => void choose(value)} />
    {unknown ? <Notice tone="danger" text="Preferenza non leggibile: ricerca online sospesa." action="Mantieni disattivata" onAction={() => void choose(false)} /> : null}
    {failed ? <Notice tone="danger" text="Scelta non salvata: vale solo fino alla chiusura dell’app." /> : null}
  </View>;
}
