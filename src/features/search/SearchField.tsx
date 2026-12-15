import { Pressable, TextInput, useWindowDimensions, View } from "react-native";
import { useThemeColors } from "../../theme";
import { Icon, IconButton, useHairlines } from "../../ui";
import { useInputSpacing } from "../../ui/Text";
import { searchParent } from "../app/task-model";
import { useShellActions } from "../app/useShellActions";
import { useTaskState } from "../app/useTaskModel";
import { categoryTitle } from "./categories";
import { useSearchContext } from "./useSearch";

export function SearchField({ begin, end }: { begin(): void; end(): void }) {
  const colors = useThemeColors();
  const hairlines = useHairlines();
  const search = useSearchContext();
  const tasks = useTaskState();
  const category = categoryTitle(search.category);
  const { width, fontScale, scale } = useWindowDimensions();
  const spacing = useInputSpacing(scale);
  // Keep the 48 dp clear action. At large text sizes, reclaim the field's
  // padding so a category such as “Caffè e bar” still fits beside it.
  const compact = width - 200 < 84 * fontScale;
  const room = (width - (compact ? 128 : 152)) / fontScale;
  const placeholder = room >= 204 ? "Luogo, indirizzo o fermata" : room >= 145 ? "Cerca sulla mappa" : "Cerca";
  const { closeTopTask } = useShellActions();
  return (
    <View style={hairlines.floating} className={`min-h-12 min-w-0 flex-1 flex-row items-center rounded-full ${compact ? "px-0" : "px-1"}`}>
      {tasks.root.kind === "search" ? <IconButton icon="arrow-back" label={searchParent(tasks) ? "Indietro" : "Chiudi ricerca"} onPress={closeTopTask} /> :
        <Pressable accessible={false} onPress={() => search.inputRef.current?.focus()} className="h-12 w-12 items-center justify-center">
          <Icon name="search-outline" color={colors.textSecondary} size={21} />
        </Pressable>}
      <TextInput
        style={spacing}
        ref={search.inputRef}
        onLayout={search.inputLaidOut}
        onFocus={() => { begin(); search.focus(); }}
        onPressIn={() => { if (search.inputRef.current?.isFocused()) begin(); }}
        onBlur={end}
        accessibilityLabel={category ? `Categoria selezionata, ${category}. Cerca un altro luogo` : "Cerca luoghi, indirizzi, attività o fermate"}
        className={`min-h-12 min-w-0 flex-1 font-sans text-primary ${compact ? "px-0" : "px-2"} ${compact && category ? "text-sm" : "text-base"}`}
        placeholder={category ?? placeholder}
        placeholderTextColor={colors.textSecondary}
        selectionColor={colors.action}
        cursorColor={colors.action}
        value={search.query}
        returnKeyType="search"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        onChangeText={search.changeQuery}
        onSubmitEditing={({ nativeEvent }) => { end(); search.submit(nativeEvent.text); }}
      />
      {search.query || search.category ? <IconButton icon="close" label="Cancella ricerca" onPress={search.clearQuery} /> : null}
    </View>
  );
}
