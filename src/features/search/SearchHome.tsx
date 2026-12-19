import { useState } from "react";
import { Keyboard, ScrollView, View } from "react-native";
import { disputedPin } from "../../services/branch-review";
import { ROLE_LABELS, type PlaceRole } from "../../services/pin-names";
import { placeVisit, type HistoryEntry } from "../../services/search-history";
import { Button, Chip, SectionHeader, type IconName } from "../../ui";
import { useFeedback } from "../app/feedback";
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
const SAVED_STOPS = 4;
const ROLES: { role: PlaceRole; icon: IconName; unset: string }[] = [
  { role: "home", icon: "home-outline", unset: "Casa non impostata" }, { role: "work", icon: "briefcase-outline", unset: "Lavoro non impostato" },
];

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

/**
 * The focused, empty search: the user's own shortcuts (home, work, saved stops), one row of
 * categories, then recent activity and a few saved places.
 */
export function SearchHome() {
  const { chooseCategory } = useSearchContext();
  const { saved, openPlace, roles } = usePlacesContext();
  const { beginRoute } = usePlannerContext();
  const { savedTravel, openStop } = useTransitContext();
  const { report } = useFeedback();
  const stops = savedTravel.stops.slice(0, SAVED_STOPS);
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
        accessibilityLabel="Le tue scorciatoie" contentContainerStyle={{ gap: 8, paddingHorizontal: 12, paddingTop: 8 }}>
        {ROLES.map(({ role, icon, unset }) => {
          const place = roles[role];
          return <Chip key={role} label={ROLE_LABELS[role]} icon={icon} selected={!!place}
            accessibilityLabel={place ? `Indicazioni per ${ROLE_LABELS[role]}` : unset}
            onPress={() => {
              if (place) { void beginRoute(place); return; }
              // The hint is hidden behind the keyboard: close it first.
              Keyboard.dismiss();
              report(`Per impostare ${ROLE_LABELS[role]}: salva un luogo e tocca ${ROLE_LABELS[role]} nella sua scheda.`);
            }} />;
        })}
        {stops.map(({ current, line }) => (
          <Chip key={current.id + (line ?? "")} icon="bus-outline" label={[current.name, line].filter(Boolean).join(" · ")}
            accessibilityLabel={`Partenze da ${current.name}${line ? `, linea ${line}` : ""}`} onPress={() => openStop(current, line)} />
        ))}
      </ScrollView>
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
