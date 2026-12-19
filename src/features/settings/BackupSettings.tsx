import { useState } from 'react';
import { Alert, Platform } from 'react-native';
import { FileTooLarge, pickTextFile, saveTextFile } from '../../platform/backup-files';
import { backupFileName, BackupError, createBackup, MAX_BACKUP_BYTES, type BackupFailure, type BackupImport } from '../../services/backup';
import { importSavedRows, loadSavedPlaces } from '../../services/favorites';
import { layerPreferences } from '../../services/layer-preferences';
import { savedTravel } from '../../services/saved-travel';
import { ListRow } from '../../ui';
import { Text } from '../../ui/Text';
import { usePlacesContext } from '../places/usePlaces';

const backup = createBackup({
  places: { load: loadSavedPlaces, add: importSavedRows },
  travel: savedTravel,
  layers: { current: () => layerPreferences.getSnapshot().ready ? layerPreferences.getSnapshot().layers : null, replace: layerPreferences.replace },
});

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const FAILURES: Record<BackupFailure, string> = {
  unreadable: 'Il file scelto non è una copia di avoid maps.',
  unsupported: 'La copia viene da una versione più recente dell’app. Aggiorna l’app e riprova.',
  'too-large': 'Il file è troppo grande per essere una copia di avoid maps.',
  storage: 'Importazione non riuscita: memoria non disponibile o troppi luoghi salvati.',
};

export function importSummary(result: BackupImport) {
  const parts = [
    result.places ? plural(result.places, 'luogo', 'luoghi') : '', result.stops ? plural(result.stops, 'fermata', 'fermate') : '',
    result.journeys ? plural(result.journeys, 'viaggio', 'viaggi') : '',
  ].filter(Boolean);
  const updated = result.updated ? `${plural(result.updated, 'luogo già salvato completato', 'luoghi già salvati completati')} con note o liste.` : '';
  const total = result.places + result.stops + result.journeys;
  const added = parts.length ? `${total === 1 ? 'Aggiunto' : 'Aggiunti'} ${parts.join(', ')}.` : updated || result.layers || result.incomplete ? '' : 'La copia non contiene nulla di nuovo.';
  return [added, updated, result.layers ? 'Livelli della mappa ripristinati.' : '', result.incomplete ? 'Alcuni elementi non sono stati salvati.' : ''].filter(Boolean).join(' ');
}

/**
 * I tuoi dati: one file the user keeps wherever they choose. The app has no account and stays out
 * of Android's backups, so this is how saved places move to another phone.
 */
export function BackupSettings() {
  const places = usePlacesContext();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  async function exportCopy() {
    setBusy(true);
    try {
      const { text, counts } = await backup.exportText();
      if (await saveTextFile(backupFileName(), text)) {
        setOutcome({ ok: true, text: `Copia salvata: ${plural(counts.places, 'luogo', 'luoghi')}, ${plural(counts.stops, 'fermata', 'fermate')}, ${plural(counts.journeys, 'viaggio', 'viaggi')}.` });
      }
    } catch { setOutcome({ ok: false, text: 'Copia non salvata. Riprova o scegli un’altra cartella.' }); }
    finally { setBusy(false); }
  }
  async function importCopy() {
    setBusy(true);
    try {
      const text = await pickTextFile(MAX_BACKUP_BYTES);
      if (text === null) return;
      const result = await backup.importText(text);
      await places.refresh().catch(() => undefined);
      setOutcome({ ok: !result.incomplete, text: importSummary(result) });
    } catch (error) {
      setOutcome({ ok: false, text: error instanceof BackupError ? FAILURES[error.reason] : error instanceof FileTooLarge ? FAILURES['too-large'] : 'File non leggibile. Scegli una copia salvata da avoid maps.' });
    } finally { setBusy(false); }
  }
  function confirmExport() {
    const title = 'Esportare una copia?';
    const warning = 'Il file contiene in chiaro i luoghi salvati, Casa e Lavoro, le note, le fermate e i viaggi. Chi lo apre può leggerli: tienilo dove ti fidi.';
    if (Platform.OS === 'web') { if (window.confirm(`${title}\n${warning}`)) void exportCopy(); return; }
    Alert.alert(title, warning, [{ text: 'Annulla', style: 'cancel' }, { text: 'Scegli cartella', onPress: () => { void exportCopy(); } }], { cancelable: true });
  }
  return <>
    <ListRow title="Esporta una copia" subtitle="Luoghi con note e liste, fermate, viaggi e livelli in un file che tieni tu" icon="download-outline" kind="none"
      onPress={busy ? undefined : confirmExport} />
    <ListRow title="Importa una copia" subtitle="Aggiunge ciò che manca: non sostituisce e non cancella nulla" icon="push-outline" kind="none"
      onPress={busy ? undefined : () => { void importCopy(); }} />
    {outcome ? <Text accessibilityLiveRegion="polite" className={`px-4 pt-2 text-sm leading-5 ${outcome.ok ? 'text-success' : 'text-danger'}`}>{outcome.text}</Text> : null}
  </>;
}
