import { Pressable, View } from 'react-native';
import type { RouteStep } from '../../domain/types';
import { useThemeColors } from '../../theme';
import { IconButton, Num, SheetFlatList, SheetScrollView, Text, useHairlines } from '../../ui';
import { formatDistance } from '../../ui/format';
import { maneuverGlyph } from '../navigation/maneuver-presentation';
import { ManeuverGlyphImage } from '../navigation/ManeuverGlyphImage';
import { usePlannerContext } from './usePlanner';

function Instruction({ step }: { step: RouteStep }) {
  const colors = useThemeColors();
  const glyph = maneuverGlyph(step.maneuver);
  return (
    <View className="min-h-16 flex-row items-center gap-3 px-4 py-3">
      <ManeuverGlyphImage glyph={glyph} color={colors.textPrimary} size={26} />
      <Text className="flex-1 text-base leading-6 text-primary">{step.instruction}</Text>
      {step.distanceMeters > 0 ? <Num className="text-sm text-secondary">{formatDistance(step.distanceMeters)}</Num> : null}
    </View>
  );
}

/** The list stays virtualized on long trips. The one-step view keeps the actual junction visible. */
export function RoadSteps({ index }: { index?: number }) {
  const { steps, inspectStep } = usePlannerContext();
  const hairlines = useHairlines();
  if (index === undefined) {
    return (
      <SheetFlatList
        data={steps}
        keyExtractor={(_, position) => String(position)}
        renderItem={({ item, index: position }) => (
          <Pressable
            style={hairlines.bottom}
            accessibilityRole={item.coordinate ? 'button' : 'text'}
            accessibilityHint={item.coordinate ? 'Mostra questo punto sulla mappa' : undefined}
            disabled={!item.coordinate}
            onPress={() => inspectStep(position)}
          >
            <Instruction step={item} />
          </Pressable>
        )}
      />
    );
  }
  const step = steps[index];
  if (!step) return null;
  return (
    <SheetScrollView>
      <View accessibilityLiveRegion="polite">
        <Instruction step={step} />
      </View>
      <View className="flex-row items-center justify-between px-3">
        <IconButton icon="chevron-back" label="Passaggio precedente" disabled={!steps[index - 1]?.coordinate} onPress={() => inspectStep(index - 1)} />
        <Num accessibilityLiveRegion="polite" className="text-base text-secondary">{index + 1} di {steps.length}</Num>
        <IconButton icon="chevron-forward" label="Passaggio successivo" disabled={!steps[index + 1]?.coordinate} onPress={() => inspectStep(index + 1)} />
      </View>
    </SheetScrollView>
  );
}
