import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../ui/Text';
import type { Stop } from '../../domain/types';
import { journeyKey, type SavedJourney, type SavedTravelSnapshot } from '../../services/saved-travel';
import { savedJourneyRows } from '../../services/saved-journey-check';
import { stopTitle } from './stop-labels';
import { Button, IconButton, ListRow, Notice, SheetFlatList } from '../../ui';
import { useDistanceReference } from '../map/useDistanceReference';
import { usePlacesContext } from '../places/usePlaces';
import { useSearchContext } from '../search/useSearch';
import { StopRow } from './StopRow';
import { confirmJourneyRemoval } from '../planner/JourneyBookmark';
import { journeyDescription, journeyTitle } from '../planner/saved-journey';
import { TRAVEL_MODES } from '../planner/travel-modes';
import { savedTravelFailureMessage } from './saved-travel-panel';
import { journeyDate, journeyTime } from '../planner/journey-presentation';

function ConfirmRemoval({ question, busy, onCancel, onConfirm }: {
  question: string; busy: boolean; onCancel(): void; onConfirm(): void;
}) {
  return <View className="gap-1 px-4 py-2">
    <Text accessibilityLiveRegion="polite" className="text-base font-medium text-primary">{question}</Text>
    <View className="flex-row flex-wrap items-center gap-2">
      <Button variant="secondary" disabled={busy} onPress={onCancel}>Annulla</Button>
      <Button variant="quiet" icon="trash-outline" loading={busy} onPress={onConfirm}>Rimuovi</Button>
    </View>
  </View>;
}

