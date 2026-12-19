import { useMemo, useState } from "react";
import { copyText } from "../../platform/clipboard";
import { meta as osm } from "../../data/osm-manifest.json";
import { Alert, Platform, Share, useWindowDimensions, View } from "react-native";
import { canonicalPin, ROLE_LABELS } from "../../services/pin-names";
import { Text } from "../../ui/Text";
import type { Place } from "../../domain/types";
import { disputedPin } from "../../services/branch-review";
import { townConflict } from "../../services/town-conflict";
import { Button, Disclosure, Display, IconButton, ListRow, Num } from "../../ui";
import { SheetDetails } from "../../ui/Sheet";
import { formatDistance } from "../../ui/format";
import { settleSection } from "../../ui/sheet-position";
import { detailDistance } from "../map/distance-reference";
import { boardingLabel } from "../map/map-selection";
import { useDistanceReference } from "../map/useDistanceReference";
import { useFeedback } from "../app/feedback";
import { useSheet } from "../app/sheet";
import { usePlannerContext } from "../planner/usePlanner";
import { useSearchContext } from "../search/useSearch";
import { placeCategoryLabel } from "./category-label";
import { confidenceLabel, freshnessLabel, needsFullWidthName, placeActionLayout, placeHours, positionNote, sourceLines, websiteLabel } from "./place-detail-model";
import { getRailPilotStation } from "../../services/transitous-stations";
import { dialNote, dialNumber, placePhone, placeWebsite, websiteAction } from "../../services/place-contacts";
import { useTransitContext } from "../transit/useTransit";
import { coordinateText, openStreetMapUrl, placeShareText } from "./place-sharing";
import { nearbyBoards, wantsNearbyBoards } from "./nearby-boards";
import { useAreaStops } from "../transit/useAreaStops";
import { facilityAccess, facilityFee, facilityNote } from "./amenities";
import { isParkingPlace } from "../../services/parking";
import { ParkingStatus } from "./ParkingStatus";
import { usePlacesContext } from "./usePlaces";
import { useReviewedPlace } from "./useReviewedPlace";
import { PinNameButton } from "./PinNameButton";
import { SavedNotes } from "./SavedNotes";

/** Selecting a transport label can leave several plausible platforms or a station entrance. */
function NearbyDepartures({ place }: { place: Place }) {
  const { openStop, openStation } = useTransitContext();
  // The platforms beside a transport label come from the stop list on the device.
  const area = useAreaStops(wantsNearbyBoards(place) ? place.coordinate : null, 300);
  const boards = useMemo(() => nearbyBoards(place, area), [place, area]);
  if (!boards) return null;
  const { station, stops } = boards;
  return <>
    <Text accessibilityRole="header" className="px-4 pt-1 text-base font-semibold text-primary">Partenze vicine</Text>
    {station ? <ListRow title={station.name} subtitle="Treni · orari da Transitous"
      meta={formatDistance(station.distanceMeters)} metaNote="dal punto"
      onPress={() => openStation(station, { fromPlace: true })} /> : null}
    {stops.map(({ stop, title, subtitle, distanceMeters }) => (
      <ListRow key={stop.id} title={title} subtitle={subtitle} subtitleLines={0}
        meta={formatDistance(distanceMeters)} metaNote="dal punto"
        accessibilityLabel={`Fermata ${title}, ${subtitle.replace("→", "verso")}, ${formatDistance(distanceMeters)} dal punto selezionato`}
        accessibilityHint="Mostra le partenze di questa fermata"
        onPress={() => openStop(stop, undefined, { fromPlace: true })} />
    ))}
  </>;
}

