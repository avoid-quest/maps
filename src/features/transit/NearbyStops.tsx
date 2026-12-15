import { useMemo } from "react";
import { ActivityIndicator, View } from "react-native";
import { useThemeColors } from "../../theme";
import { EmptyState, ListRow, Notice, SheetFlatList, Text } from "../../ui";
import { useDistanceReference } from "../map/useDistanceReference";
import { journeyTime } from "../planner/journey-presentation";
import { nearbyRows } from "./stop-labels";
import { StopRow } from "./StopRow";
import { useTransitContext } from "./useTransit";

/** Trasporti: the nearest MATO stops and rail stations share one distance-sorted list. */
export function NearbyStops() {
  const { nearbyStops, nearby, nearbyStations, openStop, openStation } = useTransitContext();
  const colors = useThemeColors();
  const reference = useDistanceReference();
  const rows = useMemo(() => nearbyRows(nearbyStops, nearbyStations, reference), [nearbyStops, nearbyStations, reference]);
  const header = nearby.error ? <View className="px-4 pb-2">
    <Notice tone="caution" action="Riprova" onAction={nearby.retry} text={nearbyStops.length && nearby.fetchedAt
      ? `Fermate delle ${journeyTime(nearby.fetchedAt)} · ${nearby.error === "offline" ? "senza connessione" : "aggiornamento non riuscito"}`
      : nearby.error === "offline" ? "Fermate vicine non disponibili senza connessione." : "Fermate vicine non disponibili. Riprova più tardi."} />
  </View> : nearby.loading && !nearbyStops.length ? <View accessibilityLiveRegion="polite" className="flex-row items-center gap-3 px-4 py-2">
    <ActivityIndicator color={colors.action} /><Text className="flex-1 text-sm text-secondary">Cerco le fermate vicine…</Text>
  </View> : null;
  return (
    <SheetFlatList
      data={rows}
      keyExtractor={row => row.key}
      ListHeaderComponent={header}
      renderItem={({ item }) => "station" in item ? <ListRow
        icon="train-outline"
        title={item.station.name}
        subtitle="Treni · orari da Transitous"
        meta={item.distance.value}
        metaNote={item.distance.note ?? undefined}
        accessibilityLabel={`${item.station.name}, stazione ferroviaria, orari da Transitous, ${item.distance.spoken}`}
        onPress={() => openStation(item.station)}
      /> : <StopRow stop={item.stop} reference={reference} onPress={() => openStop(item.stop)} />}
      ListEmptyComponent={nearby.loading || nearby.error ? null : <EmptyState icon="bus-outline" title="Nessuna fermata in quest’area"
        description="Sposta la mappa: le fermate vicine si aggiornano quando la mappa si ferma." />}
      contentContainerStyle={{ paddingBottom: 24 }}
    />
  );
}
