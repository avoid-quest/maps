import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Linking, Platform, Pressable, useWindowDimensions, View } from "react-native";
import { Text } from "../../ui/Text";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeColors } from "../../theme";
import { Button, Icon, IconButton, Notice, useHairlines } from "../../ui";
import { IMPRECISE_ORIGIN } from "../map/browsing-fix";
import { CompassButton } from "../map/CompassButton";
import { createMapCompass } from "../map/map-compass";
import { mapCameraPadding } from "../map/map-presentation";
import { formatDistance } from "../../ui/format";
import { useMapContext } from "../map/useMapModel";
import { NavigationPanel } from "../navigation/NavigationPanel";
import { TransitFollowPanel } from "../navigation/TransitFollowPanel";
import { destinationName } from "../navigation/arrival-map";
import { useNavigationContext } from "../navigation/useNavigation";
import { PrivateTextEditor } from "../places/PinNameButton";
import { usePlacesContext } from "../places/usePlaces";
import { plannerHalfHeight, plannerLayout } from "../planner/planner-layout";
import { usePlannerContext } from "../planner/usePlanner";
import { SearchField } from "../search/SearchField";
import { useSearchContext } from "../search/useSearch";
import { useTransitContext } from "../transit/useTransit";
import { AppMap } from "./AppMap";
import { useFeedback } from "./feedback";
import { useSheet } from "./sheet";
import { defaultSnap, peekContentHeight, resolveSnap, sheetHeights, stopBoardHeight } from "./sheet-model";
import { hasTaskAboveRoot, ORIGIN_LABELS, sheetVisible, topTask } from "./task-model";
import { TaskSheet } from "./TaskSheet";
import { useNow } from "./useNow";
import { useKeyboardFrame } from "./useKeyboardFrame";
import { mapWindowSize } from "./keyboard-frame";
import { useShellActions } from "./useShellActions";
import { useTaskState } from "./useTaskModel";

const ROOT_SHORTCUTS = [
  { id: "transit", label: "Trasporti", icon: "bus-outline" },
  { id: "saved", label: "Salvati", icon: "bookmark-outline" },
] as const;
const SIDE_SHEET_WIDTH = 434;

