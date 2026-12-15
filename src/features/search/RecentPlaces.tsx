import { useSyncExternalStore } from 'react';
import { View } from 'react-native';
import type { Place } from '../../domain/types';
import { recentPlaces } from '../../services/recent-places';
import { IconButton, ListRow, Notice, useHairlines } from '../../ui';
import { placeCategoryLabel } from '../places/category-label';

export function useRecentPlaces() {
  return useSyncExternalStore(recentPlaces.subscribe, recentPlaces.getSnapshot, recentPlaces.getSnapshot);
}

export function RecentWriteError() {
  return <Notice tone="danger" text="Modifica ai luoghi recenti non salvata. Alla riapertura potresti ritrovare i dati precedenti."
    action="Riprova" onAction={() => { void recentPlaces.retry(); }} />;
}

/** Present published names and addresses directly. Never turn a shortcut back
 * into search text, especially after the online search preference changes. */
export function RecentSuggestions({ places, writeError, onChoose }: {
  places: readonly Place[]; writeError: boolean; onChoose: (place: Place) => void;
}) {
  const hairlines = useHairlines();
  return <>
    {writeError ? <View className="px-4"><RecentWriteError /></View> : null}
    {places.map(place => {
      const location = place.address || placeCategoryLabel(place.category);
      const label = [place.name, location].filter(Boolean).join(', ');
      return <View key={place.id} style={hairlines.bottom} className="flex-row items-center pr-2">
        <View className="min-w-0 flex-1">
          <ListRow title={place.name} titleLines={0} subtitle={location} icon="time-outline" kind="none" divider={false}
            accessibilityLabel={`Recente, ${label}`} onPress={() => onChoose(place)} />
        </View>
        <IconButton label={`Rimuovi ${label} dai recenti`} icon="close" onPress={() => { void recentPlaces.remove(place.id); }} />
      </View>;
    })}
  </>;
}
