import { useSyncExternalStore } from 'react';
import { View } from 'react-native';
import { normalize } from '../../services/geo';
import { historyKey, searchHistory, type HistoryEntry } from '../../services/search-history';
import { stopTitle } from '../../services/transit-search';
import { IconButton, ListRow, Notice, useHairlines, type IconName } from '../../ui';
import { distanceFrom, type DistanceReference } from '../map/distance-reference';
import { placeCategoryLabel } from '../places/category-label';
import { placeIcon } from '../places/PlaceRow';

export function useHistory() {
  return useSyncExternalStore(searchHistory.subscribe, searchHistory.getSnapshot, searchHistory.getSnapshot);
}

export function HistoryWriteError() {
  return <Notice tone="danger" text="Modifica alla cronologia non salvata. Alla riapertura potresti ritrovare i dati precedenti."
    action="Riprova" onAction={() => { void searchHistory.retry(); }} />;
}

export function historyTitle(entry: HistoryEntry) {
  return entry.kind === 'query' ? entry.text : entry.kind === 'stop' ? stopTitle(entry.stop) : entry.place.name;
}

function describe(entry: HistoryEntry): { icon: IconName; subtitle?: string; spoken: string } {
  switch (entry.kind) {
    case 'query': return { icon: 'search-outline', spoken: 'Ricerca recente' };
    case 'stop': {
      const lines = entry.stop.lines.slice(0, 6).join(', ');
      return { icon: 'bus-outline', subtitle: [`Fermata ${entry.stop.code}`, lines].filter(Boolean).join(' · '), spoken: 'Fermata recente' };
    }
    case 'route': return { icon: 'navigate-outline', subtitle: ['Indicazioni', entry.place.address].filter(Boolean).join(' · '), spoken: 'Percorso recente' };
    case 'place': {
      const category = placeCategoryLabel(entry.place.category);
      const address = entry.place.address && entry.place.address !== entry.place.name ? entry.place.address : '';
      return { icon: placeIcon(entry.place), subtitle: [category, address].filter(Boolean).join(' · '), spoken: 'Luogo recente' };
    }
  }
}

/** Entries whose title or text continues what is being typed, leaving out rows the results already show. */
export function historyMatches(entries: readonly HistoryEntry[], text: string, shown: ReadonlySet<string>, limit = 3) {
  const typed = normalize(text);
  if (!typed) return [];
  return entries.filter(entry => {
    const title = normalize(historyTitle(entry));
    if (title === typed || shown.has(historyKey(entry))) return false;
    return (' ' + title).includes(' ' + typed);
  }).slice(0, limit);
}

/** History rows reopen what they were. Each has its own delete action beside it. */
export function HistoryRows({ entries, reference, onChoose }: {
  entries: readonly HistoryEntry[]; reference: DistanceReference; onChoose: (entry: HistoryEntry) => void;
}) {
  const hairlines = useHairlines();
  return <>
    {entries.map(entry => {
      const key = historyKey(entry);
      const title = historyTitle(entry);
      const { icon, subtitle, spoken } = describe(entry);
      const distance = entry.kind === 'query' ? null : distanceFrom(reference, entry.kind === 'stop' ? entry.stop.coordinate : entry.place.coordinate);
      return <View key={key} style={hairlines.bottom} className="flex-row items-center pr-1">
        <View className="min-w-0 flex-1">
          <ListRow title={title} subtitle={subtitle} icon={icon} kind="none" divider={false}
            meta={distance?.value} metaNote={distance?.note ?? undefined}
            accessibilityLabel={[spoken, title, subtitle, distance?.spoken].filter(Boolean).join(', ')} onPress={() => onChoose(entry)} />
        </View>
        <IconButton label={`Rimuovi ${title} dalla cronologia`} icon="close" onPress={() => { void searchHistory.remove(key); }} />
      </View>;
    })}
  </>;
}
