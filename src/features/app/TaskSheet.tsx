import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { AppSheet, EditingSheet, IconButton, SheetHeader, SheetScrollView, SHRINKING_FILL, type SheetHeights, type SheetSnap } from "../../ui";
import { placeCategoryLabel } from "../places/category-label";
import { isParkingPlace } from "../../services/parking";
import { isWatchPlace } from "../../services/surveillance";
import { PlaceDetail } from "../places/PlaceDetail";
import { WatchDetail } from "../places/WatchDetail";
import { useMapContext } from "../map/useMapModel";
import { SavedSheet } from "../places/SavedSheet";
import { usePlacesContext } from "../places/usePlaces";
import type { plannerLayout as layoutForPlanner } from "../planner/planner-layout";
import { bookmarkInHeader, JourneyBookmark } from "../planner/JourneyBookmark";
import { PlannerSheet } from "../planner/PlannerSheet";
import { RoadSteps } from "../planner/RoadSteps";
import { RouteActions } from "../planner/RouteActions";
import { categoryTitle } from "../search/categories";
import { SearchHome } from "../search/SearchHome";
import { SearchResults } from "../search/SearchResults";
import { useSearchContext, type Search } from "../search/useSearch";
import { SETTINGS_TITLES, SettingsSheet } from "../settings/SettingsSheet";
import { NearbyStops } from "../transit/NearbyStops";
import { RailStationSheet } from "../transit/RailStationSheet";
import { StopSheet } from "../transit/StopSheet";
import { stopTitle } from "../transit/stop-labels";
import { useSheet } from "./sheet";
import { placeNameInBody, sheetHeaderNavigation, toggleExpands, toggledSnap } from "./sheet-model";
import { detailKey, topTask, type Task } from "./task-model";
import { useShellActions } from "./useShellActions";
import { useNow } from "./useNow";
import { useTaskState } from "./useTaskModel";

function taskTitle(task: Task, search: Search): string {
  switch (task.kind) {
    case "settings": return task.page ? SETTINGS_TITLES[task.page] : "Impostazioni";
    case "roadSteps": return task.index === undefined ? "Passaggi" : "Manovra";
    case "journeyStop": case "stop": return stopTitle(task.stop);
    case "station": return task.station.name;
    case "planner": return task.editing === "origin" ? "Scegli la partenza" : task.editing === "destination" ? "Scegli la destinazione" : "Percorso";
    case "place": return task.place.name;
    case "transit": return "Trasporti";
    case "saved": return "Salvati";
    case "browse": case "search": return search.query.trim() || categoryTitle(search.category) || "Cerca sulla mappa";
  }
}

/** Lists own a virtualized scroller; other tasks scroll as one document. */
function TaskContent({ task, search, now, fullName, bodyHeight, headerBookmark }: { headerBookmark: boolean; task: Task; search: Search; now: number; fullName: boolean; bodyHeight: number }) {
  switch (task.kind) {
    case "search": return search.hasSearch ? <SearchResults /> : <SheetScrollView><SearchHome /></SheetScrollView>;
    case "transit": return <NearbyStops />;
    case "roadSteps": return <RoadSteps index={task.index} />;
    case "saved": return <SavedSheet section={task.section} />;
    case "settings": return <SheetScrollView><SettingsSheet page={task.page} now={now} /></SheetScrollView>;
    case "planner": {
      const planner = <PlannerSheet headerBookmark={headerBookmark} task={task} now={now} bodyHeight={bodyHeight} />;
      return task.editing ? planner : <SheetScrollView>{planner}</SheetScrollView>;
    }
    case "place": return <SheetScrollView>{isWatchPlace(task.place)
      ? <WatchDetail place={task.place} fullName={fullName} now={now} /> : <PlaceDetail place={task.place} fullName={fullName} now={now} />}</SheetScrollView>;
    case "journeyStop": case "stop": return <SheetScrollView><StopSheet now={now} /></SheetScrollView>;
    case "station": return <SheetScrollView><RailStationSheet station={task.station} now={now} /></SheetScrollView>;
    case "browse": return null;
  }
}

