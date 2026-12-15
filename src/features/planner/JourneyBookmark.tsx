import { Alert, Platform } from 'react-native';
import { savedTravel, type SavedJourney } from '../../services/saved-travel';
import type { PinNames } from '../../services/pin-names';
import { usePlacesContext } from '../places/usePlaces';
import { Button, IconButton } from '../../ui';
import { savedTravelFailureMessage } from '../transit/saved-travel-panel';
import { journeyDescription, journeyTitle } from './saved-journey';
import { usePlannerContext } from './usePlanner';

/** Leave the task title readable on a narrow phone or with larger text. */
export function bookmarkInHeader(width: number, fontScale: number) {
  return width >= 226 + 104 * fontScale;
}

export function confirmJourneyRemoval(journey: SavedJourney, remove: (journey: SavedJourney) => void, names?: PinNames | null) {
  const title = 'Rimuovere il viaggio dai salvati?';
  const details = journeyTitle(journey, names) + '\n' + journeyDescription(journey);
  if (Platform.OS === 'web') {
    if (window.confirm(title + '\n' + details)) remove(journey);
    return;
  }
  Alert.alert(title, details, [
    { text: 'Annulla', style: 'cancel' },
    { text: 'Rimuovi', style: 'destructive', onPress: () => remove(journey) },
  ], { cancelable: true });
}

export function JourneyBookmark({ compact }: { compact: boolean }) {
  const planner = usePlannerContext();
  const { pinNames } = usePlacesContext();
  const { task, routes, matchingJourney, savedJourney, journeyBusy } = planner;
  if (!routes.route || !task?.origin.ready || task.originStep !== 'idle') return null;
  const disabled = !savedJourney && (routes.loading || routes.retainedSelection || planner.savedTravel.journeyStatus === 'loading');
  const label = savedJourney ? 'Rimuovi viaggio' : matchingJourney ? 'Aggiorna viaggio salvato' : 'Salva viaggio';
  const reportFailure = (success: boolean) => {
    if (success) return;
    const state = savedTravel.getSnapshot();
    const message = state.journeyStatus === 'unavailable'
      ? 'Impossibile leggere i viaggi salvati. Controlla i dati in Salvati prima di riprovare.'
      : savedTravelFailureMessage(state.journeyFailure);
    if (!message) return;
    if (Platform.OS === 'web') window.alert(message);
    else Alert.alert('Viaggi salvati', message, [{ text: 'Chiudi' }]);
  };
  const act = () => {
    if (savedJourney) confirmJourneyRemoval(savedJourney, item => { void planner.removeJourney(item).then(reportFailure); }, pinNames);
    else void planner.saveJourney().then(reportFailure);
  };
  const icon = savedJourney ? 'bookmark' : matchingJourney ? 'refresh-outline' : 'bookmark-outline';
  return compact
    ? <IconButton icon={icon} label={label} busy={journeyBusy} disabled={disabled} onPress={act} />
    : <Button icon={savedJourney ? 'trash-outline' : icon} variant="secondary" loading={journeyBusy} disabled={disabled} onPress={act}>{label}</Button>;
}
