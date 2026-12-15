import { useEffect, useMemo, useState } from 'react';
import type { Place } from '../../domain/types';
import { disputedPin } from '../../services/branch-review';
import { indexReady, prepareIndex } from '../../services/place-index';
import { reviewSavedContacts } from '../../services/saved-contacts';

/** The list and the map never wait for the catalogue. A reopened detail can
 * share search's existing background preparation without displaying stale actions. */
export function useReviewedPlace(place: Place) {
  const [index, setIndex] = useState(() => indexReady() ? 'ready' : 'loading');
  const checkCatalog = !!place.savedSnapshot && !disputedPin(place);
  useEffect(() => {
    if (!checkCatalog || index !== 'loading') return;
    let active = true;
    void prepareIndex().then(
      () => { if (active) setIndex('ready'); },
      () => { if (active) setIndex('failed'); },
    );
    return () => { active = false; };
  }, [index, checkCatalog]);
  return useMemo(() => {
    const { details, unavailable } = reviewSavedContacts(place, index === 'ready');
    const message = unavailable ? checkCatalog && index === 'loading' ? 'Controllo contatti e orari nei dati locali…'
      : 'Non posso confermare i contatti e gli orari di questa sede.'
      : details.conflictingContacts ? 'Alcuni contatti non sono mostrati perché le fonti non concordano.' : undefined;
    return { details, message };
  }, [place, index, checkCatalog]);
}