/** Screen layout: one map, the search bar, map controls, and one task sheet or guidance. */
export function AppShell() {
  const colors = useThemeColors();
  const hairlines = useHairlines();
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardFrame(height, insets);
  const mapWindow = useRef({ width, height });
  mapWindow.current = mapWindowSize(mapWindow.current, width, height, keyboard.visible);
  const mapHeight = mapWindow.current.height - insets.top - insets.bottom;
  const wide = width >= 850;
  // Both pill labels stay visible at large text sizes, including 320 dp windows.
  const shortcutText = 128 * Math.max(1, fontScale);
  const compactShortcuts = width < shortcutText + 180;
  const shortcutIcons = width >= shortcutText + 148;
  const now = useNow();
  const tasks = useTaskState();
  const sheet = useSheet();
  const search = useSearchContext();
  const navigation = useNavigationContext();
  const { camera, location, locate, searchArea } = useMapContext();
  const feedback = useFeedback();
  const shell = useShellActions();
  const planner = usePlannerContext();
  const { editing } = usePlacesContext();
  const editingPin = !navigation.visible && editing;
  const transit = useTransitContext();
  const top = topTask(tasks);
  const panelVisible = sheetVisible(tasks);
  const searchBar = !hasTaskAboveRoot(tasks);
  const typing = top.kind === "search" ? keyboard.visible || (top.inputOpen && keyboard.opening)
    : top.kind === "planner" && !!top.editing && keyboard.visible;
  // A result tap can replace the editor before Android delivers keyboardDidHide.
  // Mount the destination at its final height, never halfway up a disappearing keyboard.
  const availableHeight = typing ? keyboard.height : mapHeight;
  const mapPick = top.kind === "planner" ? top.mapPick : undefined;
  const pickerHeight = Math.round(68 * Math.max(1, Math.min(1.7, fontScale)));
  const sheetWidth = wide ? SIDE_SHEET_WIDTH : width;
  const peekContent = peekContentHeight(tasks, search.hasSearch, sheetWidth, fontScale);
  const compactPicker = sheetWidth < 136 + 130 * fontScale;
  const manualOrigin = top.kind === "planner" && top.origin.ready && top.origin.label !== ORIGIN_LABELS.device;
  // Waiting for a device fix already uses the plan's own height, so the sheet does not
  // jump when the fix arrives. Only a manual origin needs room on the map.
  const choosingOrigin = top.kind === "planner" && top.originStep !== "idle" && top.originStep !== "locating";
  const showTime = planner.mode === "transit";
  const layout = plannerLayout(sheetWidth, fontScale, showTime, manualOrigin, choosingOrigin);
  const plannerHalf = top.kind === "planner" ? plannerHalfHeight(layout.minimumHalf, mapHeight, showTime, choosingOrigin) : undefined;
  const board = top.kind === "stop" || top.kind === "journeyStop";
  const sizesFor = (availableHeight: number) => {
    const sizes = sheetHeights({ availableHeight, fontScale, peekContent, searchBar,
      minimumHalf: board ? stopBoardHeight(availableHeight, fontScale) : plannerHalf,
      peekHeight: top.kind === "planner" ? layout.peekHeight : undefined });
    if (plannerHalf !== undefined) sizes.half = Math.min(sizes.half, plannerHalf);
    return sizes;
  };
  const heights = sizesFor(availableHeight);
  const resting = defaultSnap(tasks);
  const chosen = resolveSnap(sheet.requested, resting);
  const snap = typing ? "full" : chosen;
  const sheetHeightsRef = sheet.heights;
  useLayoutEffect(() => { sheetHeightsRef.current = heights; });
  // A transient IME or an expanded list must never shift the camera away from a pending result.
  const currentSheetHeight = mapPick ? pickerHeight : heights[snap];
  const browsingHeights = typing ? sizesFor(mapHeight) : heights;
  // The endpoint editor and its map prompt uncover the existing plan. Changing
  // padding here would slide the map under a finger as the keyboard disappears.
  // Place the origin name above a northbound transit departure. Decide before
  // the plan arrives so its response never changes map padding after a pan.
  const originAbove = showTime && top.kind === "planner" && top.origin.ready && top.origin.coordinate.latitude < top.destination.coordinate.latitude;
  const mapPadding = mapCameraPadding({ width, height: mapHeight, sheetHeight: browsingHeights[chosen === "full" ? "half" : chosen] + 8,
    panelVisible, navigating: navigation.visible, fontScale, searchBar, originAbove });
  const endpointWarning = top.kind === "planner" && !top.editing && !mapPick ? top.endpointWarning : undefined;
  const message = endpointWarning || location.message || feedback.message;
  const dismissMessage = () => endpointWarning ? planner.clearEndpointWarning() : location.message ? location.setMessage("") : feedback.dismiss();
  // An approximate grant can be changed to precise in the app's Android settings.
  const messageAction = Platform.OS === "android" && message === IMPRECISE_ORIGIN
    ? { action: "Impostazioni Android", onAction: () => { void Linking.openSettings(); } } : {};
  // Measured guidance chrome: the camera places the puck inside the map left between them.
  // `right` is a side panel's width (landscape), so the map left of it is what the camera frames.
  const [guidanceChrome, setGuidanceChrome] = useState({ top: 120, bottom: 190, right: 0 });
  const guidanceViewport = useMemo(() => {
    const top = Math.min(guidanceChrome.top, mapHeight - 160);
    return { width, height: mapHeight, top, bottom: Math.max(top + 120, mapHeight - guidanceChrome.bottom), left: 0, right: Math.max(160, width - guidanceChrome.right) };
  }, [width, mapHeight, guidanceChrome]);
  const onGuidanceChrome = (top: number, bottom: number, right = 0) => setGuidanceChrome(current =>
    Math.abs(current.top - top) < 1 && Math.abs(current.bottom - bottom) < 1 && Math.abs(current.right - right) < 1 ? current : { top, bottom, right });
  const [compass] = useState(createMapCompass);
  const roadGuidance = navigation.visible && !(navigation.snapshot.mode === "transit" || (navigation.busy === "start" && navigation.startKind === "transit"));
  const controlsTop = searchBar ? 76 : 12;
  const freeHeight = availableHeight - (panelVisible && !wide ? currentSheetHeight + 8 : 0) - controlsTop;
  const mapControls = !keyboard.visible && freeHeight >= 64;
  // Trasporti follows the settled map on its own; only a search asks before using a new area.
  const areaAction = camera.areaChanged && top.kind === "search" && search.hasSearch;
  const overlayPosition = { bottom: !wide && panelVisible ? currentSheetHeight + 24 : 88, left: wide && panelVisible ? SIDE_SHEET_WIDTH + 8 : 16, right: 16 };
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.chrome }} edges={["top", "bottom"]}>
      <View className="flex-1" pointerEvents={editingPin ? "none" : "auto"}
        importantForAccessibility={editingPin ? "no-hide-descendants" : "auto"} accessibilityElementsHidden={!!editingPin}>
        <AppMap
          height={mapHeight}
          compass={compass}
          covered={!navigation.visible && !wide && freeHeight < 48}
          padding={mapPadding}
          originAbove={originAbove}
          // Road guidance keeps the map's left edge for the tab joined to the banner: credits go top right.
          attributionLeft={roadGuidance ? guidanceViewport.right - 56 : wide && panelVisible && !navigation.visible ? SIDE_SHEET_WIDTH - 4 : 8}
          attributionTop={navigation.visible ? guidanceViewport.top + 8 : controlsTop}
          guidanceViewport={guidanceViewport}
        />
        {navigation.visible && (navigation.snapshot.mode === "transit" || (navigation.busy === "start" && navigation.startKind === "transit")) ? (
          <TransitFollowPanel state={navigation} destination={destinationName(navigation.snapshot, planner.task?.destination)}
            following={camera.following} follow={transit.follow} onRecenter={camera.recenterGuidance} onChromeLayout={onGuidanceChrome}
            onStop={() => { void navigation.stop(); }} onRetry={() => { void navigation.retry(); }}
            onConfirm={action => { void navigation.confirmTransit(action); }} onReplan={() => { void planner.replanFromNavigation(); }}
            onMute={() => { void navigation.toggleMuted(); }} />
        ) : navigation.visible ? (
          <NavigationPanel {...navigation} destination={destinationName(navigation.snapshot, planner.task?.destination)}
            following={camera.following} intent={camera.guidanceIntent} onRecenter={camera.recenterGuidance}
            northUp={camera.guidanceNorthUp} onToggleNorthUp={camera.toggleGuidanceNorthUp}
            onOverview={camera.overviewGuidance} onChromeLayout={onGuidanceChrome}
            onStop={() => { void navigation.stop(); }} onRetry={() => { void navigation.retry(); }} onMute={() => { void navigation.toggleMuted(); }}
            />
        ) : <>
          {/* Status chips start after the attribution control (top 68, left 8, 44 px), which must stay reachable. */}
          {mapControls ? <View pointerEvents="box-none" style={{ left: 64, top: controlsTop }} className="absolute right-3 flex-row items-start justify-between">
            <View className="flex-1" pointerEvents="none">
              {location.locating ? <Text accessibilityLiveRegion="polite" style={hairlines.floating} className="self-start overflow-hidden rounded-full px-3 py-2 text-sm text-secondary">Ricerca della posizione…</Text>
                : location.coordinate && !location.usableForDistances && !message ? (
                    <Text accessibilityLiveRegion="polite" style={hairlines.floating} className="self-start overflow-hidden rounded-2xl px-3 py-2 text-sm text-secondary">
                      Zona approssimativa{location.accuracy ? ` · ±${formatDistance(location.accuracy)}` : ""}
                    </Text>
                  ) : !location.coordinate && camera.view === "overview" && !panelVisible ? <Text accessibilityLabel="Vista panoramica di Torino, non la tua posizione" style={hairlines.floating} className="self-start overflow-hidden rounded-full px-3 py-2 text-sm text-secondary">Panoramica di Torino</Text>
                  : null}
            </View>
            <CompassButton compass={compass} />
            {location.locating ? (
              <View style={hairlines.floating} accessible accessibilityLabel="Ricerca della posizione in corso" className="h-12 w-12 items-center justify-center rounded-full">
                <ActivityIndicator color={colors.action} />
              </View>
            ) : <IconButton floating icon="locate-outline" label="Usa la mia posizione" onPress={() => { void locate(); }} />}
          </View> : null}
          {mapControls && freeHeight >= 124 ? <View style={{ top: controlsTop + 56 }} className="absolute right-3">
            <IconButton floating icon="layers-outline" label="Livelli della mappa" active={tasks.settings && tasks.settingsPage === "layers"} onPress={shell.toggleLayers} />
          </View> : null}
          {message && mapControls && freeHeight > 180 ? <View style={overlayPosition} className="absolute"><Notice tone="caution" text={message} onDismiss={dismissMessage} {...messageAction} /></View> : null}
          {!message && mapControls && areaAction && freeHeight >= 144 ? (
            <View pointerEvents="box-none" style={overlayPosition} className="absolute items-center">
              <Button icon="search-outline" onPress={() => { if (top.kind === "search") search.searchArea(); searchArea(); }}>Cerca in quest’area</Button>
            </View>
          ) : null}
          {searchBar ? <View className="absolute left-0 right-0 top-0 px-3 py-2">
            <View className="flex-row items-center gap-2">
              <SearchField begin={keyboard.begin} end={keyboard.end} />
              <IconButton floating icon="settings-outline" label="Impostazioni" active={tasks.settings} onPress={shell.toggleSettings} />
            </View>
          </View> : null}
          {mapPick ? (
            <View style={[hairlines.floating, { position: "absolute", bottom: 8, left: 12, width: sheetWidth - 24, minHeight: pickerHeight }]}
              className={`rounded-2xl px-3 py-2 ${compactPicker ? "gap-1" : "flex-row items-center gap-2"}`}>
              {compactPicker ? null : <Icon name="location-outline" color={colors.textPrimary} />}
              <Text accessibilityLiveRegion="polite" className={`font-semibold text-primary ${compactPicker ? "text-center text-sm leading-5" : "flex-1 text-base leading-6"}`}>
                {planner.task?.endpointWarning ?? (mapPick === "origin" ? "Tocca la partenza sulla mappa" : "Tocca la destinazione sulla mappa")}
              </Text>
              <Button variant="quiet" compact={compactPicker} onPress={planner.closeEndpointEditor}>Annulla</Button>
            </View>
          ) : panelVisible ? (
            <TaskSheet snap={snap} resting={resting} heights={heights} typing={typing} now={now} windowHeight={availableHeight}
              width={sheetWidth} plannerLayout={layout}
              notice={message && !keyboard.visible && freeHeight <= 180 ? <Notice tone="caution" text={message} onDismiss={dismissMessage} {...messageAction} /> : null} />
          ) : (
            <View pointerEvents="box-none" style={{ position: "absolute", bottom: 12, left: 12, right: 12 }} className="flex-row justify-center gap-2">
              {ROOT_SHORTCUTS.map(item => (
                <Pressable key={item.id} accessibilityRole="button" onPress={() => shell.openTab(item.id)} style={hairlines.floating}
                  className={`min-h-12 flex-row items-center justify-center gap-2 rounded-full ${compactShortcuts ? "px-3" : "px-5"}`}>
                  {shortcutIcons ? <Icon name={item.icon} size={22} color={colors.textPrimary} /> : null}
                  <Text className="text-base font-medium text-primary">{item.label}</Text>
                </Pressable>
              ))}
            </View>
          )}
        </>}
      </View>
      {editingPin ? <PrivateTextEditor key={`${editingPin.id}:${editingPin.field}`} target={editingPin} height={keyboard.height} /> : null}
    </SafeAreaView>
  );
}
