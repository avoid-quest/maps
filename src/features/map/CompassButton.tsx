import { useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';
import { useThemeColors } from '../../theme';
import { floatingControlColors } from '../../ui/control-styles';
import { PressableSurface } from '../../ui/PressableSurface';
import type { MapCompass } from './map-compass';

/** North is red. At zero bearing the same button can still flatten a tilted view. */
export function CompassButton({ compass }: { compass: MapCompass }) {
  const angle = useSyncExternalStore(compass.subscribe, compass.read, compass.read);
  const colors = useThemeColors();
  if (angle === null) return null;
  return (
    <PressableSurface
      className="mr-2 h-12 w-12 rounded-full"
      surfaceStyle={{ ...floatingControlColors(colors, false), borderWidth: StyleSheet.hairlineWidth }}
      contentClassName="flex-1 items-center justify-center"
      accessibilityRole="button"
      accessibilityLabel="Orienta a nord e raddrizza la mappa"
      onPress={compass.reset}
      rippleColor={`${colors.textPrimary}1F`}
    >
      <View pointerEvents="none" style={{ transform: [{ rotate: `${angle}deg` }] }}>
        <View style={[styles.needle, { borderBottomWidth: 14, borderBottomColor: colors.danger }]} />
        <View style={[styles.needle, { borderTopWidth: 14, borderTopColor: colors.textSecondary }]} />
      </View>
    </PressableSurface>
  );
}

const styles = StyleSheet.create({
  needle: { width: 0, height: 0, borderLeftWidth: 6, borderRightWidth: 6, borderLeftColor: 'transparent', borderRightColor: 'transparent' },
});
