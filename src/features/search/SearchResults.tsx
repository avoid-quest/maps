import { useMemo } from "react";
import { ActivityIndicator, View } from "react-native";
import { planQuery } from "../../services/search-language";
import { COORDINATE_SOURCE } from "../../services/coordinate-query";
import { italianTown, townPlace } from "../../services/italian-towns";
import { Text } from "../../ui/Text";
import { useThemeColors } from "../../theme";
import { Button, Disclosure, Icon, Loading, Num, SectionHeader, SheetFlatList } from "../../ui";
import { formatDistance } from "../../ui/format";
import { useShellActions } from "../app/useShellActions";
import { useDistanceReference } from "../map/useDistanceReference";
import { PlaceRow } from "../places/PlaceRow";
import { usePlacesContext } from "../places/usePlaces";
import { usePlannerContext } from "../planner/usePlanner";
import { StopRow } from "../transit/StopRow";
import { useTransitContext } from "../transit/useTransit";
import { useHeldRows } from "./held-rows";
import { historyMatches, HistoryRows, useHistory } from "./History";
import { useOpenHistory } from "./SearchHome";
import { railBoardShortcut, searchRowCount, searchRows } from "./search-rows";
import { SearchStatus } from "./SearchStatus";
import { useSearchContext } from "./useSearch";

function EmptySearch() {
  const { toggleSettings } = useShellActions();
  const colors = useThemeColors();
  const { policy, result, term, center } = useSearchContext();
  const { openPlace } = usePlacesContext();
  const outside = result.coverage.extent === "outside";
  const { onlyRail, onlyTransit, nearbyName, city } = planQuery(term);
  const town = outside && city?.id.startsWith("geonames:") ? italianTown(city.words.join(" ")) : undefined;
  const local = policy === "local-only" && !onlyTransit && !onlyRail && nearbyName === undefined && result.coverage.radiusMeters === null;
  const hint = nearbyName === "" ? "Aggiungi il nome di un luogo o una categoria."
    : town ? "La ricerca per categoria copre Torino e dintorni. Puoi cercare un luogo per nome o indirizzo."
    : outside ? "La ricerca in zona copre Torino e dintorni. Prova il nome di un luogo senza indicare la zona o sposta la mappa."
    : nearbyName ? "Nessuna corrispondenza in zona. Prova a spostare la mappa o cerca il nome senza indicare la zona."
    : onlyRail ? "Le stazioni ferroviarie incluse sono a Torino e dintorni. Prova il nome della stazione."
    : onlyTransit ? "Prova il numero della linea, il nome o il codice della fermata GTT."
      : local ? "Hai cercato solo nei dati del dispositivo. La ricerca online trova anche altri nomi e indirizzi."
        : "Controlla l’ortografia, prova un nome più breve o aggiungi la città all’indirizzo.";
  return (
    <View className="flex-row gap-3 px-4 py-4" accessibilityLiveRegion="polite">
      <Icon name={outside ? "map-outline" : "search-outline"} size={22} color={colors.textSecondary} />
      <View className="min-w-0 flex-1 items-start gap-1">
        <Text className="text-base font-semibold text-primary">{outside ? "Zona fuori copertura" : `Nessun risultato per «${term}»`}</Text>
        <Text className="text-sm leading-5 text-secondary">{hint}</Text>
        {town ? <Button variant="quiet" icon="map-outline" onPress={() => openPlace(townPlace(town, center))}>Mostra {town[0]} sulla mappa</Button> : null}
        {local ? <Button variant="quiet" icon="settings-outline" onPress={toggleSettings}>Attiva la ricerca online</Button> : null}
      </View>
    </View>
  );
}

