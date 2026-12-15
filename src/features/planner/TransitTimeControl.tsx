import { useLayoutEffect, useRef, useState } from 'react';
import { useSheet } from '../app/sheet';
import { StyleSheet, View } from 'react-native';
import type { TransitTime } from '../../domain/types';
import { useThemeColors } from '../../theme';
import { Chip, Icon, Notice, SegmentedControl } from '../../ui';
import { chipColors } from '../../ui/control-styles';
import { PressableSurface } from '../../ui/PressableSurface';
import { Text } from '../../ui/Text';
import { openCivilPicker } from './civil-picker';
import { pickedCivil, pickerValue, romeDayLabel, timeChipLabel, timeDirection, withCivilChange, withDirection, type TimeDirection } from './transit-time-control';

const directions: { value: TimeDirection; label: string }[] = [{ value: 'depart', label: 'Partenza' }, { value: 'arrive', label: 'Arrivo' }];

/**
 * One chip naming the journey time ("Partenza adesso"). It opens Partenza/Arrivo and Android's own
 * date and time dialogs, read in Europe/Rome. The first request waits for both endpoints.
 */
export function TransitTimeControl({ value, onChange, selectingOrigin, onOpen }: {
  value: TransitTime; onChange: (value: TransitTime) => void; selectingOrigin: boolean; onOpen: () => void;
}) {
  const sheet = useSheet();
  const colors = chipColors(useThemeColors(), false);
  const [open, setOpen] = useState(false);
  const generation = useRef(0);
  const [error, setError] = useState('');
  const expanded = sheet.requested === 'full';
  // Back and dragging can collapse the planner without tapping the time chip.
  // Close the hidden form and discard late dialog results without changing the selected time.
  useLayoutEffect(() => {
    if (!expanded) { setOpen(false); setError(''); }
  }, [expanded]);
  useLayoutEffect(() => () => { generation.current++; }, [open, value]);
  const now = new Date();
  const label = timeChipLabel(value, now);
  const civil = value.kind === 'now' ? pickedCivil(now) : { date: value.date, time: value.time.slice(0, 5) };
  function apply(next: () => TransitTime) {
    try { onChange(next()); setError(''); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Controlla data e orario.'); }
  }
  function done() {
    setOpen(false);
    if (selectingOrigin) sheet.collapse();
  }
  async function pick(mode: 'date' | 'time', direction = timeDirection(value)) {
    const attempt = ++generation.current;
    const chosen = await openCivilPicker(mode, pickerValue(value, new Date()));
    if (attempt !== generation.current) return;
    // Validated as chosen: a nonexistent or ambiguous DST minute shows an error and keeps the current time.
    if (chosen) apply(() => {
      const next = withCivilChange(value, chosen, direction, new Date());
      if (mode === 'time') done();
      return next;
    });
  }
  return (
    <View className="gap-3">
      <PressableSurface accessibilityRole="button" accessibilityState={{ expanded: open }}
        accessibilityLabel={`${label}, ora italiana. ${open ? 'Chiudi' : 'Cambia'} orario`}
        surfaceStyle={{ borderColor: colors.borderColor, borderWidth: StyleSheet.hairlineWidth }}
        className="max-w-full self-start rounded-3xl" contentClassName="min-h-12 flex-row items-center gap-2 px-4 py-1"
        rippleColor={`${colors.foreground}26`}
        onPress={() => {
          if (open) done();
          else { onOpen(); sheet.request('full'); setOpen(true); }
        }}>
        <Icon name="time-outline" size={18} color={colors.foreground} />
        <Text className="shrink text-sm font-medium text-primary">{label}</Text>
      </PressableSurface>
      {open ? (
        <View className="gap-3">
          <SegmentedControl accessibilityLabel="Partenza o arrivo" options={directions} value={timeDirection(value)}
            onChange={direction => {
              if (value.kind === 'now' && direction === 'arrive') void pick('time', direction);
              else if (direction !== timeDirection(value)) apply(() => withDirection(value, direction, new Date()));
            }} />
          <View className="flex-row flex-wrap gap-2">
            <Chip label="Adesso" selected={value.kind === 'now'} onPress={() => { done(); apply(() => ({ kind: 'now' })); }} />
            <Chip icon="calendar-outline" label={romeDayLabel(civil.date, now)} accessibilityLabel={`Data: ${romeDayLabel(civil.date, now)}. Scegli la data`} onPress={() => { void pick('date'); }} />
            <Chip icon="time-outline" label={civil.time} accessibilityLabel={`Ora: ${civil.time}. Scegli l’ora`} onPress={() => { void pick('time'); }} />
          </View>
          <Text className="text-sm leading-5 text-secondary">Ora italiana</Text>
          {error ? <Notice tone="danger" text={error} /> : null}
        </View>
      ) : null}
    </View>
  );
}
