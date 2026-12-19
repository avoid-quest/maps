import { useMemo, useState, useSyncExternalStore } from "react";
import { useWindowDimensions, View } from "react-native";
import type { Place } from "../../domain/types";
import { copyText } from "../../platform/clipboard";
import { dataUpdates } from "../../services/data-updates";
import { cameraFacts, compassPoint, GATE_SOURCE_URL, gateFreshness, osmObjectUrl, SITE_KINDS, watchFeature, watchFreshness, watchPlace, zoneGates, type EnforcementDevice, type TrafficZone, type WatchCamera, type WatchSite, type ZoneGate } from "../../services/surveillance";
import { zoneSchedule, zoneState, zoneStatusLine } from "../../services/traffic-zones";
import { Display, ListRow } from "../../ui";
import { Text } from "../../ui/Text";
import { useFeedback } from "../app/feedback";
import { coordinateText } from "./place-sharing";

const EXEMPT: Record<string, string> = { motorcycle: "moto", bicycle: "biciclette", psv: "mezzi pubblici", disabled: "veicoli per persone con disabilità", emergency: "mezzi di emergenza" };
const Line = ({ children, strong }: { children: string; strong?: boolean }) =>
  <Text selectable className={`text-base leading-6 ${strong ? "font-semibold text-primary" : "text-primary"}`}>{children}</Text>;
const Note = ({ children }: { children: string }) => <Text className="text-sm leading-5 text-secondary">{children}</Text>;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function CameraBody({ camera }: { camera: WatchCamera }) {
  return <>
    {cameraFacts(camera).map(fact => <Line key={fact}>{fact}</Line>)}
    <Note>Segnalata da volontari su OpenStreetMap. Può essere stata spostata o rimossa, e altre telecamere vicine possono non essere mappate.</Note>
    {watchFreshness(camera).map(line => <Note key={line}>{line}</Note>)}
  </>;
}

function EnforcementBody({ device }: { device: EnforcementDevice }) {
  return <>
    {device.kind === "speed"
      ? <Line strong>{device.maxspeed ? `Limite indicato: ${device.maxspeed} km/h` : "Limite non indicato su OpenStreetMap"}</Line>
      : <Line strong>Rileva il passaggio con il rosso</Line>}
    {device.directions ? <Line>{`Rivolto verso ${device.directions.map(compassPoint).join(" e ")}`}</Line> : null}
    {device.positionUnverified ? <Text className="text-sm font-semibold leading-5 text-caution">Posizione da verificare: indicata da una notizia, non rilevata sul posto.</Text> : null}
    <Note>Segnalato da volontari su OpenStreetMap. Limiti e controlli cambiano: vale sempre la segnaletica.</Note>
    {watchFreshness(device).map(line => <Note key={line}>{line}</Note>)}
  </>;
}

function ZoneBody({ zone, now }: { zone: TrafficZone; now: number }) {
  const at = useMemo(() => new Date(now), [now]);
  const schedule = zoneSchedule(zone);
  const restricted = zoneState(zone, at) === "restricted";
  const exempt = zone.exempt.map(item => EXEMPT[item]).filter(Boolean);
  const gates = useMemo(() => { try { return zoneGates(zone); } catch { return []; } }, [zone]);
  return <>
    <Text accessibilityLiveRegion="polite" className={`text-base font-semibold leading-6 ${restricted ? "text-caution" : "text-primary"}`}>{zoneStatusLine(zone, at)}</Text>
    {schedule.kind === "hours" ? <>
      <Line strong>Permesso richiesto</Line>
      {schedule.lines.map(line => <Line key={line}>{capital(line)}</Line>)}
    </> : <Line>{schedule.kind === "always" ? "Permesso richiesto a ogni ora" : schedule.kind === "none" ? "Nessuna limitazione ordinaria indicata" : "Orari non leggibili su OpenStreetMap"}</Line>}
    {exempt.length ? <Note>{`Indicati come ammessi: ${exempt.join(", ")}.`}</Note> : null}
    {zone.note ? <Note>{`Nota su OpenStreetMap: ${zone.note}`}</Note> : null}
    {gates.length ? <Note>{`Varchi con telecamera pubblicati dal Comune: ${gates.length}. ${gateFreshness()}`}</Note> : null}
    <Note>{`Regola e confine come indicati su OpenStreetMap${zone.checked ? `, verificati il ${zone.checked.split("-").reverse().join("/")}` : ""}. Sospensioni, varchi e permessi cambiano: valgono i cartelli e gli avvisi del Comune.`}</Note>
    {watchFreshness({ surveyed: zone.checked, edited: zone.edited }).slice(1).map(line => <Note key={line}>{line}</Note>)}
  </>;
}

