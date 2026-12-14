import { View } from "react-native";
import { disputedPin } from "../../services/branch-review";
import { Chip, SectionHeader } from "../../ui";
import { useDistanceReference } from "../map/useDistanceReference";
import { PlaceRow } from "../places/PlaceRow";
import { usePlacesContext } from "../places/usePlaces";
import { SEARCH_CATEGORIES } from "./categories";
import { RecentSuggestions, useRecentPlaces } from "./RecentPlaces";
import { useSearchContext } from "./useSearch";

/** Keep common categories and the most recent choice within reach above the keyboard. */
export function CategoryShortcuts() {
  const { chooseCategory } = useSearchContext();
  const { saved, openPlace } = usePlacesContext();
  const reference = useDistanceReference();
  const recent = useRecentPlaces();
  const shortcuts = saved.filter(item => !disputedPin(item) && !recent.places.some(place => place.id === item.id)).slice(0, 3);
  return (
    <>
      <View className="flex-row flex-wrap gap-2 px-3 py-2">
        {SEARCH_CATEGORIES.map(item => (
          <Chip key={item.query} label={item.label} icon={item.icon} onPress={() => chooseCategory(item.query)} />
        ))}
      </View>
      <RecentSuggestions places={recent.places} writeError={recent.error === "write"} onChoose={openPlace} />
      {shortcuts.length ? <>
        <SectionHeader title="Dai tuoi salvati" />
        {shortcuts.map(place => (
          <PlaceRow key={place.id} place={place} compact saved hideBookmark reference={reference} onPress={() => openPlace(place)} />
        ))}
      </> : null}
    </>
  );
}
