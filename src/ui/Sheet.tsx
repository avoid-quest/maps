import BottomSheet, { BottomSheetFlatList, BottomSheetFooter, BottomSheetScrollView, SCROLLABLE_STATUS, useBottomSheetInternal, type BottomSheetBackgroundProps, type BottomSheetFooterProps } from "@gorhom/bottom-sheet";
import { requireNativeView } from "expo";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { FlatList, Platform, ScrollView, StyleSheet, View, type AccessibilityActionEvent, type FlatListProps, type ViewProps } from "react-native";
import Animated, { useAnimatedReaction, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useThemeColors } from "../theme/ThemeProvider";
import { Divider } from "./Divider";
import { createScrollRestore, type SheetPosition as ListPosition } from "./sheet-position";
import { distinctSnap, logicalSnapAt, physicalIndex, physicalSnaps, SHEET_SNAP_LABELS, type SheetHeights, type SheetSnap } from "./sheet-snaps";
import { SHEET_HANDLE_HEIGHT, sheetBodyHeight } from "./sheet-viewport";

const SheetViewport = Platform.OS === "android" ? requireNativeView<ViewProps>("AvoidSheetViewport") : View;

/**
 * The app's one sheet interface. Features describe content and a snap; the gesture library stays
 * behind this file (currently @gorhom/bottom-sheet v5 on Reanimated 4 and Gesture Handler 2).
 * Heights are fixed per task and window so asynchronous content never moves the sheet; drag, the
 * header control, the adjustable handle and Android Back all move between the same three snaps.
 */
export function AppSheet({ snap, heights, onSnapChange, header, footer, footerHeight = 0, children, testID, bottomInset = 8, horizontalInset = 12, windowHeight, width, listKey, scroll }: {
  snap: SheetSnap;
  windowHeight: number;
  width: number;
  listKey: string;
  scroll: ListPosition;
  heights: SheetHeights;
  /** Reports a snap the sheet is moving to (gesture or programmatic), as soon as the move starts. */
  onSnapChange: (snap: SheetSnap) => void;
  header: ReactNode;
  /** Pinned below scrolling content, such as route actions; reserve `footerHeight` for it. */
  footer?: ReactNode;
  footerHeight?: number;
  children: ReactNode;
  testID?: string;
  bottomInset?: number;
  horizontalInset?: number;
}) {
  const colors = useThemeColors();
  // The host fills this window minus its bottom inset. Start with that
  // height, then let the library update it on actual layout and resize.
  const containerLayout = useSharedValue({
    height: windowHeight - bottomInset,
    offset: { top: 0, right: 0, bottom: bottomInset, left: 0 },
  });
  // On Android the library's full-screen gesture host can consume taps on the
  // uncovered map. Clip it at the moving handle; keep its own layout constant.
  const position = useSharedValue(windowHeight - heights[snap] - bottomInset);
  const touchRegion = useAnimatedStyle(() => {
    const top = Math.max(0, Math.min(windowHeight - bottomInset - 1, position.value - 2));
    return { top, height: windowHeight - bottomInset - top };
  }, [windowHeight, bottomInset]);
  const bodyRegion = useAnimatedStyle(() => ({
    maxHeight: sheetBodyHeight(windowHeight, bottomInset, position.value),
  }), [windowHeight, bottomInset]);
  // Gorhom resolves positions with indexOf, so it gets unique physical heights; logical snaps map onto them.
  const { peek, half, full } = heights;
  const snapPoints = useMemo(() => physicalSnaps({ peek, half, full }), [peek, half, full]);
  const index = physicalIndex(heights, snap);
  const current = useRef(index);
  const latest = useRef({ onSnapChange, snap, heights }); latest.current = { onSnapChange, snap, heights };
  useEffect(() => { current.current = index; }, [index]);
  const report = useCallback((next: number) => {
    if (next < 0 || current.current === next) return;
    current.current = next;
    const { onSnapChange: change, snap: logical, heights: sizes } = latest.current;
    const target = logicalSnapAt(sizes, next, logical);
    if (target !== logical) change(target);
  }, []);
  // Stable for the sheet's lifetime. The library rebuilds its content drag gesture whenever this callback
  // changes; a list mounted in that same render can miss its link to the new gesture and then cannot scroll
  // until the next render (seen after Back from a settings page).
  const animate = useCallback((_from: number, to: number) => report(to), [report]);
  const step = useCallback((direction: 1 | -1) => {
    const { onSnapChange: change, snap: logical, heights: sizes } = latest.current;
    const target = distinctSnap(sizes, logical, direction);
    if (target !== logical) change(target);
  }, []);
  const chrome = useMemo(() => ({ snap, step, footer, footerHeight, handleColor: colors.textSecondary, surface: colors.surface }), [snap, step, footer, footerHeight, colors.textSecondary, colors.surface]);
  return (
    <SheetChromeContext.Provider value={chrome}>
    <Animated.View testID="sheet-window" collapsable={false} pointerEvents="box-none" style={[{ position: "absolute", width, left: 0, overflow: "hidden" }, touchRegion]}>
    <View pointerEvents="box-none" style={{ position: "absolute", bottom: -bottomInset, left: 0, right: 0, height: windowHeight }}>
    <BottomSheet
      containerLayoutState={containerLayout}
      animatedPosition={position}
      index={index}
      snapPoints={snapPoints}
      enableDynamicSizing={false}
      enablePanDownToClose={false}
      animateOnMount={false}
      detached
      bottomInset={bottomInset}
      style={{ marginHorizontal: horizontalInset }}
      backgroundComponent={SheetBackground}
      backgroundStyle={{ backgroundColor: colors.surface, borderColor: colors.divider, borderWidth: StyleSheet.hairlineWidth, borderRadius: 20 }}
      handleComponent={SheetHandle}
      footerComponent={footer ? SheetFooter : undefined}
      onAnimate={animate}
      onChange={report}
      // The library's default makes the whole sheet one adjustable element, hiding its content from
      // TalkBack. Content stays individually reachable; the handle is the adjustable control.
      accessible={false}
      accessibilityLabel=""
      accessibilityRole="none"
    >
      <Animated.View style={[SHRINKING_FILL, bodyRegion]}>
        <View testID={testID} style={[SHRINKING_FILL, { paddingBottom: footerHeight }]}>
          {header}
          <Divider />
          <SheetViewport style={SHRINKING_FILL}>
            <ListPositionContext.Provider value={{ listKey, scroll }}>{children}</ListPositionContext.Provider>
          </SheetViewport>
        </View>
      </Animated.View>
    </BottomSheet>
    </View>
    </Animated.View>
    </SheetChromeContext.Provider>
  );
}

