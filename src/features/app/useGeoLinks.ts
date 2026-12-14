import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import { Alert, ToastAndroid } from 'react-native';
import { geoLinks } from '../../platform/geo-links';
import { pointAsPlace } from '../../services/coordinate-query';
import type { NavigationModel } from '../navigation/useNavigation';
import { coordinateText } from '../places/place-sharing';
import type { Places } from '../places/usePlaces';
import type { Search } from '../search/useSearch';
import { geoLink, type GeoLink } from './geo-link';
import { hasPlannerOnStack, searchParent, topTask } from './task-model';
import type { TaskModel } from './useTaskModel';

interface Context {
  appActive: boolean;
  tasks: TaskModel;
  navigation: NavigationModel;
  search: Search;
  places: Places;
}

/** Wait for the native session read. A link can never stop guidance or replace a plan by itself. */
export function useGeoLinks(context: Context) {
  const latest = useRef(context);
  useLayoutEffect(() => { latest.current = context; });
  const pending = useRef<GeoLink | undefined>(undefined);
  const [delivery, resumed] = useReducer(value => value + 1, 0);
  useEffect(() => {
    const subscription = geoLinks?.addListener('onResume', resumed);
    return () => { pending.current = undefined; subscription?.remove(); };
  }, []);
  const { appActive, navigation: { ready, error } } = context;
  useEffect(() => {
    if (!appActive || !geoLinks || (!ready && !error)) return;
    const uri = geoLinks.take();
    if (uri === null) return;
    pending.current = undefined;
    const { tasks, navigation } = latest.current;
    if (!ready || navigation.visible || navigation.busy) {
      ToastAndroid.show('Riapri il collegamento al termine della navigazione.', ToastAndroid.LONG);
      return;
    }
    const link = geoLink(uri);
    if (!link) {
      ToastAndroid.show('Collegamento non valido. Prova con un indirizzo o le coordinate.', ToastAndroid.LONG);
      return;
    }
    const state = tasks.getState();
    pending.current = link;
    const open = () => {
      const current = latest.current;
      if (pending.current !== link || !current.appActive || !current.navigation.ready ||
          current.navigation.visible || current.navigation.busy || tasks.getState() !== state) return;
      pending.current = undefined;
      if ('point' in link) {
        // Retain an ordinary list for Back. A follow-up belongs to the
        // previous place or board, never to an unrelated incoming point.
        if (searchParent(state)) tasks.dispatch({ type: 'openTab', tab: 'browse' });
        else {
          if (state.settings) tasks.dispatch({ type: 'toggleSettings' });
          if (state.details.length) tasks.dispatch({ type: 'closeDetails' });
        }
        current.places.openPlace(pointAsPlace(link.point, 'Coordinate ricevute'));
      } else {
        if (topTask(state).kind !== 'browse') tasks.dispatch({ type: 'openTab', tab: 'browse' });
        current.search.openLocalQuery(link.query, link.center);
      }
    };
    if (topTask(state).kind === 'browse') { open(); return; }
    const title = 'point' in link ? 'Aprire il punto ricevuto?' : 'Aprire una nuova ricerca?';
    const target = 'point' in link ? coordinateText(pointAsPlace(link.point)) : '«' + link.query + '»';
    const message = hasPlannerOnStack(state) ? target + '\nIl percorso aperto verrà chiuso.' : target;
    const cancel = () => { if (pending.current === link) pending.current = undefined; };
    Alert.alert(title, message, [
      { text: 'Annulla', style: 'cancel', onPress: cancel },
      { text: 'Apri', onPress: open },
    ], { cancelable: true, onDismiss: cancel });
  }, [delivery, appActive, ready, error]);
}
