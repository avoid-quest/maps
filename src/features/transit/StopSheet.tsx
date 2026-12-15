import { View } from "react-native";
import type { Stop } from "../../domain/types";
import { savedTravel } from "../../services/saved-travel";
import { stopAsPlace } from "../../services/transit-search";
import { Button, IconButton, Notice } from "../../ui";
import { useFeedback } from "../app/feedback";
import { journeyStop } from "../app/task-model";
import { useNow } from "../app/useNow";
import { useTaskState } from "../app/useTaskModel";
import { usePlannerContext } from "../planner/usePlanner";
import { journeyBoardEvent } from "./journey-board";
import { savedTravelFailureMessage } from "./saved-travel-panel";
import { StopBoardPanel } from "./StopBoardPanel";
import { useTransitContext } from "./useTransit";

/** Save or unsave the open stop: an icon beside refresh, so departures stay first in the sheet. */
export function StopSheetActions({ stop, line }: { stop: Stop; line?: string }) {
  const transit = useTransitContext();
  const saved = transit.savedStop(stop.id);
  const label = stop.code ? `la fermata ${stop.code}` : "la fermata";
  return (
    <IconButton
      icon={saved ? "bookmark" : "bookmark-outline"}
      label={saved ? `Rimuovi ${label} dai salvati` : `Salva ${label}${line ? `, linea ${line}` : ""}`}
      active={!!saved}
      busy={transit.stopsBusy}
      disabled={transit.savedTravel.stopsStatus === "loading"}
      onPress={() => { void transit.mutateSavedStops(() => saved ? savedTravel.removeStop(stop.id) : savedTravel.saveStop({ ...stop, lines: transit.stopLines }, line)); }}
    />
  );
}

/** Walking directions and saving stay beside the stop code, ahead of the departures. */
export function StopSheet({ now: shellNow }: { now: number }) {
  // Countdowns and "Atteso ora" need a finer clock than the shell's while a board is visible.
  const now = Math.max(shellNow, useNow(10_000));
  const transit = useTransitContext();
  const { beginRoute, routes } = usePlannerContext();
  const fromJourney = journeyStop(useTaskState());
  const { openLink } = useFeedback();
  const { stop, boardLine, stopLines } = transit;
  if (!stop) return null;
  const saved = transit.savedStop(stop.id);
  const visit = fromJourney ? journeyBoardEvent(routes.route, stop, now, routes.saved || routes.resumed || routes.retainedSelection) ?? null : undefined;
  const board = transit.board.board;
  // A saved line that the stop no longer lists is reported once the board shows the stop's lines.
  const missingLine = saved?.saved.line && board && !stopLines.includes(saved.saved.line) ? saved.saved.line : undefined;
  const updateLine = saved && saved.saved.line !== boardLine ? <Button compact variant="quiet" icon="bookmark-outline"
    loading={transit.stopsBusy} onPress={() => {
      void transit.mutateSavedStops(() => savedTravel.saveStop({ ...stop, lines: stopLines }, boardLine));
    }}>
    {boardLine ? `Salva linea ${boardLine}` : "Salva tutte le linee"}
  </Button> : null;
  const saveError = savedTravelFailureMessage(transit.savedTravel.stopsFailure);
  return (
    <View className="gap-2 py-1">
      {saveError ? <View className="px-4"><Notice tone="danger" text={saveError} /></View> : null}
      {!boardLine && missingLine ? <View className="px-4"><Notice tone="caution"
        text={`La linea ${missingLine} non risulta tra le linee di questa fermata. Mostro tutte le linee.`} /></View> : null}
      <StopBoardPanel key={stop.id} stop={stop} lines={stopLines} line={boardLine} selectLine={transit.selectBoardLine} state={transit.board} now={now} onLink={openLink}
        visit={visit}
        actions={<StopSheetActions stop={stop} line={boardLine} />} updateLine={updateLine}
        onDirections={() => { void beginRoute(stopAsPlace({ ...stop, lines: stopLines }, boardLine), "walk"); }}
      />
    </View>
  );
}