// Gorhom marks the decorative background as a second adjustable control.
// Only the handle actually implements the accessibility actions.
function SheetBackground({ style, pointerEvents }: BottomSheetBackgroundProps) {
  return <View style={style} pointerEvents={pointerEvents} accessible={false} importantForAccessibility="no" />;
}

/**
 * The handle and footer are rendered by the gesture library from component types. Their types stay
 * stable (module-level) and read changing values through context, so a snap change or a parent
 * re-render updates them in place instead of remounting: TalkBack keeps focus on the adjustable
 * handle, and a tap on the route actions is not lost to a remount.
 */
const SheetChromeContext = createContext<{ snap: SheetSnap; step: (direction: 1 | -1) => void; footer?: ReactNode; footerHeight: number; handleColor: string; surface: string }>({
  snap: "peek", step: () => undefined, footerHeight: 0, handleColor: "transparent", surface: "transparent",
});

function SheetHandle() {
  const { snap, step, handleColor } = useContext(SheetChromeContext);
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Altezza della scheda"
      accessibilityValue={{ text: SHEET_SNAP_LABELS[snap] }}
      accessibilityActions={[{ name: "increment", label: "Espandi" }, { name: "decrement", label: "Riduci" }]}
      onAccessibilityAction={(event: AccessibilityActionEvent) => step(event.nativeEvent.actionName === "increment" ? 1 : -1)}
      style={{ height: SHEET_HANDLE_HEIGHT }}
      className="items-center justify-center"
    >
      <View style={{ backgroundColor: handleColor }} className="h-1 w-9 rounded-full opacity-60" />
    </View>
  );
}

function SheetFooter(props: BottomSheetFooterProps) {
  const { footer, footerHeight, surface } = useContext(SheetChromeContext);
  return <BottomSheetFooter {...props}><View style={{ height: footerHeight, backgroundColor: surface }}>{footer}</View></BottomSheetFooter>;
}

/**
 * Fills the space left in the sheet and may shrink below its content. The library sizes the sheet's
 * content box with an animated height that arrives after the first layout pass, while that box is
 * still sized by its children. React Native's `flex: 1` grows but does not shrink, so a wrapper with
 * plain `flex: 1` kept its content height: the ScrollView's viewport equalled its content (nothing
 * to scroll) and the end of the content sat below the visible sheet. Every wrapper between the sheet
 * and a scroller uses this style.
 */
export const SHRINKING_FILL = { flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: 0 } as const;

