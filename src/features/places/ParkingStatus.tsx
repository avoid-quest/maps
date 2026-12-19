import { useSyncExternalStore } from "react";
import { View } from "react-native";
import type { Place } from "../../domain/types";
import { parking, PARKING_SOURCE_URL, parkingLot } from "../../services/parking";
import { ListRow } from "../../ui";
import { Text } from "../../ui/Text";
import { useFeedback } from "../app/feedback";
import { journeyTime } from "../planner/journey-presentation";

/** The live free spaces of a car park from Turin's open feed, with the time the source measured them. Asking is an explicit action here. */
export function ParkingStatus({ place }: { place: Place }) {
  const { data, loading, error } = useSyncExternalStore(parking.subscribe, parking.getSnapshot, parking.getSnapshot);
  const { openLink } = useFeedback();
  const lot = parkingLot(place.id, data);
  const failed = error === "offline" ? "Serve una connessione per i posti liberi." : error ? "Posti liberi non disponibili da 5T. Riprova più tardi." : "";
  return <>
    <View className="gap-1 px-4 py-2">
      {lot ? <>
        <Text accessibilityLiveRegion="polite" selectable className="text-base font-semibold leading-6 text-primary">
          {lot.free === null ? `Posti liberi non comunicati · ${lot.total} posti in tutto` : `Posti liberi: ${lot.free} su ${lot.total}`}
        </Text>
        <Text className="text-sm leading-5 text-secondary">
          {`${data!.measuredAt ? `Misurati alle ${journeyTime(data!.measuredAt)}` : `Ricevuti alle ${journeyTime(data!.retrievedAt)}`} · il numero cambia in fretta e può non valere al tuo arrivo.`}
        </Text>
      </> : <Text className="text-sm leading-5 text-secondary">{data ? "Questo parcheggio non è più nell’elenco di 5T." : "Posti liberi non ancora richiesti."}</Text>}
      {failed ? <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-caution">{failed}</Text> : null}
    </View>
    <ListRow icon="refresh-outline" kind="none" title={loading ? "Aggiornamento in corso…" : "Aggiorna i posti liberi"} subtitle="Una richiesta a 5T, uguale per tutti: non dice dove sei"
      onPress={loading ? undefined : () => { void parking.refresh(); }} />
    <ListRow kind="external" icon="document-text-outline" title="Open data della mobilità" subtitle="Città di Torino / 5T · IODL 2.0" onPress={() => openLink(PARKING_SOURCE_URL)} />
  </>;
}
