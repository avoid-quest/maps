import { View } from "react-native";
import { savedTravel } from "../../services/saved-travel";
import { EmptyState, Notice, SegmentedControl, SheetFlatList } from "../../ui";
import type { SavedSection } from "../app/task-model";
import { useShellActions } from "../app/useShellActions";
import { useDistanceReference } from "../map/useDistanceReference";
import { usePlannerContext } from "../planner/usePlanner";
import { SavedTravelPanel } from "../transit/SavedTravelPanel";
import { savedSections } from "../transit/saved-travel-panel";
import { useTransitContext } from "../transit/useTransit";
import { PlaceRow } from "./PlaceRow";
import { usePlacesContext } from "./usePlaces";

/** A saved itinerary must not push every place and stop below the fold. */
export function SavedSheet({ section }: { section?: SavedSection }) {
  const { saved, openPlace, readFailed, reload } = usePlacesContext();
  const transit = useTransitContext();
  const planner = usePlannerContext();
  const reference = useDistanceReference();
  const { showSaved } = useShellActions();
  const { current, options } = savedSections(transit.savedTravel, saved.length, section);
  return (
    <>
      {readFailed ? <View className="px-4 py-2">
        <Notice tone="caution" text="Luoghi non leggibili. La ricerca resta locale per proteggere i nomi privati." action="Riprova" onAction={reload} />
      </View> : null}
      {current && options.length > 1 ? <View className="px-3 py-1">
        <SegmentedControl options={options} value={current} accessibilityLabel="Elementi salvati" onChange={showSaved} />
      </View> : null}
      {current && current !== "places" ? (
        <SavedTravelPanel key={current} section={current}
          snapshot={transit.savedTravel} journeyBusy={planner.journeyBusy} stopsBusy={transit.stopsBusy}
          onOpenJourney={planner.restoreJourney} onRemoveJourney={planner.removeJourney} onClearJourneys={planner.clearUnavailableJourneys}
          onOpenStop={transit.openStop}
          onRemoveStop={id => transit.mutateSavedStops(() => savedTravel.removeStop(id))}
          onClearStops={() => transit.mutateSavedStops(() => savedTravel.clearStops())}
        />
      ) : (
        <SheetFlatList
          data={saved}
          keyExtractor={place => place.id}
          renderItem={({ item }) => <PlaceRow place={item} saved compact hideBookmark reference={reference} onPress={() => openPlace(item)} />}
          extraData={reference}
          ListEmptyComponent={readFailed ? null : <EmptyState icon="bookmark-outline" title="Nessun preferito" description="Tocca Salva in un luogo, in una fermata o nel percorso." />}
          contentContainerStyle={{ paddingBottom: 24 }}
        />
      )}
    </>
  );
}
