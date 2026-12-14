import { Pressable, Switch, View } from 'react-native';
import { useThemeColors } from '../../theme';
import { switchColors } from '../../ui';
import { Text } from '../../ui/Text';

/** The whole labelled row is one accessible control. Android's unpadded
 * Switch alone has a touch height of just 27 dp on a compact display. */
export function PreferenceSwitch({ label, status, value, disabled, onChange }: {
  label: string; status?: string; value: boolean; disabled: boolean; onChange: (value: boolean) => void;
}) {
  const colors = useThemeColors();
  return <Pressable accessibilityRole="switch" accessibilityLabel={label} accessibilityState={{ checked: value, disabled }}
    accessibilityHint={status} disabled={disabled} onPress={() => onChange(!value)}
    className="min-h-12 flex-row items-center justify-between gap-3">
    <View className="flex-1">
      <Text className="text-base font-semibold text-primary">{label}</Text>
      {status ? <Text className="mt-1 text-sm text-secondary">{status}</Text> : null}
    </View>
    <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Switch accessible={false} focusable={false} value={value} disabled={disabled} {...switchColors(colors, value)} />
    </View>
  </Pressable>;
}
