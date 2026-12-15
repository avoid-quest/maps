import { useState } from 'react';
import { View } from 'react-native';
import { searchHistory } from '../../services/search-history';
import { Button, Notice } from '../../ui';
import { Text } from '../../ui/Text';
import { HistoryWriteError, useHistory } from '../search/History';
import { PreferenceSwitch } from './PreferenceSwitch';

/** Cronologia: on by default, kept only on this device; off also deletes it. */
export function HistorySettings() {
  const { ready, enabled, error, entries } = useHistory();
  const [cleared, setCleared] = useState(false);
  const clear = () => { void searchHistory.clear().then(() => setCleared(!searchHistory.getSnapshot().error)); };
  const status = !ready ? 'Caricamento…' : error === 'read' ? 'Sospesa' : !enabled ? 'Disattivata · non salva nulla'
    : `${entries.length ? `${entries.length} ${entries.length === 1 ? 'elemento' : 'elementi'}` : 'Vuota'} · solo su questo dispositivo`;
  return <View className="gap-2 px-4">
    <PreferenceSwitch label="Salva la cronologia" status={status} value={enabled} disabled={!ready || error === 'read'}
      onChange={value => { setCleared(false); void searchHistory.setEnabled(value); }} />
    {error === 'read' ? <Notice tone="danger" text="Cronologia non leggibile. Non viene registrato nulla finché non la cancelli."
      action="Cancella" onAction={clear} /> : null}
    {error === 'write' ? <HistoryWriteError /> : null}
    {entries.length ? <View className="items-start">
      <Button variant="secondary" icon="trash-outline" onPress={clear}>Cancella la cronologia</Button>
    </View> : null}
    {cleared && !entries.length ? <Text accessibilityLiveRegion="polite" className="text-sm text-success">Cronologia cancellata.</Text> : null}
  </View>;
}
