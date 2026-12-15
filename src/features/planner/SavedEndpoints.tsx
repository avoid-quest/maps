import { useMemo, useState } from 'react';
import { View } from 'react-native';
import type { Place } from '../../domain/types';
import { Button, SectionHeader } from '../../ui';
import type { PlannerTask } from '../app/task-model';
import type { DistanceReference } from '../map/distance-reference';
import { useDistanceReference } from '../map/useDistanceReference';
import { PlaceRow } from '../places/PlaceRow';
import { usePlacesContext } from '../places/usePlaces';
import { placeVisit } from '../../services/search-history';
import { HistoryRows, HistoryWriteError, useHistory } from '../search/History';
import { SAVED_PAGE, savedEndpoints } from './saved-endpoints';
import { usePlannerContext } from './usePlanner';

const RECENT_ENDPOINTS = 6;

export function SavedEndpoints({ task, reference, onChoose }: {
  task: PlannerTask; reference: DistanceReference; onChoose: (place: Place) => void;
}) {
  const { saved } = usePlacesContext();
  const { stops } = usePlannerContext().savedTravel;
  const [limit, setLimit] = useState(SAVED_PAGE);
  const history = useHistory();
  // Recent places and destinations that would make a different route. Searches and stops stay in the main search.
  const recent = useMemo(() => {
    if (!task.editing) return [];
    const visits = history.entries.filter(placeVisit);
    const usable = new Set(savedEndpoints(task, visits.map(entry => entry.place), [], RECENT_ENDPOINTS).map(place => place.id));
    return visits.filter(entry => usable.has(entry.place.id));
  }, [task, history.entries]);
  const suggestions = useMemo(() => recent.map(entry => entry.place), [recent]);
  const choices = useMemo(() => savedEndpoints(task, saved, stops, limit + 1, suggestions), [task, saved, stops, limit, suggestions]);
  return <>
    {task.editing && history.error === 'write' ? <View className="px-4"><HistoryWriteError /></View> : null}
    {recent.length ? <>
      <SectionHeader title="Recenti" />
      <HistoryRows entries={recent} reference={reference} onChoose={entry => { if ('place' in entry) onChoose(entry.place); }} />
    </> : null}
    {choices.length ? <SectionHeader title={task.editing ? 'Salvati' : 'Parti da un luogo salvato'} /> : null}
    {choices.slice(0, limit).map(place => <PlaceRow compact key={place.id} place={place} saved hideBookmark reference={reference} onPress={() => onChoose(place)} />)}
    {choices.length > limit ? <Button variant="quiet" icon="chevron-down" onPress={() => setLimit(size => size + SAVED_PAGE)}>Altri salvati</Button> : null}
  </>;
}

/** The expanded planner covers the map. Give it a direct way to expose
 * the map again, and let a saved origin start a route without the keyboard. */
export function ManualOrigin({ task }: { task: PlannerTask }) {
  const planner = usePlannerContext();
  const reference = useDistanceReference();
  return <>
    <Button variant="secondary" icon="map-outline" accessibilityLabel="Scegli la partenza sulla mappa"
      onPress={() => planner.pickEndpointOnMap('origin')}>Scegli sulla mappa</Button>
    <View className="-mx-4">
      <SavedEndpoints task={task} reference={reference} onChoose={place => planner.choosePoint(place.coordinate, place)} />
    </View>
  </>;
}
