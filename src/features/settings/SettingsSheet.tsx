import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, View } from "react-native";
import Constants from "expo-constants";
import { DATA_LICENSES, providerNotices } from "../../services";
import { diagnostics } from "../../services/diagnostics";
import { HISTORY_LIMIT } from "../../services/search-history";
import { FONT_NOTICES, MAP_STYLE_NOTICES, ThemePreferenceControl, useThemeColors } from "../../theme";
import { Icon, ListRow, useHairlines, Wordmark } from "../../ui";
import { Text } from "../../ui/Text";
import { useFeedback } from "../app/feedback";
import type { SettingsPage } from "../app/task-model";
import { useShellActions } from "../app/useShellActions";
import { LayersSheet } from "../map/LayersSheet";
import { NavigationNotices } from "../navigation/NavigationNotices";
import { BackupSettings } from "./BackupSettings";
import { DataUpdateSettings } from "./DataUpdateSettings";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { LocationSettings } from "./LocationSettings";
import { HistorySettings } from "./HistorySettings";
import { SearchSettings } from "./SearchSettings";
import { TransitSettings } from "./TransitSettings";

const PROVIDER_NOTICES = providerNotices(Constants.expoConfig?.extra?.diagnosticsRevision);
const SOURCE_CODE = "https://github.com/avoid-quest/maps";

export const SETTINGS_TITLES: Record<SettingsPage, string> = { privacy: "Privacy", sources: "Fonti e licenze", diagnostics: "Diagnostica locale", layers: "Livelli" };

/** A licence or notice whose full text expands in place and stays readable offline. */
function LicenceText({ id, title, text, expanded, onToggle }: { id: string; title: string; text: string; expanded: boolean; onToggle: (id: string) => void }) {
  const colors = useThemeColors();
  const hairlines = useHairlines();
  return (
    <View style={hairlines.bottom} className="pb-2">
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => onToggle(id)} className="min-h-12 flex-row items-center justify-between gap-2">
        <Text className="flex-1 text-base font-medium text-primary">{title}</Text>
        <Icon name={expanded ? "chevron-up" : "chevron-down"} size={18} color={colors.textSecondary} />
      </Pressable>
      {expanded ? <Text selectable className="text-sm leading-5 text-secondary">{text}</Text> : null}
    </View>
  );
}

const Paragraph = ({ children }: { children: ReactNode }) => <Text className="px-4 pb-3 text-sm leading-5 text-secondary">{children}</Text>;
/** A small group title, distinct from the labels of the rows beneath it. */
const Group = ({ title }: { title: string }) => <Text accessibilityRole="header" className="px-4 pb-1 pt-5 text-sm font-semibold text-secondary">{title}</Text>;

