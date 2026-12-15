import { View } from "react-native";
import type { Stop } from "../../domain/types";
import { useThemeColors } from "../../theme";
import { Icon, Num, Text, TransitLineBadge, useHairlines } from "../../ui";
import { PressableSurface } from "../../ui/PressableSurface";
import { distanceFrom, type DistanceReference } from "../map/distance-reference";
import { stopDescription } from "./stop-labels";

/** Keep the distance beside the title so long directions have the full width of the row. */
export function StopRow({ stop, line, reference, onPress }: { stop: Stop; line?: string; reference: DistanceReference; onPress: () => void }) {
  const colors = useThemeColors();
  const hairlines = useHairlines();
  const distance = distanceFrom(reference, stop.coordinate);
  const { title, subtitle, detail, mode } = stopDescription(stop, line);
  return (
    <PressableSurface
      surfaceStyle={hairlines.bottom}
      contentClassName="min-h-14 gap-0.5 px-4 py-3"
      rippleColor={`${colors.textPrimary}14`}
      accessibilityRole="button"
      accessibilityLabel={[line && `Linea ${line}`, title, subtitle, detail?.replace("→", "verso"), distance.spoken].filter(Boolean).join(", ")}
      onPress={onPress}
    >
      <View className="flex-row flex-wrap items-center gap-x-2">
        <View className="min-w-32 flex-1 flex-row items-center gap-2">
          {line ? <TransitLineBadge line={line} mode={mode} />
            : <Icon name={mode === "metro" ? "subway-outline" : mode === "tram" ? "train-outline" : "bus-outline"} size={20} color={colors.textSecondary} />}
          <Text className="min-w-0 flex-1 text-base font-medium leading-6 text-primary">{title}</Text>
        </View>
        <View className="ml-auto flex-row items-center gap-2">
          <View className="items-end">
            <Num className="text-base text-primary">{distance.value}</Num>
            {distance.note ? <Text className="text-xs text-secondary">{distance.note}</Text> : null}
          </View>
          <Icon name="chevron-forward" size={18} color={colors.textSecondary} />
        </View>
      </View>
      <Text className="text-sm leading-5 text-secondary">{subtitle}</Text>
      {detail ? <Text className="text-sm leading-5 text-primary">{detail}</Text> : null}
    </PressableSurface>
  );
}
