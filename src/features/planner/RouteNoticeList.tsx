import { useMemo, useSyncExternalStore } from "react";
import { View } from "react-native";
import type { RoutePlan, TravelMode } from "../../domain/types";
import { layerPreferences } from "../../services/layer-preferences";
import { routeNotices } from "../../services/route-notices";
import { dataUpdates } from "../../services/data-updates";
import { gateData, watchData } from "../../services/surveillance";
import { Notice } from "../../ui";
import { routeNoticeLines } from "./route-notice-text";

const selectDataRevision = () => dataUpdates.getSnapshot().revision;

/**
 * What the bundled OpenStreetMap extract knows along the planned road route, computed on the
 * device: nothing is sent for it. The geometry is checked once per route; a zone's state follows
 * the clock. A line can switch on the layer that shows what it describes.
 */
export function RouteNoticeList({ route, mode, now }: { route: RoutePlan; mode: Exclude<TravelMode, "transit">; now: number }) {
  const snapshot = useSyncExternalStore(layerPreferences.subscribe, layerPreferences.getSnapshot, layerPreferences.getSnapshot);
  const revision = useSyncExternalStore(dataUpdates.subscribe, selectDataRevision, selectDataRevision);
  const found = useMemo(() => {
    try { return routeNotices(route.geometry, watchData(), gateData().gates); } catch { return null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` stands for the copies read inside.
  }, [route.geometry, revision]);
  const lines = useMemo(() => found ? routeNoticeLines(found, mode, new Date(now)) : [], [found, mode, now]);
  if (!lines.length) return null;
  return (
    <View className="gap-2">
      {lines.map(line => (
        <Notice key={line.layer + line.text} tone={line.tone} text={line.text}
          {...(snapshot.ready && !snapshot.layers[line.layer]
            ? { action: "Mostra sulla mappa", onAction: () => { void layerPreferences.setLayer(line.layer, true); } } : {})} />
      ))}
    </View>
  );
}
