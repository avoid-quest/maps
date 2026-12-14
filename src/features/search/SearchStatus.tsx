import { Pressable, useWindowDimensions, View } from 'react-native';
import { Text } from '../../ui/Text';

/** Reserve the same row for pending lookups, failures and explicit retries.
 * A supplementary connection error should not displace an actionable address. */
export function SearchStatus({ count, paused, error, submit, retry, searching }: {
  count: number; paused: boolean; error: string; submit: () => void; retry: () => void; searching?: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const compact = Math.min(width, 434) - 65 < 205 * fontScale;
  const local = paused || (count > 0 && error && !/limitat|Limite/.test(error));
  const message = local ? count ? compact ? 'Dati locali' : 'Solo risultati locali' : 'Nessun risultato locale'
    : error || (searching ? 'Cerco online…' : `${count} ${count === 1 ? 'risultato' : 'risultati'}`);
  return <View className="min-h-12 flex-row items-center gap-2 px-4">
    <Text accessibilityLiveRegion="polite" className="flex-1 py-1 text-sm leading-5 text-secondary"
      accessibilityLabel={local && error ? 'Solo risultati locali. ' + error : undefined}>{message}</Text>
    {paused || error ? (
      <Pressable accessibilityRole="button" accessibilityLabel={paused ? 'Cerca online' : 'Riprova la ricerca'}
        onPress={paused ? submit : retry} className="min-h-12 justify-center px-1">
        <Text className="text-sm font-semibold text-action">{paused ? 'Cerca online' : 'Riprova'}</Text>
      </Pressable>
    ) : null}
  </View>;
}
