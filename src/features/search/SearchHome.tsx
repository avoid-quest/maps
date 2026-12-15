import { useState } from "react";
import { ScrollView, View } from "react-native";
import { disputedPin } from "../../services/branch-review";
import { placeVisit, type HistoryEntry } from "../../services/search-history";
import { Button, Chip, SectionHeader } from "../../ui";
import { useShellActions } from "../app/useShellActions";
import { useDistanceReference } from "../map/useDistanceReference";
import { PlaceRow } from "../places/PlaceRow";
import { usePlacesContext } from "../places/usePlaces";
import { usePlannerContext } from "../planner/usePlanner";
import { useTransitContext } from "../transit/useTransit";
import { SEARCH_CATEGORIES } from "./categories";
import { HistoryRows, HistoryWriteError, useHistory } from "./History";
import { useSearchContext } from "./useSearch";

const RECENT_PREVIEW = 8;

/** Each history entry reopens what it was: a search runs again, a place, stop or route opens. */
export function useOpenHistory() {
  const { runQuery } = useSearchContext();
  const { openPlace } = usePlacesContext();
  const { beginRoute } = usePlannerContext();
  const { openStop } = useTransitContext();
  return (entry: HistoryEntry) => {
    if (entry.kind === "query") runQuery(entry.text);
    else if (entry.kind === "stop") openStop(entry.stop);
    else if (entry.kind === "route") void beginRoute(entry.place);
    else openPlace(entry.place);
  };
}

/** The focused, empty search: one row of categories, then recent activity and a few saved places. */
export function SearchHome() {
  const { chooseCategory } = useSearchContext();
  const { saved, openPlace } = usePlacesContext();
  const { toggleSettings } = useShellActions();
  const reference = useDistanceReference();
  const history = useHistory();
  const open = useOpenHistory();
  const [expanded, setExpanded] = useState(false);
  const recent = expanded ? history.entries : history.entries.slice(0, RECENT_PREVIEW);
  const shortcuts = saved.filter(item => !disputedPin(item) &&
    !history.entries.some(entry => placeVisit(entry) && entry.place.id === item.id)).slice(0, 3);
  return (
    <>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        accessibilityLabel="Categorie" contentContainerStyle={{ gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}>
        {SEARCH_CATEGORIES.map(item => (
          <Chip key={item.query} label={item.label} icon={item.icon} onPress={() => chooseCategory(item.query)} />
        ))}
      </ScrollView>
      {history.error === "write" ? <View className="px-4"><HistoryWriteError /></View> : null}
      {recent.length ? <>
        <SectionHeader title="Recenti" action="Gestisci" actionLabel="Gestisci la cronologia" onAction={toggleSettings} />
        <HistoryRows entries={recent} reference={reference} onChoose={open} />
        {history.entries.length > recent.length ? <View className="items-start px-2">
          <Button variant="quiet" icon="chevron-down" onPress={() => setExpanded(true)}>Mostra tutti</Button>
        </View> : null}
      </> : null}
      {shortcuts.length ? <>
        <SectionHeader title="Salvati" />
        {shortcuts.map(place => (
          <PlaceRow key={place.id} place={place} compact saved hideBookmark reference={reference} onPress={() => openPlace(place)} />
        ))}
      </> : null}
    </>
  );
}
