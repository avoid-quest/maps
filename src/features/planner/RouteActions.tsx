import { useState } from "react";
import { Pressable, View } from "react-native";
import { Text } from "../../ui/Text";
import { Button, Icon, IconButton, Num, TransitLineBadge, useHairlines } from "../../ui";
import { useThemeColors } from "../../theme";
import { transitModeFromLeg } from "../../ui/transit-line";
import { formatDistance, formatDuration } from "../../ui/format";
import type { PlannerTask } from "../app/task-model";
import { useSheet } from "../app/sheet";
import { useMapContext } from "../map/useMapModel";
import { useNavigationContext } from "../navigation/useNavigation";
import { directDistanceLabel, journeyDuration, journeyTime } from "./journey-presentation";
import { departureDay } from "../transit/departure-status";
import { followableJourney, plannerPrimaryAction, transitLines, transitSummary } from "./transit-journey";
import { usePlannerContext } from "./usePlanner";
import { routeFailureHint } from "./route-state";
import type { plannerLayout } from "./planner-layout";

/**
 * Summary and the mode-correct primary action, anchored outside the scrolling details: Avvia for
 * road modes; in Mezzi, Cerca percorsi until alternatives exist, then Segui viaggio.
 */
export function RouteActions({ task, layout, now }: { now: number; task: PlannerTask; layout: ReturnType<typeof plannerLayout> }) {
  const planner = usePlannerContext();
  const colors = useThemeColors();
  const hairlines = useHairlines();
  const { camera, locate } = useMapContext();
  const navigation = useNavigationContext();
  const { route, error, changeEndpoint, loading: routing, retainedSelection, offlineCopy } = planner.routes;
  const originPending = task.originStep === "locating";
  const pickingOrigin = task.originStep === "picking";
  const transit = planner.mode === "transit";
  // The shared display clock ticks every 30 s. If a tap crosses the boarding
  // deadline, replace the action immediately without submitting a new search.
  const [checked, setChecked] = useState<{ tick: number; at: number }>();
  const follow = () => {
    const at = Date.now();
    if (!followableJourney(route, at)) { setChecked({ tick: now, at }); return; }
    planner.startGuidance();
  };
  const action = plannerPrimaryAction({
    mode: planner.mode, now: checked?.tick === now ? checked.at : now, route, alternatives: planner.routes.plans,
    loading: routing, retained: retainedSelection, picking: pickingOrigin, originPending,
    originReady: task.origin.ready, supported: navigation.supported, navigationReady: navigation.ready, navigationBusy: navigation.busy === "start",
  });
  const summary = routing && !route ? (transit ? "Cerco percorsi…" : "Calcolo…")
      : route && transit && route.mode === "transit" ? `${journeyTime(route.departureAt)}–${journeyTime(route.arrivalAt)}`
        : route ? `${formatDuration(route.durationSeconds)} · ${formatDistance(route.distanceMeters)}`
          : changeEndpoint ? "Stesso punto" : error ? "Percorso non disponibile" : transit ? "Nessuna ricerca" : "Anteprima del percorso";
  const steps = !transit && planner.steps.length > 0;
  const canCompare = transit && !!route && planner.routes.plans.length > 1;
  const walkOnly = transit && route?.mode === "transit" && !route.legs.some(leg => leg.transitLeg);
  const cancelled = transit && route?.legs.some(leg => leg.timingStatus === "cancelled");
  const day = route && transit ? departureDay(route.departureAt, now) : undefined;
  const archived = (planner.routes.saved || planner.routes.resumed) && !retainedSelection;
  // A fresh road preview says when you would arrive leaving now. The estimate ignores traffic.
  const arrival = route && !transit && !archived && !offlineCopy && !error && !routing ? journeyTime(now + route.durationSeconds * 1000) : undefined;
  const status = action.reason && action.kind !== "search" ? action.reason
    : routing && route ? "Aggiornamento…" : offlineCopy ? "Viaggio salvato · da aggiornare" : error && route ? "Aggiornamento non riuscito · percorso precedente"
      : retainedSelection ? "Selezione da aggiornare"
        : planner.routes.saved ? "Viaggio salvato · da aggiornare" : planner.routes.resumed ? "Percorso da aggiornare"
        : changeEndpoint ? "Scegli un altro punto" : error && !route ? routeFailureHint(planner.routes.failureKind)
        : transit ? (route ? [day, journeyDuration(route.durationSeconds)].filter(Boolean).join(" · ") : "Mezzi pubblici · MATO")
          : arrival ? `Arrivo ${arrival}${steps ? " ›" : ""}` : steps ? "Passaggi ›" : "Anteprima";
  const options = transit && route ? transitSummary(route, planner.routes.plans.length) : "";
  const lines = transit && route && layout.verticalSummary ? transitLines(route, 8) : "";
  const boarding = lines ? route?.legs.find(leg => leg.transitLeg) : undefined;
  const showRefresh = archived && !transit && !!route && !offlineCopy;
  const compactStart = layout.verticalSummary && layout.manualOrigin && !transit && steps && !error;
  const shortOptions = canCompare ? `${planner.routes.plans.length} opzioni` : "Dettagli";
  // At large sizes two options and an alert don't fit beside each other.
  // Keep the alert explicit and the full comparison action in the spoken label.
  const expired = action.kind === "now" || action.kind === "compare";
  const notice = expired ? action.reason : cancelled ? "Corsa cancellata"
    : retainedSelection || archived ? "Da aggiornare" : walkOnly ? "Solo a piedi"
      : error && route ? "Percorso precedente" : undefined;
  const visibleStatus = offlineCopy ? (routing ? "Aggiornamento…" : "Salvato · da aggiornare")
    : error && route && !transit ? "Percorso precedente"
    : showRefresh && !routing && !error ? steps ? "Da aggiornare · Passaggi ›" : "Da aggiornare"
    : layout.verticalSummary && notice ? notice
    : walkOnly && action.kind !== "now" && !retainedSelection ? "Solo a piedi" : status;
  const compareLabel = layout.verticalSummary ? (notice || day ? "" : shortOptions) : options;
  const sheet = useSheet();
  const frame = () => { sheet.request("peek"); camera.frameRoute(); };
  if (originPending || pickingOrigin || !task.origin.ready) {
    return (
      <View testID="route-actions" style={[{ height: layout.footer }, hairlines.top]} className="flex-row items-center justify-between gap-2 bg-surface px-3">
        <View className="min-w-0 flex-1">
          <Button wide icon={layout.verticalSummary ? undefined : "search-outline"} onPress={() => planner.editEndpoint("origin")}>Cerca partenza</Button>
        </View>
        {originPending
          ? <IconButton icon="map-outline" label="Scegli la partenza sulla mappa" onPress={() => planner.pickEndpointOnMap("origin")} />
          : <IconButton icon="locate-outline" label="Usa la mia posizione come partenza" onPress={() => { void locate("origin"); }} />}
        {pickingOrigin && task.origin.ready ? <IconButton icon="close" label="Annulla scelta partenza" onPress={planner.cancelOriginPicking} /> : null}
      </View>
    );
  }
  const separation = error && !route && !routing && !changeEndpoint
    ? directDistanceLabel(task.origin.coordinate, task.destination.coordinate) : undefined;
  return (
    <View testID="route-actions" style={[{ height: layout.footer }, hairlines.top]} className={`justify-center bg-surface px-3 ${layout.stacked ? "gap-1" : "flex-row items-center gap-2"}`}>
      <View className={layout.stacked ? "min-w-0 flex-row items-center gap-1" : "min-w-0 flex-1 flex-row items-center"}>
        {error && !route && !routing ? (
          <View accessible accessibilityLiveRegion="polite" accessibilityLabel={[summary, status, separation].filter(Boolean).join(", ")} className="min-w-0 flex-1 justify-center">
            {separation ? <>
              <Num numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} className="text-sm font-semibold leading-5 text-primary">{separation}</Num>
              <Text numberOfLines={layout.stacked ? 1 : 2} className="text-sm leading-5 text-secondary">
                {routeFailureHint(planner.routes.failureKind, layout.verticalSummary || !layout.stacked)}
              </Text>
            </> : <>
              {layout.verticalSummary ? null : <Text numberOfLines={1} className="text-base font-semibold text-primary">{changeEndpoint ? summary : "Non disponibile"}</Text>}
              <Text numberOfLines={2} className="text-sm leading-5 text-secondary">{status}</Text>
            </>}
          </View>
        ) : <Pressable
          className={layout.stacked && !layout.verticalSummary && !showRefresh ? "min-h-12 min-w-0 flex-1 flex-row items-center justify-between gap-1" : "min-h-12 min-w-0 flex-1 justify-center"}
          accessibilityRole={steps || transit ? "button" : "text"}
          accessibilityLabel={[`${summary}, ${arrival && status.startsWith("Arrivo") ? `arrivo stimato alle ${arrival} senza traffico` : status}`, options].filter(Boolean).join(", ")}
          accessibilityHint={steps ? "Mostra le indicazioni passo per passo" : transit ? "Mostra gli orari e le alternative" : undefined}
          disabled={!steps && !transit}
          onPress={steps ? planner.openSteps : route ? sheet.revealSection : () => sheet.request("full")}
        >
          <View className="min-w-0 shrink flex-row items-center justify-between gap-2">
            <Num numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.78} accessibilityLiveRegion="polite"
              className={`shrink font-semibold text-primary ${layout.verticalSummary ? "text-base" : "text-lg"}`}>{summary}</Num>
            {boarding && lines === boarding.line && lines.length <= 3
              ? <TransitLineBadge line={lines} mode={transitModeFromLeg(boarding.mode)} />
              : lines ? <Text numberOfLines={1} className="shrink text-right text-sm font-bold text-primary">{lines}</Text> : null}
            {compactStart ? <Icon name="list-outline" size={24} color={colors.textPrimary} /> : null}
          </View>
          {compactStart ? null : <View className={layout.verticalSummary ? "flex-row items-center justify-between gap-2" : "shrink"}>
            <Text numberOfLines={layout.stacked && !layout.verticalSummary && !options && !showRefresh ? 2 : 1} className={`shrink text-sm ${expired ? "text-caution" : "text-secondary"} ${layout.stacked && !layout.verticalSummary && !showRefresh ? "text-right" : ""}`}>{visibleStatus}</Text>
            {options ? <Text numberOfLines={1} className="text-right text-sm font-semibold text-primary">{compareLabel} ›</Text> : null}
          </View>}
        </Pressable>}
        {showRefresh ? layout.verticalSummary ? (
          <IconButton icon="refresh-outline" label="Ricalcola percorso" busy={routing} disabled={routing} onPress={planner.routes.refresh} />
        ) : (
          <Button variant="quiet" icon="refresh-outline" accessibilityLabel="Ricalcola percorso" loading={routing} onPress={planner.routes.refresh}>Ricalcola</Button>
        ) : null}
      </View>
      <View className={`flex-row items-center justify-between gap-2 ${layout.stacked ? "min-w-0" : ""}`}>
        {separation ? (
          <Button variant="quiet" icon={layout.stacked && !layout.verticalSummary ? "scan-outline" : undefined} accessibilityLabel="Mostra partenza e destinazione" onPress={frame}>Mappa</Button>
        ) : route || (error && !routing) ? <IconButton icon="scan-outline" label={route ? "Mostra tutto il percorso" : "Mostra partenza e destinazione"} onPress={frame} /> : null}
        <View className="shrink">
          {changeEndpoint ? (
            <Button icon={layout.verticalSummary ? undefined : "map-outline"} onPress={() => planner.pickEndpointOnMap("origin")}>Sposta partenza</Button>
          ) : offlineCopy || (error && !route) ? (
            <Button compact={!!separation && !layout.stacked} icon={separation && (layout.verticalSummary || !layout.stacked) ? undefined : "refresh-outline"} loading={routing} onPress={planner.routes.refresh}>Riprova</Button>
          ) : action.kind === "compare" ? (
            <Button icon="list-outline" accessibilityLabel={action.label} onPress={sheet.revealSection}>
              {layout.verticalSummary ? "Confronta" : action.label}
            </Button>
          ) : action.kind === "now" ? (
            <Button icon="refresh-outline" accessibilityLabel={action.label} loading={action.loading} disabled={!action.enabled} onPress={() => planner.submitTransitTime({ kind: "now" })}>
              {layout.verticalSummary ? "Ricalcola" : action.label}
            </Button>
          ) : archived && !route && !transit ? (
            <Button icon="refresh-outline" loading={routing} onPress={planner.routes.refresh}>Calcola percorso</Button>
          ) : action.kind === "search" ? (
            <Button icon="search-outline" loading={action.loading} disabled={!action.enabled} onPress={planner.routes.refresh}>{action.label}</Button>
          ) : transit && (retainedSelection || walkOnly || cancelled) ? (
            retainedSelection || canCompare ? (
              <Button icon="list-outline" accessibilityLabel="Confronta percorsi" onPress={sheet.revealSection}>
                {layout.verticalSummary ? "Confronta" : "Confronta percorsi"}
              </Button>
            ) : walkOnly ? (
              <Button icon="walk-outline" accessibilityLabel="Percorso a piedi" onPress={() => planner.setMode("walk")}>
                {layout.verticalSummary ? "A piedi" : "Percorso a piedi"}
              </Button>
            ) : <Button icon="refresh-outline" onPress={planner.routes.refresh}>Ricalcola</Button>
          ) : action.kind === "follow" ? (
            <Button icon={layout.verticalSummary ? undefined : "navigate-outline"} loading={action.loading} disabled={!action.enabled} accessibilityHint={action.reason} onPress={follow}>{action.label}</Button>
          ) : action.kind === "start" ? (
            <Button compact={layout.manualOrigin && layout.verticalSummary}
              icon={layout.manualOrigin ? undefined : "navigate-outline"} disabled={!action.enabled} onPress={planner.startGuidance}
              accessibilityLabel={layout.manualOrigin ? "Avvia dalla tua posizione" : action.label}>
              {layout.manualOrigin ? (layout.verticalSummary ? "Avvia da dove sei" : "Avvia dalla tua posizione") : action.label}
            </Button>
          ) : null}
        </View>
      </View>
    </View>
  );
}
