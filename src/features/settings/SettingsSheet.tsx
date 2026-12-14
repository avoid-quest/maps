import { useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "../../ui/Text";
import { DATA_LICENSES, providerNotices } from "../../services";
import Constants from "expo-constants";
import { FONT_NOTICES, MAP_STYLE_NOTICES, ThemePreferenceControl, useThemeColors } from "../../theme";
import { Button, Disclosure, Icon, ListRow, useHairlines, Wordmark, type IconName } from "../../ui";
import { useFeedback } from "../app/feedback";
import { useMapContext } from "../map/useMapModel";
import { NavigationNotices } from "../navigation/NavigationNotices";
import { DiagnosticsPanel } from "./DiagnosticsPanel";
import { DiscoverySettings } from "./DiscoverySettings";
import { RecentPlacesSettings } from "./RecentPlacesSettings";

const PROVIDER_NOTICES = providerNotices(Constants.expoConfig?.extra?.diagnosticsRevision);
const PROVIDER_ICONS: IconName[] = ["map-outline", "location-outline", "search-outline", "navigate-outline", "bus-outline", "train-outline"];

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

/** Privacy e fonti: appearance, local data, discovery, diagnostics and attribution. */
export function SettingsSheet() {
  const { openLink } = useFeedback();
  const [expanded, setExpanded] = useState<string | null>(null);
  const toggle = (id: string) => setExpanded(current => current === id ? null : id);
  const { camera } = useMapContext();
  const [viewForgotten, setViewForgotten] = useState<boolean | null>(null);
  return (
    <View className="gap-4 px-4 py-2">
      <View className="gap-1">
        <Wordmark version={Constants.expoConfig?.version} />
        <Text className="text-sm leading-5 text-secondary">Mappe e trasporti di Torino, senza account. Parte di avoid.quest.</Text>
      </View>
      <ThemePreferenceControl />
      <Text className="text-sm text-secondary">Salvataggi sul dispositivo. Nessun account o telemetria.</Text>
      <Disclosure title="Posizione e privacy">
        <Text className="text-sm leading-5 text-secondary">La mappa usa la posizione con il tuo permesso. La guida su strada richiede la posizione precisa e può usare il GPS anche a schermo spento fino all’arrivo o all’interruzione. Per seguire un viaggio sui mezzi puoi confermare le tappe senza GPS.</Text>
        <Text className="text-sm leading-5 text-secondary">L’app salva sul dispositivo l’ultima zona della mappa, arrotondata a circa 100 m. I servizi di mappe e ricerca online possono ricevere la zona visualizzata.</Text>
        <Text className="text-sm leading-5 text-secondary">Se Android sospende l’app, può conservare la ricerca, la scheda e il percorso manuale per riaprirli dalla stessa attività per un massimo di 4 ore. Chiudi la scheda o rimuovi l’app dai recenti per ripartire dalla mappa.</Text>
        <Button variant="secondary" icon="trash-outline" onPress={() => { void camera.forgetLastView().then(setViewForgotten); }}>Dimentica l’ultima vista</Button>
        {viewForgotten !== null ? <Text accessibilityLiveRegion="polite" className={`text-sm ${viewForgotten ? "text-success" : "text-danger"}`}>{viewForgotten ? "Vista dimenticata. Senza posizione l’app si aprirà su Torino." : "Cancellazione non riuscita. Riprova."}</Text> : null}
        <Text className="text-sm leading-5 text-secondary">I servizi online ricevono il tuo indirizzo IP. Per calcolare o aggiornare un percorso, il servizio riceve le coordinate di partenza e arrivo. La guida può usare una voce italiana offline se installata.</Text>
      </Disclosure>
      <DiscoverySettings />
      <RecentPlacesSettings />
      <Disclosure title="Diagnostica locale"><DiagnosticsPanel /></Disclosure>
      <Disclosure title="Fonti e licenze">
        <View className="-mx-4">
          {PROVIDER_NOTICES.map((notice, index) => (
            <View key={notice.name}>
              <ListRow kind="external" divider={false} icon={PROVIDER_ICONS[index] ?? "information-circle-outline"} title={notice.name} accessibilityLabel={notice.name} onPress={() => openLink(notice.url)} accessibilityHint="Apre la pagina della fonte" />
              <Text className="px-4 pb-3 text-sm leading-5 text-secondary">{notice.text}</Text>
            </View>
          ))}
        </View>
        <NavigationNotices onLink={openLink} />
        <Text accessibilityRole="header" className="mt-2 text-lg font-semibold text-primary">Stili della mappa</Text>
        <Text className="text-sm leading-5 text-secondary">Stili OpenFreeMap inclusi nell’app; il tema scuro ne modifica i colori. Testi completi leggibili senza connessione.</Text>
        {MAP_STYLE_NOTICES.map(notice => <LicenceText key={notice.id} id={`map:${notice.id}`} title={notice.title} text={notice.text} expanded={expanded === `map:${notice.id}`} onToggle={toggle} />)}
        <Text accessibilityRole="header" className="mt-2 text-lg font-semibold text-primary">Caratteri</Text>
        <Text className="text-sm leading-5 text-secondary">Geist Sans, Geist Mono e Mona Sans sono inclusi nell’app con la SIL Open Font License 1.1.</Text>
        {FONT_NOTICES.map(notice => <LicenceText key={notice.id} id={`font:${notice.id}`} title={notice.title} text={notice.text} expanded={expanded === `font:${notice.id}`} onToggle={toggle} />)}
        <Text accessibilityRole="header" className="mt-2 text-lg font-semibold text-primary">Licenze dei dati</Text>
        {DATA_LICENSES.map(license => <LicenceText key={license.id} id={license.id} title={license.id} text={license.text} expanded={expanded === license.id} onToggle={toggle} />)}
      </Disclosure>
    </View>
  );
}