/** Everything the app keeps and sends, in one readable place. */
function PrivacyPage() {
  return (
    <View className="pb-4">
      <View className="h-2" />
      <Paragraph>Nessun account, nessuna telemetria. Preferenze, salvati e cronologia restano su questo dispositivo e non entrano nei backup di Android.</Paragraph>
      <Group title="Ricerca" />
      <Paragraph>Con la ricerca online attiva, Photon riceve i nomi e gli indirizzi digitati e la zona approssimativa della mappa. Le categorie restano sul dispositivo. Senza ricerca online la copertura è parziale.</Paragraph>
      <Paragraph>Codici e nomi delle fermate sono cercati nell’elenco delle fermate sul dispositivo, senza alcuna richiesta. Solo una linea è cercata su MATO (5T), che riceve il nome della linea e mai il testo digitato.</Paragraph>
      <Paragraph>I nomi che dai ai segnaposto restano sul dispositivo. Se la ricerca corrisponde a un nome privato, l’app cerca solo in locale.</Paragraph>
      <Group title="Cronologia" />
      <Paragraph>Conserva con l’ora le ultime {HISTORY_LIMIT} ricerche inviate, i luoghi e le fermate aperti e le destinazioni dei percorsi. Non registra la tua posizione né i punti scelti sulla mappa e non compare nella diagnostica.</Paragraph>
      <Paragraph>Puoi togliere una voce con la X, cancellare tutto o disattivarla: disattivarla cancella anche le voci salvate.</Paragraph>
      <Group title="Posizione" />
      <Paragraph>La mappa usa la posizione con il tuo permesso. La guida su strada richiede la posizione precisa e può usare il GPS anche a schermo spento fino all’arrivo o all’interruzione. Per seguire un viaggio sui mezzi puoi confermare le tappe senza GPS.</Paragraph>
      <Paragraph>L’app salva l’ultima zona della mappa, arrotondata a circa 100 m. Se Android sospende l’app, può conservare la ricerca, la scheda e il percorso manuale per riaprirli dalla stessa attività per un massimo di 4 ore.</Paragraph>
      <Group title="Trasporti" />
      <Paragraph>Le fermate vicine vengono dall’elenco sul dispositivo: Trasporti non chiede a nessuno dove sei né che cosa guardi. Una fermata aperta chiede le partenze a MATO (5T) ogni 30 secondi solo mentre la vedi. Le ultime partenze restano sul dispositivo per al massimo 6 ore per l’uso offline: non contengono la tua posizione, ma rivelano le fermate aperte di recente.</Paragraph>
      <Group title="Dati della mappa" />
      <Paragraph>Telecamere, controlli, varchi ZTL ed elenco delle fermate sono file uguali per tutti: l’app ne include una copia e, con gli aggiornamenti automatici attivi, la rinnova circa ogni settimana mentre è aperta. La richiesta è sempre la stessa e non contiene la tua posizione né ciò che guardi; un server pubblico di dati OpenStreetMap (Overpass, dresel.systems), gli open data di 5T e MATO vedono il tuo indirizzo IP e l’ora. L’elenco incluso ha le fermate GTT; quello che il telefono scarica ha anche gli altri operatori. Un tabellone dei treni aperto si aggiorna circa ogni minuto.</Paragraph>
      <Paragraph>Il livello Parcheggi, finché è acceso e l’app è aperta, chiede a 5T i posti liberi ogni 5 minuti: la richiesta è uguale per tutti e non contiene la tua posizione. Con gli aggiornamenti automatici spenti li chiede solo quando accendi il livello o tocchi Aggiorna.</Paragraph>
      <Paragraph>Puoi spegnere gli aggiornamenti automatici in Impostazioni: restano i dati già sul dispositivo, con la loro data, e Aggiorna ora quando lo scegli tu. Mappe, ricerca, percorsi e partenze continuano a usare i loro servizi quando li usi.</Paragraph>
      <Group title="Servizi online" />
      <Paragraph>I servizi online ricevono il tuo indirizzo IP e i servizi di mappe la zona visualizzata. Per calcolare o aggiornare un percorso, il servizio riceve le coordinate di partenza e arrivo. Mappe, percorsi e aggiornamenti in tempo reale usano la rete anche senza ricerca online. La guida può usare una voce italiana offline se installata.</Paragraph>
    </View>
  );
}

