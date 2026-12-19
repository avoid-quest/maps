import { useMemo, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { utilities } from "../../data/osm-manifest.json";
import { dataUpdates } from "../../services/data-updates";
import { layerPreferences, type MapLayerId } from "../../services/layer-preferences";
import { parking } from "../../services/parking";
import { listedStops, stopListDay } from "../../services/stop-list";
import { dataDates, gateData, gateFreshness, watchData, type WatchSite } from "../../services/surveillance";
import { Button, Notice } from "../../ui";
import { Text } from "../../ui/Text";
import { useFeedback } from "../app/feedback";
import { usePlacesContext } from "../places/usePlaces";
import { PreferenceSwitch } from "../settings/PreferenceSwitch";
import { parkingStale, parkingWhen } from "./parking-text";

const count = (value: number) => value.toLocaleString("it-IT");
function siteCounts(sites: readonly WatchSite[]) {
  const of = (...kinds: WatchSite["kind"][]) => count(sites.filter(site => kinds.includes(site.kind)).length);
  return sites.length ? `${of("police")} sedi delle forze dell’ordine, ${of("military")} aree militari e ${of("prison", "detention")} carceri e CPR mappati` : "Arrivano con il prossimo aggiornamento dei dati";
}
const Group = ({ title }: { title: string }) => <Text accessibilityRole="header" className="px-4 pb-1 pt-4 text-sm font-semibold text-secondary">{title}</Text>;

/**
 * Livelli: what the map draws besides the basemap and the open task. Every layer but Parcheggi
 * comes from data already on the device, so its switch sends nothing anywhere. Counts say
 * "mappati": the absence of a symbol is never evidence that nothing is there.
 */
export function LayersSheet({ now }: { now: number }) {
  const snapshot = useSyncExternalStore(layerPreferences.subscribe, layerPreferences.getSnapshot, layerPreferences.getSnapshot);
  const { saved } = usePlacesContext();
  const { openLink } = useFeedback();
  const [failed, setFailed] = useState(false);
  // The extracts are small and read only here and when one of their layers is on. A refresh on the phone shows at once.
  const { revision, automatic } = useSyncExternalStore(dataUpdates.subscribe, dataUpdates.getSnapshot, dataUpdates.getSnapshot);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` stands for the copies read inside.
  const watch = useMemo(() => { try { return { ...watchData(), gates: gateData().gates.length, dates: dataDates(), source: gateFreshness() }; } catch { return null; } }, [revision]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` stands for the stop list read inside.
  const stops = useMemo(() => { try { return `${count(listedStops().length)} fermate dell’elenco del ${stopListDay()}: tocca una fermata per le partenze`; } catch { return "Dati non disponibili"; } }, [revision]);
  // Named only while the data in use still lack them: a refresh can bring a newly mapped zone.
  const mapped = (name: string) => !!watch?.zones.some(zone => zone.city === 'Torino' && zone.name.toLowerCase().includes(name));
  const absent = [mapped('romana') ? '' : 'Area Romana', mapped('valentino') ? '' : 'ZTL Valentino', 'le strade riservate ai mezzi pubblici'].filter(Boolean);
  const missing = `A Torino questi dati non coprono ${absent.join(', ')} e le aree pedonali: `;
  const row = (id: MapLayerId, label: string, status: string) => (
    <PreferenceSwitch key={id} label={label} status={status} value={snapshot.layers[id]} disabled={!snapshot.ready}
      onChange={value => {
        // Switching Parcheggi on is the request for its numbers, also with automatic updates off.
        if (id === "parking" && value) void parking.refresh();
        void layerPreferences.setLayer(id, value).then(stored => setFailed(!stored));
      }} />
  );
  const lots = useSyncExternalStore(parking.subscribe, parking.getSnapshot, parking.getSnapshot);
  const trouble = lots.loading ? " · aggiorno…" : lots.error === "offline" ? " · senza connessione" : lots.error ? " · aggiornamento non riuscito" : "";
  const stale = lots.data && !trouble && parkingStale(lots.data, now) ? " · da aggiornare" : "";
  const parkingStatus = !snapshot.layers.parking
    ? `Posti liberi nei parcheggi monitorati dal Comune: acceso, chiede i numeri a 5T ${automatic ? "ogni 5 minuti" : "una volta, perché gli aggiornamenti automatici sono spenti"}`
    : lots.data ? `${count(lots.data.lots.length)} parcheggi, posti liberi ${parkingWhen(lots.data, now)}${stale}${trouble}`
      : lots.loading ? "Chiedo i posti liberi a 5T…" : lots.error === "offline" ? "Serve una connessione per i posti liberi" : lots.error ? "Posti liberi non disponibili da 5T"
        // On again after a restart with automatic updates off: nothing asks until the user does.
        : "Posti liberi non richiesti: spegni e riaccendi Parcheggi per chiederli";
  return (
    <View className="pb-6">
      <Group title="I tuoi luoghi" />
      <View className="gap-2 px-4">
        {row("saved", "Luoghi salvati", saved.length ? `${count(saved.length)} sulla mappa, con il nome che hai dato` : "Compaiono qui quando salvi un luogo")}
      </View>
      <Group title="In giro" />
      <View className="gap-2 px-4">
        {row("stops", "Fermate", stops)}
        {row("water", "Fontanelle", `${count(utilities.drinking_water.total)} punti d’acqua potabile mappati`)}
        {row("toilets", "Bagni pubblici", `${count(utilities.toilets.total)} mappati`)}
        {row("cycleways", "Piste ciclabili", "Percorsi riservati alle bici; le corsie su strada non sono distinte")}
      </View>
      <Group title="In auto" />
      <View className="gap-2 px-4">
        {row("parking", "Parcheggi", parkingStatus)}
        {row("zones", "ZTL", watch ? `${count(watch.counts.zones)} zone mappate su OpenStreetMap e ${count(watch.gates)} varchi con telecamera pubblicati dal Comune` : "Dati non disponibili")}
        {row("enforcement", "Autovelox e semafori", watch ? `${count(watch.counts.speed)} autovelox e ${count(watch.counts.redLight)} controlli al semaforo mappati` : "Dati non disponibili")}
      </View>
      <Group title="Sorveglianza" />
      <View className="gap-2 px-4">
        {row("cameras", "Telecamere", watch ? `${count(watch.counts.cameras)} telecamere e ${count(watch.counts.plateReaders)} lettori di targhe mappati` : "Dati non disponibili")}
        {row("sites", "Polizia, caserme e carceri", watch ? siteCounts(watch.sites) : "Dati non disponibili")}
      </View>
      {failed ? <View className="px-4 pt-3"><Notice tone="danger" text="Scelta non salvata: vale solo fino alla chiusura dell’app." /></View> : null}
      <View className="gap-2 px-4 pt-5">
        <Text className="text-sm leading-5 text-secondary">
          Telecamere, controlli, zone e sedi sono dati OpenStreetMap raccolti da volontari{watch ? `, aggiornati al ${watch.dates.extract}` : ""}: sono incompleti. Dove non vedi simboli possono esserci telecamere, controlli o divieti non mappati. Per ZTL e limiti valgono sempre i cartelli.
        </Text>
        {watch ? <Text className="text-sm leading-5 text-secondary">Varchi ZTL. {watch.source}</Text> : null}
        <Text className="text-sm leading-5 text-secondary">
          {missing}l’app non può dire che un percorso sia libero da ZTL o telecamere.
        </Text>
        <Text className="text-sm leading-5 text-secondary">
          Il settore davanti a una telecamera indica solo la direzione mappata: portata e ampiezza non sono note. I livelli usano dati già sul dispositivo e non inviano nulla, tranne Parcheggi: finché è acceso chiede a 5T i posti liberi, con una richiesta uguale per tutti che non dice dove sei.
        </Text>
        <View className="items-start">
          <Button variant="quiet" role="link" icon="open-outline" onPress={() => openLink("https://www.openstreetmap.org/fixthemap")}>Correggi o aggiungi su OpenStreetMap</Button>
        </View>
      </View>
    </View>
  );
}