/** A clipped sliver of an external link must not respond to a tap on the
 * empty space below the primary actions. Reveal the rows during the drag. */
export function SheetDetails({ collapsed, children }: { collapsed: boolean; children: ReactNode }) {
  const index = useBottomSheetInternal(true)?.animatedIndex;
  const reveal = useAnimatedStyle(() => ({
    opacity: index ? Math.min(1, Math.max(0, index.value * 5)) : collapsed ? 0 : 1,
  }), [index, collapsed]);
  return (
    <Animated.View style={reveal} pointerEvents={collapsed ? "none" : "auto"}
      accessibilityElementsHidden={collapsed} importantForAccessibility={collapsed ? "no-hide-descendants" : "auto"}>
      {children}
    </Animated.View>
  );
}

/** Scrolling content that cooperates with sheet dragging. */
export function SheetScrollView({ children }: { children: ReactNode }) {
  const ref = useRef<Pick<ScrollView, "scrollTo"> | null>(null);
  const move = useCallback((y: number) => ref.current?.scrollTo({ y, animated: false }), []);
  const position = useScrollPosition(move);
  if (position.fixed) return <ScrollView ref={node => { ref.current = node; }} {...position.events} scrollEventThrottle={32} style={SHRINKING_FILL} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 16 }}>{children}</ScrollView>;
  return (
    <BottomSheetScrollView style={SHRINKING_FILL} ref={node => { ref.current = node; }} {...position.events}
      keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 24 }}>
      {children}
    </BottomSheetScrollView>
  );
}

const ListPositionContext = createContext<{ listKey: string; scroll: ListPosition; fixed?: boolean } | null>(null);

/**
 * Editors have one unambiguous height, from the field to the keyboard.
 * Keeping them out of the draggable host avoids racing an animation against
 * Android window resizing or remounting an input as its keyboard closes.
 */
export function EditingSheet({ top, width, windowHeight, listKey, scroll, children }: {
  top: number; width: number; windowHeight: number; listKey: string; scroll: ListPosition; children: ReactNode;
}) {
  const colors = useThemeColors();
  return (
    <View testID="map-sheet" style={{
      position: "absolute", left: 12, top, width: width - 24, height: Math.max(0, windowHeight - top - 8),
      backgroundColor: colors.surface, borderRadius: 20, borderColor: colors.divider, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden",
    }}>
      <SheetViewport style={SHRINKING_FILL}>
        <ListPositionContext.Provider value={{ listKey, scroll, fixed: true }}>{children}</ListPositionContext.Provider>
      </SheetViewport>
    </View>
  );
}

/** Tie both restoration and explicit jumps to the library's real scroll lock. */
function useScrollPosition(move: (offset: number) => void) {
  const memory = useContext(ListPositionContext);
  const status = useBottomSheetInternal(true)?.animatedScrollableStatus;
  const { scroll, listKey } = memory ?? {};
  const restore = useMemo(() => createScrollRestore(scroll ?? { current: 0 }, listKey ?? "", move), [scroll, listKey, move]);
  useLayoutEffect(() => restore.attach(), [restore]);
  const { setUnlocked } = restore;
  useAnimatedReaction(() => !status || status.value === SCROLLABLE_STATUS.UNLOCKED, (ready, previous) => {
    if (ready !== previous) scheduleOnRN(setUnlocked, ready);
  }, [status, setUnlocked]);
  return {
    fixed: memory?.fixed,
    events: {
      onLayout: restore.layout, onContentSizeChange: restore.layout, onScrollBeginDrag: restore.drag,
      onScroll: ({ nativeEvent }: { nativeEvent: { contentOffset: { y: number } } }) => restore.record(nativeEvent.contentOffset.y),
    },
  };
}

/** Re-enter a list at the row the user just opened. Editing the query or area starts a new list. */
export function SheetFlatList<T>(props: FlatListProps<T>) {
  const ref = useRef<Pick<FlatList<T>, "scrollToOffset"> | null>(null);
  const move = useCallback((offset: number) => ref.current?.scrollToOffset({ offset, animated: false }), []);
  const position = useScrollPosition(move);
  if (position.fixed) return <FlatList keyboardShouldPersistTaps="handled" {...props} style={[SHRINKING_FILL, props.style]}
    ref={node => { ref.current = node; }} {...position.events} scrollEventThrottle={32} />;
  return <BottomSheetFlatList keyboardShouldPersistTaps="handled" {...props} style={[SHRINKING_FILL, props.style]}
    ref={node => { ref.current = node; }} {...position.events} />;
}
