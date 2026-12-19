import { useRef, useState, type ReactNode } from "react";
import { Linking, View } from "react-native";
import { Text } from "../../ui/Text";
import { requestMeasuredOffset, settleSection } from "../../ui/sheet-position";
import { Button, Disclosure, ListRow, Notice, Num, useHairlines } from "../../ui";
import type { PlannerTask } from "../app/task-model";
import { useNavigationContext } from "../navigation/useNavigation";
import { useTransitContext } from "../transit/useTransit";
import { useFeedback } from "../app/feedback";
import { useSheet } from "../app/sheet";
import { EndpointEditor } from "./EndpointEditor";
import { JourneyBookmark } from "./JourneyBookmark";
import { JourneyResults } from "./TransitJourney";
import { PlannerEndpoints } from "./PlannerEndpoints";
import { RouteNoticeList } from "./RouteNoticeList";
import { ManualOrigin } from "./SavedEndpoints";
import { TransitTimeControl } from "./TransitTimeControl";
import { journeyDate, journeyTime } from "./journey-presentation";
import { TravelModes } from "./TravelModes";
import { plannerSectionVisible, timeFormOffset } from "./planner-layout";
import { usePlannerContext } from "./usePlanner";

type PlannerSheetProps = { headerBookmark: boolean; task: PlannerTask; now: number; bodyHeight: number };

/** Route planning preview: origin, mode, time, alternatives and saving. */
export function PlannerSheet({ task, now, bodyHeight, headerBookmark }: PlannerSheetProps) {
  if (task.editing) return <EndpointEditor endpoint={task.editing} task={task} />;
  return <PlannerPreview headerBookmark={headerBookmark} task={task} now={now} bodyHeight={bodyHeight} />;
}

/** Android exposes controls behind the pinned footer, even while the scroller
 * is locked. Keep the form mounted so a tap on the footer can still reveal it. */
function PlannerSection({ bodyHeight, children, onOffset }: {
  bodyHeight: number; children: ReactNode; onOffset?: (y: number, height: number) => void;
}) {
  const [offset, setOffset] = useState(Infinity);
  const hidden = !plannerSectionVisible(bodyHeight, offset);
  return (
    <View className="gap-3" importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
      accessibilityElementsHidden={hidden} onLayout={event => {
        const { y, height } = event.nativeEvent.layout;
        setOffset(y);
        onOffset?.(y, height);
      }}>
      {children}
    </View>
  );
}

function PlannerPreview({ task, now, bodyHeight, headerBookmark }: PlannerSheetProps) {
  const hairlines = useHairlines();
  const { scroll, requested, heights } = useSheet();
  const revealTime = useRef<ReturnType<typeof requestMeasuredOffset> | undefined>(undefined);
  const planner = usePlannerContext();
  const { openInOtherApp } = useFeedback();
  const navigation = useNavigationContext();
  const { openJourneyStop } = useTransitContext();
  const { route, plans, error, loading: routing, refresh, retainedSelection } = planner.routes;
  const { mode, transitTime } = planner;
  const originPending = task.originStep === "locating";
  const pickingOrigin = task.originStep === "picking";
  return (
    <View className="gap-3 px-4 py-2" importantForAccessibility={requested === "peek" ? "no-hide-descendants" : "auto"}
      accessibilityElementsHidden={requested === "peek"} pointerEvents={requested === "peek" ? "none" : "auto"}>
      {navigation.error ? <Notice tone="danger" text={navigation.error} action="Impostazioni app" onAction={() => { void Linking.openSettings(); }} /> : null}
      <PlannerEndpoints task={task} expanded={requested === "full"} />
      <PlannerSection bodyHeight={bodyHeight}><TravelModes value={mode} onChange={planner.setMode} /></PlannerSection>
      {mode === "transit" ? (
        <PlannerSection bodyHeight={bodyHeight} onOffset={(y, height) => {
          const sizes = heights.current;
          if (sizes) revealTime.current?.(timeFormOffset(y, height, sizes.full - sizes.peek, scroll.current));
          revealTime.current = undefined;
        }}>
          <TransitTimeControl value={transitTime} selectingOrigin={!task.origin.ready} onChange={planner.submitTransitTime}
            onOpen={() => { revealTime.current = requestMeasuredOffset(scroll); }} />
        </PlannerSection>
      ) : null}
      <PlannerSection bodyHeight={bodyHeight} onOffset={y => {
        scroll.section = Math.max(0, y - 8);
        settleSection(scroll);
      }}>
        {pickingOrigin ? (requested === "full" ? <ManualOrigin task={task} /> : null) : mode === "transit" && route ? (
          <JourneyResults plans={plans} selected={route} scroll={scroll} onSelect={planner.selectJourney} onRefresh={refresh} loading={routing} error={error}
            now={now} query={transitTime} saved={planner.routes.saved} resumed={planner.routes.resumed} retained={retainedSelection} destination={task.destination.name} onOpenStop={openJourneyStop} />
        ) : (routing && !route) || originPending ? null : error && !route ? (
          <Notice tone={planner.routes.changeEndpoint ? "caution" : "danger"} text={error} />
        ) : route ? (
          <>
            {planner.steps.length ? (
              <Button icon="list-outline" variant="secondary" onPress={planner.openSteps}>Indicazioni passo per passo</Button>
            ) : null}
            {error ? <Notice tone="danger" text={`${error} Mostro il percorso precedente.`} /> : null}
            {route.mode !== "transit" ? <RouteNoticeList route={route} mode={route.mode} now={now} /> : null}
            <Disclosure title="Dettagli e fonti">
              <Text className="text-sm leading-5 text-secondary">
                Consultato il {journeyDate(route.fetchedAt)} alle <Num className="text-sm text-secondary">{journeyTime(route.fetchedAt)}</Num>. {planner.routes.saved || planner.routes.resumed ? "Da aggiornare." : ""}
              </Text>
              <Button variant="secondary" icon="refresh-outline" loading={routing} onPress={refresh}>Ricalcola percorso</Button>
              {route.warnings.map((warning, index) => <Notice key={index} tone="caution" text={warning} />)}
              <Text className="text-sm leading-5 text-secondary">{route.source} · Dati © OpenStreetMap contributors.</Text>
            </Disclosure>
          </>
        ) : !originPending && mode !== "transit" ? (
          <Button variant="secondary" icon="refresh-outline" onPress={refresh}>Calcola percorso</Button>
        ) : null}
      </PlannerSection>
      {route && !pickingOrigin && !originPending && !headerBookmark ? (
        <PlannerSection bodyHeight={bodyHeight}>
          <JourneyBookmark compact={false} />
        </PlannerSection>
      ) : null}
      {pickingOrigin ? null : (
        <PlannerSection bodyHeight={bodyHeight}>
          <View style={hairlines.top} className="-mx-4">
            <ListRow kind="external" icon="map-outline" title="Apri in un’altra app" subtitle={`${task.destination.name} · Organic Maps o un’altra app di mappe`} divider={false}
              accessibilityHint="Sceglie un’app sul dispositivo. Questa app non invia dati; l’app scelta riceve il luogo e applica la propria privacy" onPress={() => { void openInOtherApp(task.destination); }} />
          </View>
        </PlannerSection>
      )}
    </View>
  );
}
