import { StyleSheet, useWindowDimensions, View } from 'react-native';
import type { TravelMode } from '../../domain/types';
import { useThemeColors } from '../../theme';
import { SegmentedControl, Text } from '../../ui';
import { segmentColors } from '../../ui/control-styles';
import { PressableSurface } from '../../ui/PressableSurface';
import { modeLayout } from './planner-layout';
import { TRAVEL_MODES } from './travel-modes';

const options = TRAVEL_MODES.map(({ id, label, icon }) => ({ value: id, label, icon }));

/** When the icon tabs cannot fit every label, keep all four names on one
 * row and give the longer words more room. No horizontal scrolling needed. */
export function TravelModes({ value, onChange }: { value: TravelMode; onChange: (mode: TravelMode) => void }) {
  const { width, fontScale } = useWindowDimensions();
  const layout = modeLayout(width >= 850 ? 434 : width, fontScale);
  const colors = useThemeColors();
  if (layout === 'icons') {
    return <SegmentedControl accessibilityLabel="Mezzo di trasporto" options={options} value={value} onChange={onChange} />;
  }
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Mezzo di trasporto"
      style={{ backgroundColor: colors.surfaceMuted }} className="-mx-2 flex-row rounded-full p-1">
      {options.map(option => {
        const selected = option.value === value;
        const tone = segmentColors(colors, selected);
        return (
          <PressableSurface key={option.value} accessibilityRole="radio" accessibilityLabel={option.label}
            accessibilityState={{ checked: selected }} onPress={() => onChange(option.value)}
            surfaceStyle={{ backgroundColor: tone.backgroundColor, borderColor: tone.borderColor, borderWidth: StyleSheet.hairlineWidth }}
            rippleColor={`${tone.foreground}24`} className="min-w-12 grow rounded-full" contentClassName="min-h-12 items-center justify-center">
            <Text style={{ color: tone.foreground }} className={`font-semibold ${layout === 'small-labels' ? 'text-xs' : 'text-sm'}`}>{option.label}</Text>
          </PressableSurface>
        );
      })}
    </View>
  );
}
