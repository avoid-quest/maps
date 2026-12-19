import { useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Modal, Platform, ScrollView, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { listNames, MAX_LIST_NAME, MAX_PIN_NAME, MAX_PLACE_NOTE, pinName, placeList, placeNote } from '../../services/pin-names';
import { useThemeColors } from '../../theme';
import { Button, Chip, Display, IconButton } from '../../ui';
import { Text, useInputSpacing } from '../../ui/Text';
import { usePlacesContext, type PrivateEdit } from './usePlaces';

export function PinNameButton({ id }: { id: string }) {
  const { pinNames, edit } = usePlacesContext();
  const { fontScale, width } = useWindowDimensions();
  const name = pinNames?.get(id);
  const label = name ? 'Rinomina segnaposto' : 'Dai un nome al segnaposto';
  const open = () => edit({ id, field: 'name' });
  return width < fontScale * 225 ? <IconButton icon="pencil-outline" label={label} onPress={open} />
    : <Button variant="quiet" icon="pencil-outline" accessibilityLabel={label} onPress={open}>
      {name ? 'Rinomina' : 'Dai un nome'}
    </Button>;
}

const FIELDS: Record<PrivateEdit['field'], {
  title: string; compactTitle: string; hint: string; label: string; placeholder: string; limit: number; lines: boolean;
  parse: (value: string) => string | undefined; save: string; remove: string; clear: string; invalid: string; failed: string;
}> = {
  name: {
    title: 'Nome del segnaposto', compactTitle: 'Nome privato', hint: 'Il nome resta sul dispositivo anche quando condividi il punto.',
    label: 'Nome del segnaposto', placeholder: 'Es. Ingresso nord', limit: MAX_PIN_NAME, lines: false, parse: pinName,
    save: 'Salva nome', remove: 'Rimuovi nome', clear: 'Cancella nome', invalid: 'Scegli un altro nome.', failed: 'Nome non salvato. Riprova.',
  },
  note: {
    title: 'Nota privata', compactTitle: 'Nota privata', hint: 'La nota resta sul dispositivo e non viene condivisa con il luogo.',
    label: 'Nota privata', placeholder: 'Es. Citofono 12, chiuso il lunedì', limit: MAX_PLACE_NOTE, lines: true, parse: placeNote,
    save: 'Salva nota', remove: 'Rimuovi nota', clear: 'Cancella nota', invalid: 'Nota non valida o troppo lunga.', failed: 'Nota non salvata. Riprova.',
  },
  list: {
    title: 'Lista', compactTitle: 'Lista', hint: 'Le liste raggruppano i luoghi salvati e restano sul dispositivo.',
    label: 'Nome della lista', placeholder: 'Es. Da provare', limit: MAX_LIST_NAME, lines: false, parse: placeList,
    save: 'Salva lista', remove: 'Togli dalla lista', clear: 'Cancella lista', invalid: 'Scegli un nome più breve.', failed: 'Lista non salvata. Riprova.',
  },
};

/** Mount inside the activity on Android. A native dialog can focus its field
 * before the new window can receive keyboard input, leaving the IME hidden. */
export function PrivateTextEditor({ target, height }: { target: PrivateEdit; height: number }) {
  const { pinNames, notes, renamePin, updateDetails, edit } = usePlacesContext();
  const { id, field } = target;
  const config = FIELDS[field];
  const current = (field === 'name' ? pinNames?.get(id) : notes?.get(id)?.[field]) ?? '';
  const [draft, setDraft] = useState(current);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<TextInput>(null);
  const { scale, width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const spacing = useInputSpacing(scale);
  const colors = useThemeColors();
  const compact = width < 292 * fontScale || height < 258 * fontScale;
  const parsed = config.parse(draft);
  const removing = !!current && !draft.trim();
  const invalid = !!draft.trim() && !parsed;
  const disabled = invalid || (parsed ?? '') === current;
  const lists = field === 'list' && notes ? listNames(notes).filter(name => name !== current).slice(0, 6) : [];
  const close = () => {
    Keyboard.dismiss();
    edit(null);
  };
  const save = async (value = draft) => {
    if (busy || (value === draft && disabled)) return;
    setBusy(true);
    try {
      await (field === 'name' ? renamePin(id, value) : updateDetails(id, { [field]: value.trim() ? value : null }));
      close();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (Keyboard.isVisible()) Keyboard.dismiss();
      else if (!busy) edit(null);
      return true;
    });
    return () => subscription.remove();
  }, [busy, edit]);
  const editor = (
    <View className="absolute inset-0" style={{ backgroundColor: 'rgba(0,0,0,0.45)', paddingTop: insets.top }}>
      <ScrollView style={{ maxHeight: height }} keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 16 }}>
        <View accessibilityViewIsModal className={`w-full max-w-[420px] rounded-3xl bg-surface ${compact ? 'gap-2 p-3' : 'gap-3 p-5'}`}>
          <Display accessibilityRole="header" size={compact ? 17 : 20} className="text-primary">{compact ? config.compactTitle : config.title}</Display>
          {compact ? null : <Text className="text-sm leading-5 text-secondary">{config.hint}</Text>}
          {lists.length ? <View accessibilityLabel="Liste esistenti" className="flex-row flex-wrap gap-2">
            {lists.map(name => <Chip key={name} label={name} onPress={() => { void save(name); }} />)}
          </View> : null}
          <View className={`min-h-12 flex-row rounded-2xl border pl-3 ${config.lines ? 'items-start' : 'items-center'}`} style={{ borderColor: colors.textSecondary }}>
            <TextInput autoFocus ref={input} accessibilityLabel={config.label} editable={!busy} maxLength={config.limit}
              accessibilityHint={config.hint} multiline={config.lines} textAlignVertical={config.lines ? 'top' : 'center'}
              className={`min-w-0 flex-1 font-sans text-base text-primary ${config.lines ? 'min-h-24 py-3' : 'min-h-12'}`} style={spacing}
              placeholder={config.placeholder} placeholderTextColor={colors.textSecondary}
              autoComplete="off" autoCorrect={config.lines} importantForAutofill="no" spellCheck={config.lines}
              selectionColor={colors.action} cursorColor={colors.action} returnKeyType={config.lines ? 'default' : 'done'}
              onChangeText={value => { setFailed(false); setDraft(value); }} value={draft}
              onSubmitEditing={config.lines ? undefined : () => { void save(); }} />
            {draft ? <IconButton icon="close" label={config.clear} disabled={busy}
              onPress={() => { setFailed(false); setDraft(''); input.current?.focus(); }} /> : null}
          </View>
          {invalid || failed ? <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-caution">
            {invalid ? config.invalid : config.failed}
          </Text> : null}
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button compact={compact} disabled={busy} variant="quiet" onPress={close}>Annulla</Button>
            <Button compact={compact} disabled={disabled} loading={busy} onPress={() => { void save(); }}
              accessibilityLabel={removing ? config.remove : config.save}>
              {removing ? config.remove : compact ? 'Salva' : config.save}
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
