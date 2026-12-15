import type { IconName } from '../../ui';

/** Keep common food searches in reach even on the narrowest screens. */
export const SEARCH_CATEGORIES: { label: string; query: string; icon: IconName }[] = [
  { label: 'Ristoranti', query: 'ristoranti', icon: 'restaurant-outline' },
  { label: 'Caffè e bar', query: 'bar', icon: 'cafe-outline' },
  { label: 'Negozi', query: 'negozi', icon: 'bag-handle-outline' },
  { label: 'Farmacie', query: 'farmacie', icon: 'medical-outline' },
  { label: 'Spesa', query: 'spesa', icon: 'basket-outline' },
  { label: 'Pizzerie', query: 'pizzerie', icon: 'pizza-outline' },
];
export const categoryTitle = (category: string) => SEARCH_CATEGORIES.find(item => item.query === category)?.label;