function SourcesPage() {
  const { openLink } = useFeedback();
  const [expanded, setExpanded] = useState<string | null>(null);
  const toggle = (id: string) => setExpanded(current => current === id ? null : id);
  return (
    <View className="gap-1 pb-4">
      {PROVIDER_NOTICES.map(notice => (
        <View key={notice.name}>
          <ListRow kind="external" divider={false} title={notice.name} accessibilityLabel={notice.name} onPress={() => openLink(notice.url)} accessibilityHint="Apre la pagina della fonte" />
          <Text className="px-4 pb-3 text-sm leading-5 text-secondary">{notice.text}</Text>
        </View>
      ))}
      <View className="gap-1 px-4">
        <NavigationNotices onLink={openLink} />
        <Text accessibilityRole="header" className="mt-2 text-lg font-semibold text-primary">Stili della mappa</Text>
        <Text className="text-sm leading-5 text-secondary">Stili OpenFreeMap inclusi nell’app; il tema scuro ne modifica i colori. Testi completi leggibili senza connessione.</Text>
        {MAP_STYLE_NOTICES.map(notice => <LicenceText key={notice.id} id={`map:${notice.id}`} title={notice.title} text={notice.text} expanded={expanded === `map:${notice.id}`} onToggle={toggle} />)}
        <Text accessibilityRole="header" className="mt-2 text-lg font-semibold text-primary">Caratteri</Text>
        <Text className="text-sm leading-5 text-secondary">Geist Sans, Geist Mono e Mona Sans sono inclusi nell’app con la SIL Open Font License 1.1.</Text>
        {FONT_NOTICES.map(notice => <LicenceText key={notice.id} id={`font:${notice.id}`} title={notice.title} text={notice.text} expanded={expanded === `font:${notice.id}`} onToggle={toggle} />)}
        <Text accessibilityRole="header" className="mt-2 text-lg font-semibold text-primary">Licenze dei dati</Text>
        {DATA_LICENSES.map(license => <LicenceText key={license.id} id={license.id} title={license.id} text={license.text} expanded={expanded === license.id} onToggle={toggle} />)}
      </View>
    </View>
  );
}

/** Short groups of switches and rows; longer text lives in the pages they open. */
function SettingsList() {
  const { openLink } = useFeedback();
  const { openSettingsPage } = useShellActions();
  const log = useSyncExternalStore(diagnostics.subscribe, diagnostics.getSnapshot, diagnostics.getSnapshot);
  return (
    <View className="pb-4">
      <Group title="Aspetto" />
      <View className="px-4 pb-2"><ThemePreferenceControl /></View>
      <ListRow title="Livelli della mappa" subtitle="Luoghi salvati, fontanelle, piste ciclabili, ZTL, telecamere" icon="layers-outline" onPress={() => openSettingsPage("layers")} />
      <Group title="Ricerca" />
      <SearchSettings />
      <Group title="Cronologia" />
      <HistorySettings />
      <Group title="Posizione" />
      <LocationSettings />
      <Group title="Trasporti" />
      <TransitSettings />
      <Group title="Dati della mappa" />
      <DataUpdateSettings />
      <Group title="I tuoi dati" />
      <BackupSettings />
      <Group title="Dati e fonti" />
      <ListRow title="Privacy" subtitle="Cosa resta sul dispositivo e cosa ricevono i servizi" icon="shield-checkmark-outline" onPress={() => openSettingsPage("privacy")} />
      <ListRow title="Fonti e licenze" subtitle="Mappe, luoghi, trasporti, caratteri" icon="document-text-outline" onPress={() => openSettingsPage("sources")} />
      <Group title="Informazioni" />
      <View className="gap-1 px-4 py-2">
        <Wordmark version={Constants.expoConfig?.version} />
        <Text className="text-sm leading-5 text-secondary">Mappe e trasporti di Torino, senza account. Parte di avoid.quest.</Text>
      </View>
      <ListRow title="Codice sorgente" subtitle="GPL-3.0 o successiva" icon="code-slash-outline" kind="external" accessibilityHint="Apre la pagina del codice" onPress={() => openLink(SOURCE_CODE)} />
      <ListRow title="Diagnostica locale" subtitle={log.enabled ? `Attiva · ${log.events.length} eventi` : "Disattivata"} icon="pulse-outline" onPress={() => openSettingsPage("diagnostics")} />
    </View>
  );
}

export function SettingsSheet({ page }: { page?: SettingsPage }) {
  if (page === "privacy") return <PrivacyPage />;
  if (page === "sources") return <SourcesPage />;
  if (page === "diagnostics") return <DiagnosticsPanel />;
  if (page === "layers") return <LayersSheet />;
  return <SettingsList />;
}
