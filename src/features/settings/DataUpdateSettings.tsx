import { useMemo, useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { dataUpdates } from '../../services/data-updates';
import { stopListDay } from '../../services/stop-list';
import { dataDates } from '../../services/surveillance';
import { ListRow, Notice } from '../../ui';
import { Text } from '../../ui/Text';
import { updateSummary } from './data-update-text';
import { PreferenceSwitch } from './PreferenceSwitch';

/**
 * Dati della mappa: the files the phone refreshes for itself (cameras and checks from
 * OpenStreetMap, Turin's ZTL gates, MATO's stop list) and the pace of an open rail board. One switch stops every
 * automatic request for them; the explicit action below stays, because a tap is a choice.
 */
export function DataUpdateSettings() {
  const snapshot = useSyncExternalStore(dataUpdates.subscribe, dataUpdates.getSnapshot, dataUpdates.getSnapshot);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` stands for the copies read inside.
  const dates = useMemo(() => { try { return { ...dataDates(), stops: stopListDay() }; } catch { return null; } }, [snapshot.revision]);
  async function refresh() {
    setOutcome(null);
    setOutcome(updateSummary(await dataUpdates.refresh({ manual: true })));
  }
  return <>
    <View className="gap-2 px-4">
      <PreferenceSwitch label="Aggiornamenti automatici" value={snapshot.automatic} disabled={!snapshot.ready}
        status={!snapshot.ready ? 'Caricamento…' : snapshot.automatic
          ? 'Con l’app aperta: telecamere, controlli, varchi ZTL e fermate ogni settimana, tabelloni dei treni ogni minuto'
          : 'Nessuna richiesta automatica per questi dati: restano quelli già sul dispositivo'}
        onChange={value => { void dataUpdates.setAutomatic(value).then(stored => setUnsaved(!stored)); }} />
      {snapshot.ready && snapshot.storage === 'unavailable' && !snapshot.automatic && !unsaved
        ? <Notice tone="caution" text="Scelta non leggibile: aggiornamenti automatici sospesi finché non scegli di nuovo." /> : null}
      {unsaved ? <Notice tone="danger" text="Scelta non salvata: vale solo fino alla chiusura dell’app." /> : null}
    </View>
    <ListRow title={snapshot.updating ? 'Aggiornamento in corso…' : 'Aggiorna ora'} icon="refresh-outline" kind="none"
      subtitle={dates ? `Telecamere e controlli: OpenStreetMap del ${dates.extract} · Varchi ZTL: file del Comune ${dates.gates} · Fermate: elenco MATO del ${dates.stops}` : 'Dati non leggibili'}
      subtitleLines={0} onPress={snapshot.ready && !snapshot.updating ? () => { void refresh(); } : undefined} />
    {outcome ? <Text accessibilityLiveRegion="polite" className={`px-4 pt-2 text-sm leading-5 ${outcome.ok ? 'text-success' : 'text-danger'}`}>{outcome.text}</Text> : null}
  </>;
}
