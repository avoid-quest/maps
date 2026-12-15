import { useMemo, useState } from 'react';
import { View } from 'react-native';
import type { Place } from '../../domain/types';
import { Button, SectionHeader } from '../../ui';
import type { PlannerTask } from '../app/task-model';
import type { DistanceReference } from '../map/distance-reference';
import { useDistanceReference } from '../map/useDistanceReference';
import { PlaceRow } from '../places/PlaceRow';
import { usePlacesContext } from '../places/usePlaces';
import { RecentSuggestions, useRecentPlaces } from '../search/RecentPlaces';
import { SAVED_PAGE, savedEndpoints } from './saved-endpoints';
import { usePlannerContext } from './usePlanner';

export function SavedEndpoints({ task, reference, onChoose }: {
  task: PlannerTask; reference: DistanceReference; onChoose: (place: Place) => void;
}) {
  const { saved } = usePlacesContext();
  const { stops } = usePlannerContext().savedTravel;
  const [limit, setLimit] = useState(SAVED_PAGE);
  const recent = useRecentPlaces();
  const suggestions = useMemo(() => task.editing ? savedEndpoints(task, recent.places, []) : [], [task, recent.places]);
  const choices = useMemo(() => savedEndpoints(task, saved, stops, limit + 1, suggestions), [task, saved, stops, limit, suggestions]);
  return <>
    {task.editing ? <RecentSuggestions places={suggestions} writeError={recent.error === 'write'} onChoose={onChoose} /> : null}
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
