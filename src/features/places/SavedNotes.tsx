import { View } from "react-native";
import { ROLE_LABELS, type PlaceRole } from "../../services/pin-names";
import { Chip, type IconName } from "../../ui";
import { Text } from "../../ui/Text";
import { useFeedback } from "../app/feedback";
import { usePlacesContext } from "./usePlaces";

const ROLE_ICONS: Record<PlaceRole, IconName> = { home: "home-outline", work: "briefcase-outline" };

/**
 * What the user keeps about a saved place: whether it is home or work, a list and a note. These
 * stay in the favourites row on the device; sharing the place or opening it elsewhere never sends them.
 */
export function SavedNotes({ id }: { id: string }) {
  const { notes, updateDetails, edit } = usePlacesContext();
  const { report } = useFeedback();
  if (!notes) return null;
  const mine = notes.get(id) ?? {};
  const setRole = (role: PlaceRole) => {
    void updateDetails(id, { role: mine.role === role ? null : role }).catch(() => report("Modifica non salvata. Riprova."));
  };
  return (
    <View className="gap-2 px-4 py-1">
      <View className="flex-row flex-wrap gap-2">
        {(Object.keys(ROLE_LABELS) as PlaceRole[]).map(role => (
          <Chip key={role} label={ROLE_LABELS[role]} icon={ROLE_ICONS[role]} selected={mine.role === role} onPress={() => setRole(role)}
            accessibilityLabel={mine.role === role ? `${ROLE_LABELS[role]}, selezionato. Tocca per togliere` : `Segna come ${ROLE_LABELS[role]}`} />
        ))}
        <Chip label={mine.list ?? "Lista"} icon="list-outline" selected={!!mine.list} onPress={() => edit({ id, field: "list" })}
          accessibilityLabel={mine.list ? `Lista ${mine.list}. Cambia lista` : "Aggiungi a una lista"} />
        <Chip label={mine.note ? "Modifica nota" : "Nota"} icon="create-outline" onPress={() => edit({ id, field: "note" })}
          accessibilityLabel={mine.note ? "Modifica la nota privata" : "Aggiungi una nota privata"} />
      </View>
      {mine.note ? <Text selectable accessibilityLabel={`Nota privata: ${mine.note}`} className="text-base leading-6 text-primary">{mine.note}</Text> : null}
    </View>
  );
}
