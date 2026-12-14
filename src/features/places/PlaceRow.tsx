import { View } from "react-native";
import type { Place } from "../../domain/types";
import { disputedPin } from "../../services/branch-review";
import { useThemeColors } from "../../theme";
import { Icon, ListRow, type IconName } from "../../ui";
import { distanceFrom, type DistanceReference } from "../map/distance-reference";
import { placeCategoryLabel } from "./category-label";
import { coordinateText } from "./place-sharing";
import { facilityDirection, facilityFee } from "./amenities";
import { usePlacesContext } from "./usePlaces";

export function placeIcon(place: Place): IconName {
  if (place.kind === "address") return "home-outline";
  if (place.kind === "street") return "trail-sign-outline";
  if (place.kind === "area") return "map-outline";
  if (place.category === "Fermata GTT" || place.category === "bus_stop") return "bus-outline";
  if (place.category === "tram_stop") return "train-outline";
  if (place.category === "station") return "train-outline";
  if (place.category === "pharmacy") return "medical-outline";
  if (place.category === "drinking_water") return "water-outline";
  if (place.category === "charging_station") return "flash-outline";
  if (place.category === "taxi" || place.category === "fuel") return "car-outline";
  if (place.category === "atm") return "cash-outline";
  if (place.category === "museum" || place.category === "gallery") return "library-outline";
  const label = (place.category || place.name).toLowerCase();
  return /super|market|spesa|grocery|discount_store/.test(label) ? "basket-outline"
    : /food|ristorante|restaurant|pizza|burger|mangiare/.test(label) ? "restaurant-outline"
      : /(?:^|[_ ])bar\b|caff|cafe|coffee/.test(label) ? "cafe-outline"
        : /shop|store|nego|cloth|abbigl/.test(label) ? "bag-handle-outline"
          : "location-outline";
}

/** A place in a list, with its distance from the device or, labelled, from the map centre. */
export function PlaceRow({ place, saved, reference, onPress, compact = false, actionLabel, hideBookmark = false }: {
  place: Place; saved: boolean; reference: DistanceReference; onPress: () => void;
  /** The containing list already says every row is saved. */
  hideBookmark?: boolean;
  actionLabel?: string;
  /** Show the address beneath the name while typing, retaining all fields in the spoken label. */
  compact?: boolean;
}) {
  const colors = useThemeColors();
  const { pinNames } = usePlacesContext();
  const title = pinNames?.get(place.id) ?? place.name;
  const pin = place.id.startsWith("point:");
  const category = pin ? "Segnaposto" : placeCategoryLabel(place.category);
  const address = pin ? coordinateText(place) : place.address;
  const label = compact && !pin && address && (!place.kind || place.kind === "place") && !/\d/.test(address)
    ? `${category} · ${address}` : address;
  const conflict = saved && disputedPin(place);
  const distance = conflict ? null : distanceFrom(reference, place.coordinate);
  const direction = distance && facilityDirection(place, reference, distance.meters);
  const fee = facilityFee(place);
  const facility = place.amenity?.unnamed || fee
    ? [place.amenity?.unnamed ? direction : category, fee, compact && address].filter(Boolean).join(" · ") : null;
  return (
    <ListRow
      title={title}
      titleLines={0}
      subtitle={conflict ? "Posizione incerta · verifica l’indirizzo" : actionLabel || facility || (compact ? label || category : category)}
      meta={distance?.value}
      metaNote={distance?.note ?? undefined}
      detail={compact && !conflict ? undefined : address ?? undefined}
      kind={compact ? "none" : "navigate"}
      icon={placeIcon(place)}
      trailing={saved && !hideBookmark ? <View accessibilityLabel="Salvato"><Icon name="bookmark" size={16} color={colors.textPrimary} /></View> : undefined}
      accessibilityLabel={[title, actionLabel, title !== category && category, fee, direction, distance?.spoken ?? "Posizione incerta, verifica l’indirizzo", address, saved ? "salvato" : ""].filter(Boolean).join(", ")}
      onPress={onPress}
    />
  );
}
