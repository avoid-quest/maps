import AsyncStorage from '@react-native-async-storage/async-storage';
import { diagnostics } from './diagnostics';
import { createFavoritesStore } from './favorites-store';

export const { loadSavedPlaces, savePlace, removeSavedPlace, renameSavedPin, updateSavedDetails, importRows: importSavedRows } = createFavoritesStore(
  AsyncStorage, state => diagnostics.record({ type: 'favorites', state }),
);
