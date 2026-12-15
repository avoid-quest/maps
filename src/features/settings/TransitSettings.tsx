import { useState } from 'react';
import { transitCache } from '../../services/transit-cache';
import { ListRow } from '../../ui';
import { Text } from '../../ui/Text';

/** Trasporti: the last MATO answers kept for offline viewing, and a way to remove them. */
export function TransitSettings() {
  const [cleared, setCleared] = useState<boolean | null>(null);
  return <>
    <ListRow title="Cancella partenze memorizzate" subtitle="Fermate e partenze recenti, tenute al massimo 6 ore per l’uso offline" icon="trash-outline" kind="none"
      onPress={() => { void transitCache.clear().then(() => true, () => false).then(setCleared); }} />
    {cleared !== null ? <Text accessibilityLiveRegion="polite" className={`px-4 pt-2 text-sm ${cleared ? 'text-success' : 'text-danger'}`}>
      {cleared ? 'Partenze memorizzate cancellate.' : 'Cancellazione non riuscita. Riprova.'}
    </Text> : null}
  </>;
}