export function PlaceDetail({ place, fullName, now }: { place: Place; fullName: boolean; now: number }) {
  const { isSaved, toggleSaved, pinNames, notes } = usePlacesContext();
  const { beginRoute } = usePlannerContext();
  const { findHouseNumber, openLocalQuery } = useSearchContext();
  const { openLink, openInOtherApp, report } = useFeedback();
  const { openStation } = useTransitContext();
  const sheet = useSheet();
  const { width, fontScale } = useWindowDimensions();
  const station = place.id.startsWith("rail:") ? getRailPilotStation(place.id.slice(5)) : undefined;
  const pin = place.id.startsWith("point:");
  const share = async () => {
    try {
      await Share.share({ message: placeShareText(place) });
    } catch {
      report("Condivisione non disponibile. Puoi copiare le coordinate dai dettagli.");
    }
  };
  const [copied, setCopied] = useState(false);
  async function copyCoordinates() {
    try {
      if (await copyText(coordinateText(place))) { setCopied(true); return; }
    } catch { /* An unsupported clipboard can reject the operation. */ }
    report("Copia non disponibile. Puoi usare Condividi luogo.");
  }
  const saved = isSaved(place.id);
  const localName = pinNames?.get(place.id);
  const written = notes?.get(place.id);
  const bookmark = () => {
    const change = () => { void toggleSaved(place); };
    // Removing a save also discards what the user wrote about it: ask first.
    const annotated = [written?.role ? ROLE_LABELS[written.role] : "", written?.list ? `Lista ${written.list}` : "", written?.note ? "Nota privata" : ""].filter(Boolean);
    const kept = [localName, ...annotated].filter(Boolean).join(" · ");
    if (!kept) { change(); return; }
    const question = localName && !annotated.length ? 'Rimuovere il segnaposto e il suo nome?' : 'Rimuovere il luogo e ciò che hai annotato?';
    if (Platform.OS === "web") {
      if (window.confirm(question + "\n" + kept)) change();
    } else Alert.alert(question, kept, [
      { text: "Annulla", style: "cancel" },
      { text: "Rimuovi", style: "destructive", onPress: change },
    ], { cancelable: true });
  };
  // A selected place shows a distance only from a fresh device fix (see distance-reference.ts).
  const distance = detailDistance(useDistanceReference(), place.coordinate);
  const category = pin ? "Segnaposto" : placeCategoryLabel(place.category);
  const confidence = confidenceLabel(place);
  const { details, message } = useReviewedPlace(place);
  const hours = pin || station ? null : placeHours(details);
  const note = positionNote(place) ?? facilityNote(place);
  // Keep the original save available for inspection and removal. Never
  // route to it, share it or silently substitute another branch.
  const addressToCheck = disputedPin(place) ? place.address : null;
  const uncertainTown = !!addressToCheck && townConflict(place);
  const fee = facilityFee(place);
  const access = facilityAccess(place);
  const website = placeWebsite(details.website);
  const phone = placePhone(details.phone);
  const number = dialNumber(phone);
  const subtitle = place.amenity?.unnamed ? fee || place.address || category : [category, fee].filter(Boolean).join(" · ");
  // Keep the action row visible even with a two-line heading on a compact phone.
  // Expansion restores the full selectable address and category.
  const peek = sheet.requested ? sheet.requested === "peek" : !boardingLabel(place);
  const lines = peek ? 1 : undefined;
  const actions = placeActionLayout(Math.min(width, 434), fontScale);
  return (
    <View className="gap-2 pb-2">
      <View className={hours || place.kind === "street" || (pin && saved) ? "px-4" : "gap-1 px-4 pt-2"}>
        {localName && !peek && needsFullWidthName(localName, Math.min(434, width), fontScale, true)
          ? <Text selectable className="text-base font-semibold leading-6 text-primary">{localName}</Text> : null}
        {fullName ? <Display accessibilityRole="header" size={fontScale >= 1.5 ? 18 : 20} numberOfLines={peek ? 3 : undefined}
          className="text-primary">{place.name}</Display> : null}
        <View className="flex-row items-center gap-2">
          {addressToCheck ? (
            <Text className="min-w-0 flex-1 text-sm font-bold text-caution" accessibilityLabel={note ?? undefined}>
              {uncertainTown ? "Località e posizione non coincidono" : "Posizione incerta"}
            </Text>
          ) : fullName ? (
            <Text selectable={!peek} numberOfLines={lines} className="min-w-0 flex-1 text-base leading-6 text-secondary">
              {[fee, distance?.value, place.address].filter(Boolean).join(" · ")}
            </Text>
          ) : <Text numberOfLines={lines} accessibilityLabel={`${subtitle}${distance ? `, ${distance.spoken}` : ""}`} className="min-w-0 flex-1 text-base text-secondary">
            {subtitle}{distance ? <> · <Num className="text-base text-secondary">{distance.value}</Num></> : null}
          </Text>}
          {hours ? <Button variant="quiet" icon="time-outline" accessibilityLabel="Mostra gli orari di apertura" onPress={sheet.revealSection}>Orari</Button> : null}
          {saved && canonicalPin(place) ? <PinNameButton id={place.id} /> : null}
          {place.kind === "street" ? <Button variant="quiet" icon="search-outline" accessibilityLabel="Cerca numero civico"
            onPress={() => findHouseNumber(place)}>{width < 240 * fontScale ? "Civico" : "Cerca civico"}</Button> : null}
        </View>
        {pin ? <Text selectable className="font-mono text-base text-primary">{coordinateText(place)}</Text> : null}
        {(!fullName || addressToCheck) && place.address && (!place.amenity?.unnamed || fee) ? <Text selectable={!peek} accessibilityLabel={place.address} numberOfLines={lines} className="text-base leading-6 text-primary">{place.address}</Text> : null}
      </View>
      <View className={`flex-row items-center gap-2 ${actions.narrowPadding ? "px-2" : "px-4"}`}>
        <View className="flex-1">{addressToCheck ? (
          <Button compact={actions.compactDirections} icon={actions.showDirectionsIcon ? "search-outline" : undefined}
            accessibilityHint="Cerca l’indirizzo sul dispositivo senza usare il segnaposto salvato"
            onPress={() => openLocalQuery(addressToCheck)}>{uncertainTown ? "Cerca indirizzo" : "Cerca civico"}</Button>
        ) : <Button compact={actions.compactDirections} icon={actions.showDirectionsIcon ? "navigate-outline" : undefined} onPress={() => beginRoute()}>Indicazioni</Button>}</View>
        {addressToCheck && !saved ? null : !actions.showSaveLabel ? (
          <IconButton floating active={saved} icon={saved ? "bookmark" : "bookmark-outline"} label={saved ? "Salvato, rimuovi dai salvati" : "Salva luogo"} onPress={bookmark} />
        ) : <Button variant="secondary" icon={saved ? "bookmark" : "bookmark-outline"} accessibilityLabel={saved ? "Salvato, rimuovi dai salvati" : "Salva luogo"} onPress={bookmark}>
          {saved ? "Salvato" : "Salva"}
        </Button>}
        {!addressToCheck ? <IconButton floating icon="share-social-outline" label="Condividi luogo" onPress={() => { void share(); }} /> : null}
      </View>
      {note ? <Text className="px-4 text-sm leading-5 text-secondary">{note}</Text> : null}
      {hours ? (
        <View className="gap-1 px-4 pt-2" onLayout={event => {
          sheet.scroll.section = event.nativeEvent.layout.y;
          settleSection(sheet.scroll);
        }}>
          <Text accessibilityRole="header" className="text-base font-semibold leading-6 text-primary">{hours.title}</Text>
          {hours.lines.map((line, index) => <Num key={index} selectable className="text-base leading-6 text-primary">{line}</Num>)}
          <Text className="text-sm leading-5 text-secondary">{hours.note}</Text>
        </View>
      ) : null}
      <SheetDetails collapsed={peek}>
        {saved && !addressToCheck ? <SavedNotes id={place.id} /> : null}
        {isParkingPlace(place) ? <ParkingStatus place={place} now={now} /> : null}
        {station ? <ListRow icon="train-outline" title="Partenze e arrivi" subtitle={station.name} onPress={() => openStation(station)} /> : !addressToCheck ? <NearbyDepartures place={place} /> : null}
        {message ? <Text className="px-4 py-2 text-sm leading-5 text-secondary">{message}</Text> : null}
        {website ? <ListRow kind="external" icon="globe-outline" title={websiteAction(website)} subtitle={websiteLabel(website)} subtitleLines={1} onPress={() => openLink(website)} /> : null}
        {number ? <ListRow kind="external" icon="call-outline" title="Chiama" subtitle={[phone, dialNote(number)].filter(Boolean).join(" · ")}
          subtitleLines={0} onPress={() => openLink(`tel:${number}`)} />
          : phone ? <Text className="px-4 py-2 text-sm leading-5 text-secondary">Chiamata non disponibile. Il numero indicato dalla fonte potrebbe essere errato.</Text> : null}
        {!addressToCheck ? <>
          <ListRow icon={copied ? "checkmark-outline" : "copy-outline"} title={copied ? "Coordinate copiate" : "Copia coordinate"}
            subtitle={pin ? undefined : coordinateText(place)} kind="none" onPress={() => { void copyCoordinates(); }} />
          <ListRow kind="external" icon="map-outline" title="Apri in un’altra app" subtitle="Organic Maps o un’altra app di mappe sul dispositivo"
            accessibilityHint="Sceglie un’app sul dispositivo. Questa app non invia dati; l’app scelta riceve il luogo e applica la propria privacy" onPress={() => { void openInOtherApp(place); }} />
        </> : null}
      </SheetDetails>
      <View className="px-4">
        <Disclosure title="Fonti e dettagli">
          {access ? <Text className="text-sm leading-5 text-secondary">{access}</Text> : null}
          {!hours && !pin && (!place.kind || place.kind === "place") && !station ? <Text className="text-sm leading-5 text-secondary">Orari di apertura non indicati.</Text> : null}
          {confidence ? <Text className="text-sm leading-5 text-secondary">{confidence}</Text> : null}
          <Text className="text-sm leading-5 text-secondary">{freshnessLabel(details)}</Text>
          <View className="gap-1">
            <Text className="text-sm font-semibold text-primary">Fonte: {details.source}</Text>
            {sourceLines(details).map((line, index) => <Text key={index} className="text-sm leading-5 text-secondary">{line}</Text>)}
          </View>
          {!addressToCheck ? <Button variant="quiet" role="link" icon="open-outline" onPress={() => openLink(openStreetMapUrl(place))}>
            Visualizza su OpenStreetMap
          </Button> : null}
          {details.provenance?.some(source => source.dataset === "OpenStreetMap") ? (
            <Button variant="quiet" role="link" icon="open-outline" onPress={() => openLink(osm.licenceUrl)}>
              Licenza ODbL 1.0
            </Button>
          ) : null}
        </Disclosure>
      </View>
    </View>
  );
}