/** One status line. Leave room for keyboard, results and a reachable retry. */
export function SearchResults() {
  const colors = useThemeColors();
  const { result, transit, searching, typing, onlinePaused, submit, error, policy, retry, query, center } = useSearchContext();
  const { isSaved, openPlace } = usePlacesContext();
  const { beginRoute } = usePlannerContext();
  const { openStop, openStation } = useTransitContext();
  const history = useHistory();
  const openHistory = useOpenHistory();
  const reference = useDistanceReference("search", center);
  const current = useMemo(() => {
    const all = searchRows(result.places, transit, query);
    // The following stop section already distinguishes groups. Don't push the first match down.
    return all[0]?.key === "section:places" ? all.slice(1) : all;
  }, [result.places, transit, query]);
  // Between keystrokes the previous rows stay visible, dimmed and inert.
  const { rows, stale } = useHeldRows(current, typing);
  const extraData = useMemo(() => ({ reference, stale }), [reference, stale]);
  const count = searchRowCount(rows);
  // Earlier searches and visits that continue the typed text, without repeating a listed result.
  const recent = useMemo(() => historyMatches(history.entries, query, new Set(current.flatMap(row =>
    row.kind === "place" ? [`place:${row.place.id}`] : row.kind === "stop" ? [`stop:${row.stop.id}`] : []))), [history.entries, query, current]);
  const { radiusMeters, extent } = result.coverage;
  const distant = !result.coverage.centerInside && !radiusMeters && result.places.every(place =>
    /^(?:overture|rail|locality):/.test(place.id) || place.source.startsWith('OpenStreetMap locale'));
  // Reserve the retry target while the provider is pending. A network failure
  // must not push the first local match out from under a finger.
  const status = onlinePaused || error ? (
    <SearchStatus count={count} paused={onlinePaused} error={error} submit={submit} retry={retry} />
  ) : result.warnings.length ? (
    <Text accessibilityLiveRegion="polite" className="px-4 py-2 text-sm leading-5 text-primary">{result.warnings.join(" ")}</Text>
  ) : count ? (
    <View className={query && policy === "local-and-online" ? "min-h-12 flex-row items-center gap-2 px-4" : "min-h-7 flex-row items-center gap-2 px-4"}>
      {searching ? <ActivityIndicator size="small" color={colors.textPrimary} /> : null}
      <Text accessibilityLiveRegion="polite" className="flex-1 text-sm text-secondary">
        {searching ? stale ? "Cerco…" : "Cerco altri risultati…" : <>
          {result.truncated ? "Primi " : ""}<Num className="text-sm text-primary">{count}</Num> {count === 1 ? "risultato" : "risultati"}
          {radiusMeters !== null ? <> · raggio <Num className="text-sm">{formatDistance(radiusMeters)}</Num></>
            : distant ? " · Torino e dintorni" : policy === "local-only" ? " · solo locali" : ""}
          {extent === "partial" ? " · copertura parziale" : ""}
        </>}
      </Text>
    </View>
  ) : null;
  const header = recent.length ? <>
    <SectionHeader title="Recenti" />
    <HistoryRows entries={recent} reference={reference} onChoose={openHistory} />
    {status ?? (count ? <SectionHeader title="Risultati" /> : null)}
  </> : status;
  const coordinates = result.source === COORDINATE_SOURCE;
  const empty = error || onlinePaused || coordinates ? null : searching ? <Loading label="Cerco…" /> : <EmptySearch />;
  const footer = coordinates || (searching && !rows.length) ? null : (
    <View className="px-4 pb-6">
      <Disclosure title="Copertura e fonti">
        <Text className="text-sm leading-5 text-secondary">{radiusMeters !== null
          ? `Entro ${formatDistance(radiusMeters)} dal centro della ricerca. Overture Places copre la zona tratteggiata, OpenStreetMap anche parte dei dintorni.`
          : "Indirizzi, luoghi e quartieri di Torino e dintorni da Overture Places e OpenStreetMap."}</Text>
        <Text className="text-sm leading-5 text-secondary">© OpenStreetMap contributors · ODbL. Licenze in Impostazioni › Fonti e licenze.</Text>
        {result.source.includes("GeoNames") ? <Text className="text-sm leading-5 text-secondary">Comuni italiani da GeoNames · CC BY 4.0. Posizioni indicative, copertura parziale.</Text> : null}
        {result.source.includes("Photon") ? <Text className="text-sm leading-5 text-secondary">Nomi e indirizzi online da Photon e OpenStreetMap.</Text> : null}
        <Text className="text-sm leading-5 text-secondary">Fermate e linee dagli orari GTT, stazioni ferroviarie da Transitous. I dati possono essere incompleti.</Text>
      </Disclosure>
    </View>
  );
  const renderRow = (item: typeof rows[number]) => {
    if (item.kind === "section") return <SectionHeader title={item.title} />;
    if (item.kind === "stop") return <StopRow stop={item.stop} line={item.line} reference={reference} onPress={() => openStop(item.stop, item.line)} />;
    const board = railBoardShortcut(item.place, query);
    return <PlaceRow place={item.place} compact saved={isSaved(item.place.id)} reference={reference}
      actionLabel={board?.label} onDirections={board ? undefined : () => { void beginRoute(item.place); }}
      onPress={() => board ? openStation(board.station, { event: board.event }) : openPlace(item.place)} />;
  };
  return (
    <SheetFlatList
      data={rows}
      keyExtractor={row => row.key}
      renderItem={({ item }) => stale ? (
        <View style={{ pointerEvents: "none" }} className="opacity-50" accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants">{renderRow(item)}</View>
      ) : renderRow(item)}
      extraData={extraData}
      ListHeaderComponent={header}
      ListEmptyComponent={empty}
      ListFooterComponent={footer}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={8}
    />
  );
}
