import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Coordinate, Place, SearchPolicy } from '../../domain/types';
import { preloadPack } from '../../services/data-packs';
import { normalize } from '../../services/geo';
import type { PinNames } from '../../services/pin-names';
import { indexReady, prepareIndex, resolveSearchName } from '../../services/place-index';
import { planQuery, preparePlaceSearch } from '../../services/search';
import { possibleStoreName, STREET } from '../../services/search-language';
import { searchPreferences } from '../../services/search-preferences';
import { EMPTY_TRANSIT_SEARCH, stopTitle } from '../../services/transit-search';
import type { DeviceLocation } from '../map/useDeviceLocation';
import { createPlaceRequests, type PlaceResponse } from './place-requests';
import { includeSavedPlaces } from './saved-matches';
import { namedPins, withNamedPins } from './named-pins';
import { withBoardingPoints } from './search-rows';
import { useTransitLookup } from './useTransitLookup';

/** Shared by the main field and the route endpoint editor. Both use the same local-only guard. */
export function usePlaceResults(text: string, mapCenter: Coordinate, active: boolean, saved: readonly Place[], category = '', location?: DeviceLocation, resumed = false, pinNames?: PinNames | null) {
  const preference = useSyncExternalStore(searchPreferences.subscribe, searchPreferences.getSnapshot, searchPreferences.getSnapshot);
  const policy: SearchPolicy = preference.ready && preference.preferenceKnown ? preference.policy : 'local-only';
  const [index, setIndex] = useState<'ready' | 'loading' | 'failed'>(() => indexReady() ? 'ready' : 'loading');
  useEffect(() => {
    if (index !== 'loading') return;
    let mounted = true;
    void prepareIndex().then(
      () => { if (mounted) setIndex('ready'); },
      () => { if (mounted) setIndex('failed'); },
    );
    return () => { mounted = false; };
  }, [index]);

  const term = text || category;
  const plan = useMemo(() => {
    const parsed = planQuery(term);
    // Named facilities use the current search centre for distances. Do
    // not load an index synchronously while the first search is opening.
    return index === 'ready' ? resolveSearchName(parsed) : parsed;
  }, [term, index]);
  // Keep the map's explicit bias independent. Never write a GPS fix back into the camera or
  // reuse it in a subsequent remote lookup, even when the new query differs by one character.
  const area = plan.categoryTerms.length ? plan.locality?.locality : undefined;
  const device = plan.nearMe && location?.usableForDistances ? location.coordinate : null;
  const center = area?.coordinate ?? device ?? mapCenter;
  const fallback = plan.nearMe && !area && !device;
  const requestedName = plan.nearbyName ?? text;
  const pins = useMemo(() => namedPins(requestedName, pinNames), [requestedName, pinNames]);
  // Renaming or deleting a pin from detail cannot release the old search
  // to the online provider when Back uncovers it.
  const keptLocal = useRef('');
  const personal = pins.local || (!!text && keptLocal.current === text);
  useLayoutEffect(() => {
    if (pinNames !== null) keptLocal.current = personal ? text : '';
  }, [text, personal, pinNames]);
  // Categories stay on the device, including in a town outside the bundled data.
  // Searches that stay on the device whatever the preference says.
  const deviceOnly = area || plan.nearMe || plan.nearbyName !== undefined || personal;
  const searchPolicy = deviceOnly ? 'local-only' : policy;
  const { latitude, longitude } = center;
  const needsIndex = plan.normalized.length >= 2 && !plan.onlyTransit && !plan.onlyRail;
  // Do not rank thousands of “Vi” or “Torino P” candidates in the keystroke
  // handler. Never keep a previous result actionable under the new text.
  const [acceptedText, setAcceptedText] = useState('');
  const pendingSubmit = useRef<string | null>(null);
  const typing = needsIndex && !plan.categoryTerms.length && acceptedText !== term;
  useEffect(() => {
    if (!active || !typing) return;
    // Decompress the 7 MB house-number pack off the JS thread during the typing pause once a street + digit appears.
    if (plan.street >= 0 && /\d/.test(text)) void preloadPack('osm-civics');
    const timer = setTimeout(() => setAcceptedText(term), 130);
    return () => clearTimeout(timer);
  }, [term, active, typing, plan.street, text]);
  // Which text, if any, looks for a stop code, a line or stop names.
  const transitQuery = useMemo((): { text: string; center?: Coordinate; radius?: number } | null => {
    // "bar" shouldn't add stops named Barolo and "Via Roma" isn't a request for a stop.
    // A restored search waits for the user before asking MATO for a line again.
    if (!active || resumed || typing || !text || (deviceOnly && !plan.onlyTransit) || plan.pin || plan.onlyRail || plan.cityCenter ||
        (!plan.onlyTransit && (plan.categoryTerms.length || plan.street === 0 || STREET.has(plan.normalized)))) return null;
    if (plan.nearbyName !== undefined) {
      // Nearby business names must not pull in a remote boarding point.
      // A public stop code is still useful if its platform is nearby.
      if (/^\d{3,6}$/.test(plan.nearbyName)) return { text: 'fermata ' + plan.nearbyName + ' in zona' };
      if (!plan.onlyTransit || !plan.normalized.includes(' ')) return null;
    }
    if (plan.namedDistrict && plan.locality) {
      // “Parella Torino” must not offer stops in the municipality of
      // Parella, 40 km away. Explicit stop or line queries remain separate.
      const { coordinate, radiusMeters } = plan.locality.locality;
      return { text: plan.namedDistrict, center: coordinate, radius: radiusMeters };
    }
    return { text };
  }, [text, plan, typing, active, resumed, deviceOnly]);
  // Stop names are looked for around the map's own centre; a device fix ranks and limits them.
  const foundTransit = useTransitLookup(transitQuery?.text ?? null, transitQuery?.center ?? { latitude, longitude },
    { mapCenter: transitQuery?.center ?? mapCenter, radiusMeters: transitQuery?.radius });
  const storePending = possibleStoreName(plan) && index !== 'ready';
  const waiting = index !== 'ready' && (needsIndex || (storePending && !foundTransit.line && !foundTransit.code));
  const prepared = useMemo(() => preparePlaceSearch(waiting || typing || storePending ? '' : term, { latitude, longitude }, searchPolicy),
    [typing, waiting, storePending, term, latitude, longitude, searchPolicy]);
  // “Stop Pizza” is a pizzeria. A distant stop mentioning pizza in its
  // address cannot displace it. “Fermata Carducci” actually names both.
  const transit = plan.onlyTransit && prepared.local.places.length && !foundTransit.line && !foundTransit.code &&
    !foundTransit.named.some(stop => normalize(stopTitle(stop)).replace(/ cap$/, '') === plan.tokens.slice(1).join(' '))
    ? EMPTY_TRANSIT_SEARCH : foundTransit;
  const unavailable = transit === foundTransit ? foundTransit.unavailable : undefined;
  const [response, setResponse] = useState<PlaceResponse>();
  const [requests] = useState(() => createPlaceRequests(setResponse));
  useLayoutEffect(() => {
    if (!active || pendingSubmit.current !== term) pendingSubmit.current = null;
    if (active && !typing && !waiting && !resumed) {
      requests.request(prepared);
      if (pendingSubmit.current === term && preference.ready) {
        pendingSubmit.current = null;
        requests.submit(prepared);
      }
    }
    return requests.suspend;
  }, [active, requests, prepared, typing, waiting, term, preference.ready, resumed]);
  // Withdraw pending work synchronously on opt-out, before React's effect cleanup.
  useLayoutEffect(() => searchPreferences.subscribe(() => {
    const current = searchPreferences.getSnapshot();
    if (!current.ready || !current.preferenceKnown || current.policy !== policy) requests.suspend();
  }), [requests, policy]);

  const current = !resumed && response?.search === prepared ? response : undefined;
  const source = current?.result ?? prepared.local;
  const awaitingLocal = typing || (waiting && index === 'loading');
  const result = useMemo(() => {
    // A previous snapshot might still advertise a disputed phone number. Wait
    // for the local catalogue before making that row a selectable result.
    const candidates = awaitingLocal ? [] : saved;
    const listed = includeSavedPlaces(withBoardingPoints(source, transit), candidates, plan, { latitude, longitude });
    const shown = plan.pin ? listed : withNamedPins(listed, pins.ids, candidates, { latitude, longitude });
    const warnings = [
      ...(fallback ? ['Posizione non disponibile. Cerco dal centro della mappa.'] : []),
      ...(unavailable === 'offline' ? ['Serve una connessione per cercare le linee.']
        : unavailable ? ['Linee non disponibili da MATO. Riprova più tardi.'] : []),
    ];
    return warnings.length ? { ...shown, warnings: [...warnings, ...shown.warnings] } : shown;
  }, [source, saved, plan, latitude, longitude, transit, fallback, awaitingLocal, pins, unavailable]);
  const searching = active && (awaitingLocal || foundTransit.pending || (needsIndex && !preference.ready)
    || (!resumed && !!prepared.online && (!current || current.refreshing)));
  const { retry: retryTransit } = foundTransit;
  const retry = useCallback(() => {
    if (!active) return;
    retryTransit();
    if (waiting && index === 'failed') setIndex('loading');
    else if (!resumed) requests.request(prepared, true);
  }, [active, requests, prepared, waiting, index, resumed, retryTransit]);
  // The pending submit effect re-runs if preparation or the policy finishes loading.
  const submit = useCallback(() => {
    if (typing || waiting || !preference.ready) {
      pendingSubmit.current = term;
      if (typing) setAcceptedText(term);
    } else requests.submit(prepared);
  }, [requests, prepared, preference.ready, term, typing, waiting]);
  return {
    center, areaQuery: plan.areaQuery, result, transit, policy, searching, typing: active && awaitingLocal,
    onlineLookup: !!prepared.online, onlinePaused: resumed && !!prepared.online,
    localLeader: !waiting && !typing && prepared.local.places[0]?.id === result.places[0]?.id ? prepared.local.places[0] : undefined,
    error: waiting && index === 'failed' ? 'Dati locali non disponibili.' : current?.error ?? '',
    submit, suspend: requests.suspend, retry,
  };
}
