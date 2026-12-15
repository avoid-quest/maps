import { useWindowDimensions, View } from 'react-native';
import { useThemeColors } from '../../theme';
import { IconButton, useHairlines } from '../../ui';
import { PressableSurface } from '../../ui/PressableSurface';
import { Text } from '../../ui/Text';
import { ORIGIN_LABELS, type PlannerEndpoint, type PlannerTask } from '../app/task-model';
import { endpointText } from './saved-journey';
import { usePlacesContext } from '../places/usePlaces';
import { usePlannerContext } from './usePlanner';

/** Origin and destination as two editable fields, with the swap between them. */
export function PlannerEndpoints({ task, expanded }: { task: PlannerTask; expanded: boolean }) {
  const planner = usePlannerContext();
  const hairlines = useHairlines();
  const colors = useThemeColors();
  const { pinNames } = usePlacesContext();
  const start = endpointText(task.origin.label, task.origin.coordinate, task.origin.place?.id.startsWith('point:'), pinNames);
  const end = endpointText(task.destination.name, task.destination.coordinate, true, pinNames);
  const origin = task.originStep === 'locating' ? 'Cerco la tua posizione…'
    : task.originStep === 'picking' ? (expanded ? 'Scegli la partenza' : 'Tocca la mappa')
      : task.origin.ready ? start : ORIGIN_LABELS.unset;
  const canSwap = task.origin.ready && task.originStep === 'idle';
  return (
    // The two fields are editable controls: a 3:1 outline (WCAG 1.4.11), a hairline between them.
    <View style={{ borderWidth: 1, borderColor: colors.textSecondary }} className="flex-row items-center overflow-hidden rounded-2xl pr-1">
      <View className="min-w-0 flex-1">
        <EndpointField expanded={expanded} endpoint="origin" label="Da" value={origin} pending={!task.origin.ready || task.originStep !== 'idle'} onPress={() => planner.editEndpoint('origin')} />
        <View style={hairlines.top} className="ml-12" />
        <EndpointField expanded={expanded} endpoint="destination" label="A" value={end} pending={false} onPress={() => planner.editEndpoint('destination')} />
      </View>
      {task.origin.ready ? <IconButton icon="swap-vertical" label="Inverti partenza e destinazione" disabled={!canSwap} onPress={planner.swapEndpoints} /> : null}
    </View>
  );
}

function EndpointField({ endpoint, label, value, pending, expanded, onPress }: {
  endpoint: PlannerEndpoint; label: string; value: string; pending: boolean; expanded: boolean; onPress: () => void;
}) {
  const colors = useThemeColors();
  const name = endpoint === 'origin' ? 'Partenza' : 'Destinazione';
  const { width, fontScale } = useWindowDimensions();
  const remaining = Math.min(width, 434) - 158;
  const fixed = pending || value === ORIGIN_LABELS.device || value === ORIGIN_LABELS.initial;
  const compact = !expanded && remaining < 148 * fontScale;
  // An ellipsis in a coordinate drops digits from both numbers. Split only
  // the app's six-decimal pin format and keep the accessible value intact.
  const pin = compact && /^-?\d{1,2}\.\d{6}, -?\d{1,3}\.\d{6}$/.test(value);
  return (
    <PressableSurface rippleColor={`${colors.textPrimary}14`} contentClassName="min-h-12 flex-row items-center" accessibilityRole="button"
      accessibilityLabel={`${name}: ${value}. Cambia ${name.toLowerCase()}`} onPress={onPress}>
      <Text className="w-11 text-center text-sm font-medium text-secondary">{label}</Text>
      <View className={`min-w-0 flex-1 pr-1 ${pin ? '' : 'py-1'}`}>
        {/* Android scales an explicit line-height independently of the font cap.
            Use the digits' natural metrics to keep both lines in one 48 dp row. */}
        {pin ? <Text numberOfLines={2} maxFontSizeMultiplier={1.3} style={{ includeFontPadding: false }}
          className="text-[14px] font-medium text-primary">{value.replace(', ', '\n')}</Text>
          : <Text numberOfLines={expanded ? undefined : 1} ellipsizeMode="middle"
            maxFontSizeMultiplier={compact && fixed ? Math.max(1.3, remaining / 118) : undefined}
            className={`${compact && fixed ? 'text-sm' : 'text-base'} ${pending ? 'text-secondary' : 'font-medium text-primary'}`}>{value}</Text>}
      </View>
    </PressableSurface>
  );
}