function GateBody({ gate }: { gate: ZoneGate }) {
  return <>
    <Line strong>Telecamera che legge le targhe a un ingresso della ZTL</Line>
    {gate.heading !== null ? <Line>{`Orientamento indicato: ${compassPoint(gate.heading)}`}</Line> : null}
    {gate.zone.weekday ? <Line>{`Controllo indicato dalla fonte: giorni feriali ${gate.zone.weekday[0]}–${gate.zone.weekday[1]}`}</Line> : null}
    <Note>{gateFreshness()}</Note>
    <Note>L’elenco riguarda i varchi pubblicati: altri ingressi controllati possono mancare.</Note>
  </>;
}

function SiteBody({ site }: { site: WatchSite }) {
  return <>
    {site.name ? <Line strong>{SITE_KINDS[site.kind]}</Line> : null}
    {site.operator ? <Line>{`Indicata come: ${site.operator}`}</Line> : null}
    <Note>Sede indicata da volontari su OpenStreetMap, al centro dell’area quando è un’area. Può essere cambiata, e altre sedi possono non essere mappate. Una sede sulla mappa non dice nulla su pattuglie o controlli in corso.</Note>
    {watchFreshness({ surveyed: null, edited: site.edited }).slice(1).map(line => <Note key={line}>{line}</Note>)}
  </>;
}

/** A camera, an enforcement device, a limited-traffic zone, one of its gates or a police, military or prison site opened from its map layer. */
export function WatchDetail({ place, fullName, now }: { place: Place; fullName: boolean; now: number }) {
  const { openLink, report } = useFeedback();
  const { fontScale } = useWindowDimensions();
  // A refreshed copy can change or drop the object under an open sheet.
  const revision = useSyncExternalStore(dataUpdates.subscribe, () => dataUpdates.getSnapshot().revision, () => dataUpdates.getSnapshot().revision);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` stands for the copy read inside.
  const feature = useMemo(() => { try { return watchFeature(place.id); } catch { return null; } }, [place.id, revision]);
  // After a refresh the object can have moved or changed its limit: name and position follow the copy in use.
  const current = feature && feature.kind !== "zone" ? watchPlace(feature) : place;
  const [copied, setCopied] = useState(false);
  async function copyCoordinates() {
    try {
      if (await copyText(coordinateText(current))) { setCopied(true); return; }
    } catch { /* An unsupported clipboard can reject the operation. */ }
    report("Copia non disponibile.");
  }
  const zone = feature?.kind === "zone" ? feature.zone : null;
  const gate = feature?.kind === "gate" ? feature.gate : null;
  const [type, id] = zone ? zone.id.split("/") as ["way" | "relation", string]
    : feature?.kind === "site" ? feature.site.id.split("/") as ["node" | "way" | "relation", string]
      : ["node" as const, feature?.kind === "camera" ? feature.camera.id : feature?.kind === "enforcement" ? feature.device.id : 0];
  return (
    <View className="gap-2 pb-4">
      <View className="gap-1 px-4 pt-2">
        {fullName || current.name !== place.name ? <Display accessibilityRole="header" size={fontScale >= 1.5 ? 18 : 20} className="text-primary">{current.name}</Display> : null}
        {!feature ? <Note>Questo elemento non è più nei dati dell’app.</Note>
          : feature.kind === "camera" ? <CameraBody camera={feature.camera} />
            : feature.kind === "enforcement" ? <EnforcementBody device={feature.device} />
              : feature.kind === "gate" ? <GateBody gate={feature.gate} />
                : feature.kind === "site" ? <SiteBody site={feature.site} />
                  : <ZoneBody zone={feature.zone} now={now} />}
      </View>
      {zone?.website ? <ListRow kind="external" icon="globe-outline" title="Pagina del Comune" subtitle={zone.website.replace(/^https:\/\//, "")} subtitleLines={1} onPress={() => openLink(zone.website!)} /> : null}
      {gate ? <ListRow kind="external" icon="document-text-outline" title="Open data della mobilità" subtitle="Città di Torino / 5T · IODL 2.0"
        onPress={() => openLink(GATE_SOURCE_URL)} />
        : feature ? <ListRow kind="external" icon="map-outline" title="Vedi o correggi su OpenStreetMap" subtitle="Dati © OpenStreetMap contributors · ODbL"
          onPress={() => openLink(osmObjectUrl(type, id))} /> : null}
      {zone ? null : <ListRow icon={copied ? "checkmark-outline" : "copy-outline"} title={copied ? "Coordinate copiate" : "Copia coordinate"}
        subtitle={coordinateText(current)} kind="none" onPress={() => { void copyCoordinates(); }} />}
    </View>
  );
}
