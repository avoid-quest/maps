import { useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Modal, Platform, ScrollView, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MAX_PIN_NAME, pinName } from '../../services/pin-names';
import { useThemeColors } from '../../theme';
import { Button, Display, IconButton } from '../../ui';
import { Text, useInputSpacing } from '../../ui/Text';
import { usePlacesContext } from './usePlaces';

export function PinNameButton({ id }: { id: string }) {
  const { pinNames, editPin } = usePlacesContext();
  const { fontScale, width } = useWindowDimensions();
  const name = pinNames?.get(id);
  const label = name ? 'Rinomina segnaposto' : 'Dai un nome al segnaposto';
  const open = () => editPin(id);
  return width < fontScale * 225 ? <IconButton icon="pencil-outline" label={label} onPress={open} />
    : <Button variant="quiet" icon="pencil-outline" accessibilityLabel={label} onPress={open}>
      {name ? 'Rinomina' : 'Dai un nome'}
    </Button>;
}

/** Mount inside the activity on Android. A native dialog can focus its field
 * before the new window can receive keyboard input, leaving the IME hidden. */
export function PinEditor({ id, height }: { id: string; height: number }) {
  const { pinNames, renamePin, editPin } = usePlacesContext();
  const name = pinNames?.get(id) ?? '';
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<TextInput>(null);
  const { scale, width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const spacing = useInputSpacing(scale);
  const colors = useThemeColors();
  const compact = width < 292 * fontScale || height < 258 * fontScale;
  const parsed = pinName(draft);
  const removing = !!name && !draft.trim();
  const invalid = !!draft.trim() && !parsed;
  const disabled = invalid || (parsed ?? '') === name;
  const close = () => {
    Keyboard.dismiss();
    editPin(null);
  };
  const save = async () => {
    if (busy || disabled) return;
    setBusy(true);
    try { await renamePin(id, draft); close(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else if (!busy) editPin(null);
      return true;
    });
    return () => subscription.remove();
  }, [busy, editPin]);
  const editor = (
    <View className="absolute inset-0" style={{ backgroundColor: 'rgba(0,0,0,0.45)', paddingTop: insets.top }}>
      <ScrollView style={{ maxHeight: height }} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 16 }}>
        <View accessibilityViewIsModal className={`w-full max-w-[420px] rounded-3xl bg-surface ${compact ? 'gap-2 p-3' : 'gap-3 p-5'}`}>
          <Display accessibilityRole="header" size={compact ? 17 : 20} className="text-primary">{compact ? 'Nome privato' : 'Nome del segnaposto'}</Display>
          {compact ? null : <Text className="text-sm leading-5 text-secondary">Il nome resta sul dispositivo anche quando condividi il punto.</Text>}
          <View className="min-h-12 flex-row items-center rounded-2xl border pl-3" style={{ borderColor: colors.textSecondary }}>
            <TextInput autoFocus ref={input} accessibilityLabel="Nome del segnaposto" editable={!busy} maxLength={MAX_PIN_NAME}
              accessibilityHint="Il nome resta sul dispositivo anche quando condividi il punto"
              className="min-h-12 min-w-0 flex-1 font-sans text-base text-primary" style={spacing}
              placeholder="Es. Ingresso nord" placeholderTextColor={colors.textSecondary}
              autoComplete="off" autoCorrect={false} importantForAutofill="no" spellCheck={false}
              selectionColor={colors.action} cursorColor={colors.action} returnKeyType="done"
              onChangeText={value => { setFailed(false); setDraft(value); }} value={draft}
              onSubmitEditing={() => { void save(); }} />
            {draft ? <IconButton icon="close" label="Cancella nome" disabled={busy}
              onPress={() => { setFailed(false); setDraft(''); input.current?.focus(); }} /> : null}
          </View>
          {invalid || failed ? <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-caution">
            {invalid ? 'Scegli un altro nome.' : 'Nome non salvato. Riprova.'}
          </Text> : null}
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button compact={compact} disabled={busy} variant="quiet" onPress={close}>Annulla</Button>
            <Button compact={compact} disabled={disabled} loading={busy} onPress={() => { void save(); }}
              accessibilityLabel={removing ? 'Rimuovi nome' : 'Salva nome'}>
              {removing ? 'Rimuovi nome' : compact ? 'Salva' : 'Salva nome'}
            </Button>
          </View>
        </View>
      </ScrollView>
    </View>
  );
  return Platform.OS === 'web' ? <Modal visible transparent onRequestClose={() => { if (!busy) close(); }}>
    {editor}
  </Modal> : editor;
}
