import { useMemo } from "react";
import { EmptyState, ListRow, SheetFlatList } from "../../ui";
import { useDistanceReference } from "../map/useDistanceReference";
import { nearbyRows } from "./stop-labels";
import { StopRow } from "./StopRow";
import { useTransitContext } from "./useTransit";

/** Trasporti: the nearest stops and rail stations share one distance-sorted list. */
export function NearbyStops() {
  const { nearbyStops, nearbyStations, openStop, openStation } = useTransitContext();
  const reference = useDistanceReference("search");
  const rows = useMemo(() => nearbyRows(nearbyStops, nearbyStations, reference), [nearbyStops, nearbyStations, reference]);
  return (
    <SheetFlatList
      data={rows}
      keyExtractor={row => row.key}
      renderItem={({ item }) => "station" in item ? <ListRow
        icon="train-outline"
        title={item.station.name}
        subtitle="Treni · orari da Transitous"
        meta={item.distance.value}
        metaNote={item.distance.note ?? undefined}
        accessibilityLabel={`${item.station.name}, stazione ferroviaria, orari da Transitous, ${item.distance.spoken}`}
        onPress={() => openStation(item.station)}
      /> : <StopRow stop={item.stop} reference={reference} onPress={() => openStop(item.stop)} />}
      ListEmptyComponent={<EmptyState icon="bus-outline" title="Nessuna fermata in quest’area" description="Sposta la mappa verso Torino e cerca di nuovo nell’area." />}
      contentContainerStyle={{ paddingBottom: 24 }}
    />
  );
}