export function SavedTravelPanel({ section, snapshot, journeyBusy, stopsBusy, onOpenJourney, onRemoveJourney, onClearJourneys, onOpenStop, onRemoveStop, onClearStops }: {
  section: 'journey' | 'stops';
  snapshot: SavedTravelSnapshot; journeyBusy: boolean; stopsBusy: boolean;
  onOpenJourney: (journey: SavedJourney) => void; onRemoveJourney: (journey: SavedJourney) => void; onClearJourneys: () => void;
  onOpenStop: (stop: Stop, line?: string) => void; onRemoveStop: (id: string) => void; onClearStops: () => void;
}) {
  const reference = useDistanceReference();
  const { openPlace, pinNames } = usePlacesContext();
  const { openLocalQuery } = useSearchContext();
  const [editing, setEditing] = useState(false);
  // A changed snapshot invalidates confirmation, including after a write failure or package switch.
  const [removing, setRemoving] = useState<{ snapshot: SavedTravelSnapshot; kind: 'journey' | 'stops' } | null>(null);
  const pending = removing?.snapshot === snapshot ? removing.kind : null;
  const journeyError = savedTravelFailureMessage(snapshot.journeyFailure);
  const stopsError = savedTravelFailureMessage(snapshot.stopsFailure);
  const { journeys, stops } = snapshot;
  // Only inspect the bounded collection while Viaggi is visible. A clock
  // tick, a location update or toggling Gestisci must not repeat the lookup.
  const rows = useMemo(() => section === 'journey' ? savedJourneyRows(journeys) : [], [journeys, section]);
  if (section === 'journey') return (
    <SheetFlatList
      data={rows}
      keyExtractor={({ journey }) => journeyKey(journey)}
      contentContainerStyle={{ paddingBottom: 24 }}
      ListHeaderComponent={<View>
        <View className="flex-row items-center gap-2 px-4">
          <Text accessibilityRole="header" className="flex-1 text-sm font-medium text-secondary">Percorsi da aggiornare</Text>
          {snapshot.journeyStatus === 'unavailable' ? <IconButton
            icon="trash-outline" label="Cancella dati dei viaggi" disabled={journeyBusy}
            onPress={() => setRemoving({ snapshot, kind: 'journey' })} />
            : journeys.length ? <Button variant="quiet" onPress={() => setEditing(value => !value)}>
              {editing ? 'Fine' : 'Gestisci'}
            </Button> : null}
        </View>
        {snapshot.journeyStatus === 'loading' ? <Text className="px-4 text-sm text-secondary">Carico i viaggi salvati…</Text> : null}
        {journeyError ? <View className="px-4"><Notice tone="danger" text={journeyError} /></View> : null}
        {pending === 'journey' ? <ConfirmRemoval question="Cancellare tutti i dati dei viaggi non leggibili?"
          busy={journeyBusy} onCancel={() => setRemoving(null)} onConfirm={onClearJourneys} /> : null}
      </View>}
      renderItem={({ item: { journey: item, origin, destination } }) => {
        const mode = TRAVEL_MODES.find(mode => mode.id === item.query.mode)!;
        const title = journeyTitle(item, pinNames);
        const description = journeyDescription(item);
        const conflict = destination ?? origin;
        const warning = destination ? 'Destinazione da verificare' : 'Partenza da verificare';
        const subtitle = conflict ? `${warning}\n${description}` : description;
        const source = `Consultato il ${journeyDate(item.plan.fetchedAt)} alle ${journeyTime(item.plan.fetchedAt)} · ${item.plan.source}`;
        return <View className="flex-row items-center">
          <View className="min-w-0 flex-1">
            <ListRow icon={conflict ? 'warning-outline' : mode.icon} title={title} titleLines={0} subtitle={subtitle} kind="none"
              subtitleLines={0} accessibilityLabel={`${title}, ${subtitle}. Da aggiornare. ${source}`}
              accessibilityHint={conflict ? 'Apri il luogo per controllare l’indirizzo' : 'Apri il viaggio salvato'}
              onPress={() => conflict ? openPlace(conflict) : onOpenJourney(item)} />
            {destination && origin ? <ListRow icon="warning-outline" title="Verifica anche la partenza"
              subtitle={origin.name} subtitleLines={0} onPress={() => openPlace(origin)} /> : null}
          </View>
          {editing ? <IconButton icon="trash-outline" label={`Rimuovi ${title}, ${description}`}
            disabled={journeyBusy} onPress={() => confirmJourneyRemoval(item, onRemoveJourney, pinNames)} /> : null}
        </View>;
      }}
    />
  );
  return (
    <SheetFlatList
      data={stops}
      keyExtractor={({ saved }) => saved.id}
      contentContainerStyle={{ paddingBottom: 24 }}
      ListHeaderComponent={<View>
        <View className="flex-row items-center gap-2 px-4">
          <Text accessibilityRole="header" className="flex-1 text-base font-semibold text-primary">Fermate salvate</Text>
          {stops.length ? <Button variant="quiet" onPress={() => { setEditing(value => !value); setRemoving(null); }}>
            {editing ? 'Fine' : 'Gestisci'}
          </Button> : null}
        </View>
        {snapshot.stopsStatus === 'loading' ? <Text className="px-4 text-sm text-secondary">Carico le fermate salvate…</Text> : null}
        {stopsError ? <View className="px-4"><Notice tone="danger" text={stopsError} /></View> : null}
      </View>}
      renderItem={({ item: { saved, current, line } }) => (
          <View className="flex-row items-center">
            <View className="min-w-0 flex-1">
              {!current ? <ListRow title={stopTitle(saved)} icon="warning-outline"
                subtitle={`Fermata ${saved.code} non riconosciuta. Cerca per nome.`} subtitleLines={0}
                onPress={() => openLocalQuery(`fermata ${stopTitle(saved)}`, saved.coordinate)} />
                : saved.line && !line ? <ListRow title={stopTitle(current)} icon="warning-outline"
                  subtitle={`Fermata ${current.code} · linea ${saved.line} non indicata nei nuovi orari. Vedi tutte le linee.`}
                  subtitleLines={0} onPress={() => onOpenStop(current)} />
                : <StopRow stop={current} line={line} reference={reference} onPress={() => onOpenStop(current, line)} />}
            </View>
            {editing ? <IconButton icon="trash-outline" label={`Rimuovi fermata ${saved.code} dai salvati`}
              disabled={stopsBusy} onPress={() => onRemoveStop(saved.id)} /> : null}
          </View>
      )}
      ListFooterComponent={pending === 'stops' ? <ConfirmRemoval
          question={stops.length ? 'Rimuovere tutte le fermate salvate?' : 'Cancellare i dati delle fermate non leggibili?'}
          busy={stopsBusy} onCancel={() => setRemoving(null)} onConfirm={() => { setEditing(false); onClearStops(); }} />
          : (editing && stops.length > 1) || snapshot.stopsStatus === 'unavailable' ? <View className="self-start px-4">
            <Button icon="trash-outline" variant="quiet" disabled={stopsBusy} onPress={() => setRemoving({ snapshot, kind: 'stops' })}>
              {stops.length ? 'Rimuovi tutte le fermate' : 'Cancella dati delle fermate'}
            </Button>
          </View> : null}
    />
  );
}