/** The single task card: one task owns the sheet at a time. */
export function TaskSheet({ snap, resting, heights, typing, notice, windowHeight, width, plannerLayout }: { snap: SheetSnap; resting: SheetSnap; heights: SheetHeights; typing: boolean; notice: ReactNode; windowHeight: number; width: number; plannerLayout: ReturnType<typeof layoutForPlanner> }) {
  const tasks = useTaskState();
  const sheet = useSheet();
  const search = useSearchContext();
  const { closeTask, closeTopTask } = useShellActions();
  const top = topTask(tasks);
  // Only tasks that display live clocks, zone rules or freshness labels tick every 30 s.
  // StopSheet owns its own 10 s clock for minute countdowns.
  const needsClock = top.kind === "planner" || top.kind === "station"
    || (top.kind === "place" && (isWatchPlace(top.place) || isParkingPlace(top.place)))
    || (top.kind === "settings" && top.page === "layers");
  const now = useNow(30_000, needsClock);
  const { pinNames } = usePlacesContext();
  const pinTitle = top.kind === "place" ? pinNames?.get(top.place.id) : undefined;
  const { camera: { searchCenter } } = useMapContext();
  const center = top.kind === "search" ? search.center : searchCenter;
  const listKey = top.kind === "search" || top.kind === "transit"
    ? JSON.stringify([top.kind, top.kind === "search" ? search.term : "", center.latitude, center.longitude])
    : top.kind === "saved" ? `saved:${top.section ?? ""}` : detailKey(tasks);
  const navigation = sheetHeaderNavigation(tasks);
  const { fontScale } = useWindowDimensions();
  const headerBookmark = top.kind === "planner" && bookmarkInHeader(width, fontScale);
  const showResults = top.kind === "search" && search.hasSearch && !!(search.result.places.length ||
    search.transit.code || search.transit.line?.stops.length || search.transit.named.length);
  const fullName = placeNameInBody(tasks, width, fontScale);
  const expandTo = toggledSnap(snap, resting, heights);
  const expands = toggleExpands(snap, resting, heights);
  const content = (
    <View key={listKey} style={SHRINKING_FILL}>
      <TaskContent headerBookmark={headerBookmark} task={top} search={search} now={now} fullName={fullName}
        bodyHeight={snap === "full" ? Infinity : heights[snap] - heights.peek} />
    </View>
  );
  if (typing || (top.kind === "planner" && top.editing)) {
    return (
      <EditingSheet top={top.kind === "search" ? 68 : 8} width={width} windowHeight={windowHeight} listKey={listKey} scroll={sheet.scroll}>
        {content}
      </EditingSheet>
    );
  }
  const header = (
    <>
    <SheetHeader
      title={pinTitle ?? (fullName && top.kind === "place" ? placeCategoryLabel(top.place.category) : taskTitle(top, search))}
      onBack={sheet.inspectingItem ? sheet.collapse : navigation.back ? closeTopTask : undefined}
      onClose={closeTask}
      closeLabel="Chiudi e torna alla mappa"
      actions={<>
        {headerBookmark ? <JourneyBookmark compact /> : null}
        {showResults ? <IconButton icon="map-outline" label="Mostra i primi risultati sulla mappa" onPress={search.showOnMap} /> : null}
        <IconButton icon={expands ? "chevron-up" : "chevron-down"}
          label={expands ? "Espandi scheda" : "Riduci scheda"} onPress={sheet.inspectingItem ? sheet.collapse : () => sheet.request(expandTo, { explicit: true })} />
      </>}
    />
    {notice}
    </>
  );
  // Only the content owns a task key. Replacing the whole sheet leaves an
  // empty map while its new gesture host and handle wait for measurement.
  return (
    <AppSheet testID="map-sheet" snap={snap} heights={heights} width={width} windowHeight={windowHeight} onSnapChange={sheet.request} header={header}
      listKey={listKey} scroll={sheet.scroll}
      footer={top.kind === "planner" && !top.editing ? <RouteActions task={top} layout={plannerLayout} now={now} /> : undefined} footerHeight={top.kind === "planner" && !top.editing ? plannerLayout.footer : 0}>
      {content}
    </AppSheet>
  );
}
