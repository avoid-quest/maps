import type { SavedTravelFailure, SavedTravelSnapshot } from '../../services/saved-travel';
import type { SavedSection } from '../app/task-model';

export function showJourney(snapshot: SavedTravelSnapshot) {
  return !!snapshot.journeys.length || snapshot.journeyStatus !== 'ready' || !!snapshot.journeyFailure;
}

export function showStops(snapshot: SavedTravelSnapshot) {
  return snapshot.stops.length > 0 || snapshot.stopsStatus !== 'ready' || !!snapshot.stopsFailure;
}

/** Keep loading and recovery actions available, but make an empty section take no space. */
export function hasSavedTravel(snapshot: SavedTravelSnapshot) {
  return showJourney(snapshot) || showStops(snapshot);
}

/** One local collection at a time, shared by the card and the pins behind it. */
export function savedSections(snapshot: SavedTravelSnapshot, places: number, requested?: SavedSection) {
  const options: { value: SavedSection; label: string }[] = [];
  if (places) options.push({ value: 'places', label: 'Luoghi' });
  if (showStops(snapshot)) options.push({ value: 'stops', label: 'Fermate' });
  if (showJourney(snapshot)) options.push({ value: 'journey', label: 'Viaggi' });
  // Removing the last item in a group must not leave the user in an empty tab.
  const current = options.find(option => option.value === requested)?.value ?? options[0]?.value;
  return { current, options };
}

export function savedTravelFailureMessage(failure: SavedTravelFailure | null): string | null {
  if (!failure) return null;
  const messages: Record<SavedTravelFailure, string> = {
    'invalid-data': 'I dati salvati non sono leggibili. Puoi rimuoverli e salvare una nuova copia.',
    'too-large': 'I dati superano lo spazio previsto per una copia locale. La copia salvata non è stata modificata.',
    'storage-unavailable': 'Memoria locale non disponibile. L’operazione non è riuscita: riprova.',
    'stop-unavailable': 'Fermata non riconosciuta nel pacchetto attuale. Scegli una fermata dall’elenco Trasporti.',
    'line-unavailable': 'La linea non risulta nei nuovi orari. Scegli un’altra linea o salva la fermata senza filtro.',
    'limit-reached': 'Hai raggiunto il limite di fermate salvate. Rimuovine una prima di aggiungerne altre.',
    'journeys-full': 'Lo spazio per i viaggi è esaurito. Rimuovi un viaggio da Salvati e riprova.',
    'not-ready': 'Caricamento dei salvataggi in corso. Riprova tra poco.',
  };
  return messages[failure];
}
