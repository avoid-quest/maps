import { useMemo, useState } from "react";
import { ScrollView, View } from "react-native";
import { disputedPin } from "../../services/branch-review";
import { listNames } from "../../services/pin-names";
import { savedTravel } from "../../services/saved-travel";
import { Chip, EmptyState, Notice, SegmentedControl, SheetFlatList } from "../../ui";
import type { SavedSection } from "../app/task-model";
import { useShellActions } from "../app/useShellActions";
import { useDistanceReference } from "../map/useDistanceReference";
import { usePlannerContext } from "../planner/usePlanner";
import { SavedTravelPanel } from "../transit/SavedTravelPanel";
import { savedSections } from "../transit/saved-travel-panel";
import { useTransitContext } from "../transit/useTransit";
import { PlaceRow } from "./PlaceRow";
import { usePlacesContext } from "./usePlaces";

/** The list last chosen, kept while the app runs: opening a place unmounts this sheet, and Back must find the same list. */
let rememberedList: string | null = null;

/** A saved itinerary must not push every place and stop below the fold. */
export function SavedSheet({ section }: { section?: SavedSection }) {
  const { saved, notes, openPlace, readFailed, reload } = usePlacesContext();
  const [chosen, setChosen] = useState(rememberedList);
  const choose = (name: string | null) => { rememberedList = name; setChosen(name); };
  const lists = useMemo(() => notes ? listNames(notes) : [], [notes]);
  // A list emptied elsewhere must not leave the sheet filtered on nothing.
  const list = chosen && lists.includes(chosen) ? chosen : null;
  // Home and work lead; the rest keep the order they were saved in.
  const rows = useMemo(() => {
    const rank = (id: string) => { const role = notes?.get(id)?.role; return role === "home" ? 0 : role === "work" ? 1 : 2; };
    const shown = list ? saved.filter(place => notes?.get(place.id)?.list === list) : saved;
    return shown.map((place, index) => ({ place, index })).sort((a, b) => rank(a.place.id) - rank(b.place.id) || a.index - b.index).map(item => item.place);
  }, [saved, notes, list]);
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
          data={rows}
          keyExtractor={place => place.id}
          renderItem={({ item }) => <PlaceRow place={item} saved compact hideBookmark reference={reference} onPress={() => openPlace(item)}
            onDirections={disputedPin(item) ? undefined : () => { void planner.beginRoute(item); }} />}
          extraData={reference}
          ListHeaderComponent={lists.length ? <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
            accessibilityLabel="Liste" contentContainerStyle={{ gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
            <Chip label="Tutti" selected={!list} onPress={() => choose(null)} />
            {lists.map(name => <Chip key={name} label={name} selected={list === name} onPress={() => choose(name)} />)}
          </ScrollView> : null}
          ListEmptyComponent={readFailed ? null : <EmptyState icon="bookmark-outline" title="Nessun preferito" description="Tocca Salva in un luogo, in una fermata o nel percorso." />}
          contentContainerStyle={{ paddingBottom: 24 }}
        />
      )}
    </>
  );
}
