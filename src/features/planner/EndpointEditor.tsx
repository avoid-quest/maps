import { useState } from 'react';
import { ActivityIndicator, ScrollView, TextInput, useWindowDimensions, View } from 'react-native';
import type { Place } from '../../domain/types';
import { recentPlaces } from '../../services/recent-places';
import { useThemeColors } from '../../theme';
import { Icon, IconButton, ListRow, useHairlines } from '../../ui';
import { Text, useInputSpacing } from '../../ui/Text';
import type { PlannerEndpoint, PlannerTask } from '../app/task-model';
import { useDistanceReference } from '../map/useDistanceReference';
import { useMapContext } from '../map/useMapModel';
import { PlaceRow } from '../places/PlaceRow';
import { usePlacesContext } from '../places/usePlaces';
import { SearchStatus } from '../search/SearchStatus';
import { usePlaceLookup } from '../search/usePlaceLookup';
import { SavedEndpoints } from './SavedEndpoints';
import { usePlannerContext } from './usePlanner';

/**
 * Searching for the origin or destination inside the planner: the same local, Photon (when allowed)
 * and stop search as the main field, saved places and a tap on the map. Only an origin can request GPS.
 */
export function EndpointEditor({ endpoint, task }: { endpoint: PlannerEndpoint; task: PlannerTask }) {
  const colors = useThemeColors();
  const hairlines = useHairlines();
  const planner = usePlannerContext();
  const { locate, camera, location } = useMapContext();
  const { saved, isSaved, pinNames } = usePlacesContext();
  const { text: query, resumed } = planner.editor;
  const setQuery = planner.editText;
  // A new task has its own search area. Keep it stable while the keyboard opens
  // and a previous city search or a late camera animation settles.
  const [center] = useState(() => camera.viewport());
  const lookup = usePlaceLookup(query, center, true, saved, location, resumed, pinNames);
  const submit = resumed ? planner.submitEditor : lookup.submit;
  const reference = useDistanceReference('search', lookup.center);
  const origin = endpoint === 'origin';
  const { width, fontScale, scale } = useWindowDimensions();
  const spacing = useInputSpacing(scale);
  const prompt = origin ? 'Cerca la partenza' : 'Cerca la destinazione';
  // Allow for sheet margins, the back action and the field's horizontal padding.
  const compact = Math.min(width, 434) - 130 < (origin ? 140 : 166) * fontScale;
  // A one-character stop code or line ("4") already yields stops.
  const typed = query.trim().length >= 2 || lookup.places.length > 0;
  const choose = (place: Place) => planner.chooseEndpoint(place);
  return (
    <View className="flex-1 gap-2 py-2">
      <View className="px-4">
        {/* Editable fields need a 3:1 boundary (WCAG 1.4.11); the decorative hairline is about 1.2:1. */}
        <View style={{ backgroundColor: hairlines.floating.backgroundColor, borderWidth: 1, borderColor: colors.textSecondary }} className="min-h-12 flex-row items-center rounded-full px-1">
          <IconButton icon="arrow-back" label="Torna al percorso" onPress={planner.closeEndpointEditor} />
          <TextInput
            autoFocus={!resumed}
            style={spacing}
            accessibilityLabel={prompt}
            className="min-h-12 min-w-0 flex-1 px-2 font-sans text-base text-primary"
            placeholder={compact ? (origin ? 'Partenza' : 'Destinazione') : prompt}
            placeholderTextColor={colors.textSecondary}
            selectionColor={colors.action}
            cursorColor={colors.action}
            value={query}
            onChangeText={text => { if (planner.task?.endpointWarning) planner.clearEndpointWarning(); setQuery(text); }}
            returnKeyType="search"
            autoCorrect={false}
            autoComplete="off"
            importantForAutofill="no"
            onSubmitEditing={submit}
          />
          {lookup.searching ? <View className="h-12 w-8 items-center justify-center"><ActivityIndicator size="small" color={colors.textPrimary} /></View> : null}
          {query ? <IconButton icon="close" label="Cancella testo" onPress={() => setQuery('')} /> : null}
        </View>
      </View>
      {planner.task?.endpointWarning ? <Text accessibilityLiveRegion="polite" className="px-4 text-sm text-caution">{planner.task.endpointWarning}</Text> : null}
      <ScrollView key={query.trim()} keyboardShouldPersistTaps="handled" className="flex-1">
      {!typed ? (
        <View>
          {origin ? <ListRow title="La tua posizione" icon="locate-outline" kind="none" onPress={() => { void locate('origin'); }} /> : null}
          <ListRow title="Scegli sulla mappa" icon="map-outline" kind="none" onPress={() => planner.pickEndpointOnMap(endpoint)} />
          <SavedEndpoints task={task} reference={reference} onChoose={choose} />
          <Text className="px-4 pt-3 text-sm leading-5 text-secondary">
            {lookup.policy === 'local-only' ? 'Solo ricerca locale: il testo resta sul dispositivo.' : 'Luoghi e fermate locali; nomi e indirizzi anche con Photon / OpenStreetMap.'}
          </Text>
        </View>
      ) : (
        <View>
          {lookup.error || lookup.onlinePaused || (lookup.onlineLookup && lookup.places.length > 0) ?
            <SearchStatus count={lookup.places.length} paused={lookup.onlinePaused} error={lookup.error}
              searching={lookup.searching} submit={submit} retry={lookup.retry} /> : null}
          {lookup.warning ? <Text accessibilityLiveRegion="polite" className="px-4 pb-2 text-sm text-caution">{lookup.warning}</Text> : null}
          {lookup.places.map(place => <PlaceRow compact key={place.id} place={place} saved={isSaved(place.id)} reference={reference}
            onPress={() => { if (choose(place)) void recentPlaces.remember(place); }} />)}
          {!lookup.places.length && !lookup.searching && !lookup.onlinePaused && !lookup.error && !lookup.warning ? (
            <View className="flex-row items-center gap-3 px-4 py-4">
              <Icon name="search-outline" size={20} color={colors.textSecondary} />
              <Text className="flex-1 text-sm leading-5 text-secondary">{lookup.policy === 'local-only' ? 'Nessuna corrispondenza locale. La ricerca online è disattivata.' : 'Nessuna corrispondenza. I dati possono essere incompleti.'}</Text>
            </View>
          ) : null}
          {!lookup.searching && !lookup.places.length ?
            <ListRow title="Scegli sulla mappa" icon="map-outline" kind="none" onPress={() => planner.pickEndpointOnMap(endpoint)} /> : null}
          {lookup.policy === 'local-only' ? <Text className="px-4 pt-2 text-sm text-secondary">Solo ricerca locale</Text> : null}
        </View>
      )}
      </ScrollView>
    </View>
  );
}
