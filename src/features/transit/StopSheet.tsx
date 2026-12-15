import { View } from "react-native";
import type { Stop } from "../../domain/types";
import { savedTravel } from "../../services/saved-travel";
import { stopAsPlace, stopTitle } from "../../services/transit-search";
import { Button, IconButton, Notice } from "../../ui";
import { useFeedback } from "../app/feedback";
import { journeyStop } from "../app/task-model";
import { useTaskState } from "../app/useTaskModel";
import { usePlannerContext } from "../planner/usePlanner";
import { useSearchContext } from "../search/useSearch";
import { journeyBoardEvent } from "./journey-board";
import { savedTravelFailureMessage } from "./saved-travel-panel";
import { StopBoardPanel } from "./StopBoardPanel";
import { useTransitContext } from "./useTransit";

/** Save or unsave the open stop: an icon beside refresh, so departures stay first in the sheet. */
export function StopSheetActions({ stop, line }: { stop: Stop; line?: string }) {
  const transit = useTransitContext();
  const saved = transit.savedStop(stop.id);
  return (
    <IconButton
      icon={saved ? "bookmark" : "bookmark-outline"}
      label={saved ? `Rimuovi la fermata ${stop.code} dai salvati` : `Salva la fermata ${stop.code}${line ? `, linea ${line}` : ""}`}
      active={!!saved}
      busy={transit.stopsBusy}
      disabled={transit.savedTravel.stopsStatus === "loading"}
      onPress={() => { void transit.mutateSavedStops(() => saved ? savedTravel.removeStop(stop.id) : savedTravel.saveStop(stop, line)); }}
    />
  );
}

/** Walking directions and saving stay beside the stop code, ahead of the live board. */
export function StopSheet({ stop: opened, now }: { stop: Stop; now: number }) {
  const transit = useTransitContext();
  const { beginRoute, routes } = usePlannerContext();
  const fromJourney = journeyStop(useTaskState());
  const { openLocalQuery } = useSearchContext();
  const { openLink } = useFeedback();
  const { stop, boardLine } = transit;
  if (!stop) return <View className="px-4 py-2"><Notice tone="caution"
    text={`La fermata ${opened.code} è cambiata o non è più negli orari.`} action="Cerca per nome"
    onAction={() => openLocalQuery(`fermata ${stopTitle(opened)}`, opened.coordinate)} /></View>;
  if (transit.checkingPlatform) return <View className="px-4 py-2"><Notice
    text={`Verifico la fermata ${opened.code} nei nuovi orari…`} action="Riprova" onAction={transit.board.refreshArrivals} /></View>;
  const saved = transit.savedStop(stop.id);
  const visit = fromJourney ? journeyBoardEvent(routes.route, stop, now, routes.saved || routes.resumed || routes.retainedSelection) ?? null : undefined;
  const fallback = transit.fallback.stopId === stop.id;
  const missingLine = transit.missingBoardLine ?? (saved && !saved.line ? saved.saved.line : undefined);
  const updateLine = saved && saved.saved.line !== boardLine ? <Button compact variant="quiet" icon="bookmark-outline"
    loading={transit.stopsBusy} onPress={() => {
      if (transit.missingBoardLine) transit.selectBoardLine();
      void transit.mutateSavedStops(() => savedTravel.saveStop(stop, boardLine));
    }}>
    {boardLine ? `Salva linea ${boardLine}` : "Salva tutte le linee"}
  </Button> : null;
  const saveError = savedTravelFailureMessage(transit.savedTravel.stopsFailure);
  return (
    <View className="gap-2 py-1">
      {saveError ? <View className="px-4"><Notice tone="danger" text={saveError} /></View> : null}
      {!fallback && !boardLine && missingLine ? <View className="px-4"><Notice tone="caution"
        text={`La linea ${missingLine} non risulta nei nuovi orari di questa fermata. Mostro tutte le linee.`} /></View> : null}
      <StopBoardPanel key={stop.id} stop={stop} line={boardLine} selectLine={transit.selectBoardLine} state={transit.board} now={now} onLink={openLink}
        visit={visit}
        actions={<StopSheetActions stop={stop} line={fallback ? undefined : boardLine} />} updateLine={updateLine}
        transitous={{ shown: fallback, consent: transit.consent, board: transit.fallback.board, open: transit.fallback.open, close: transit.fallback.close, accept: transit.acceptTransitous }}
        onDirections={() => { void beginRoute(stopAsPlace(stop, fallback ? undefined : boardLine), "walk"); }}
      />
    </View>
  );
}
