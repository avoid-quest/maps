import type { Place } from '../domain/types';
import { normalize } from './geo';
import type { PlaceSearchEntry } from './place-catalog';
import { LOCAL_SEARCH_RADIUS_METERS } from './place-coverage';
import { cityKey } from './street-index-language';

export const NEARBY_DESTINATION_METERS = 15_000;
export const PUBLISHED_TITLE_RANK = 9;
const SHORT_TITLE_RANK = 8.5;
const publicSites = new Set([
  'attraction', 'castle', 'exhibition_centre', 'mall', 'monument', 'museum', 'nature_reserve',
  'place_of_worship', 'stadium', 'theatre', 'townhall', 'university',
]);
export const placeCity = (place: Pick<Place, 'address'>) =>
  cityKey(place.address?.split(',').at(-1)?.trim().replace(/^\d{5} /, '') ?? null);

function withoutCity(text: string, city: string) {
  if (city && text.startsWith(city + ' ')) return text.slice(city.length + 1);
  if (city && text.endsWith(' ' + city)) return text.slice(0, -city.length - 1).replace(/ (?:di|a)$/, '');
  return text;
}

const spelling = (text: string) => text.replace(/\bmedioeval([ei])\b/g, 'medieval$1');

/** Compare only the destination's title and published variants. A tenant
 * mentioning that title in its name or address is a separate result. */
export function publishedTitleRank(place: Place | PlaceSearchEntry, name: string, query: string, distance: number) {
  const { category } = place;
  if (!publicSites.has(category ?? '')) return 0;
  const city = placeCity(place);
  const text = spelling(query);
  const typed = withoutCity(text, city);
  const qualified = typed !== text;
  if (!qualified && distance > NEARBY_DESTINATION_METERS) return 0;
  const local = qualified || distance <= LOCAL_SEARCH_RADIUS_METERS;
  // A homonymous church in a neighbouring town should not hide a local
  // piazza. Its own title still beats a café mentioning the destination.
  const rank = local ? SHORT_TITLE_RANK : 7.5;
  if (category === 'mall') {
    // A single brand (e.g. Conad) still means a store lookup.
    const short = withoutCity(name, city).replace(/^(?:il|la|lo|i|gli|le) /, '');
    return typed.includes(' ') && typed === short ? rank : 0;
  }
  const exact = (title: string) => title === query ||
    (typed.includes(' ') && withoutCity(title, city) === typed);
  const aliases = 'aliases' in place ? place.aliases?.map(normalize) : undefined;
  if (exact(name) || aliases?.some(exact)) return local ? PUBLISHED_TITLE_RANK : rank;
  const matches = (title: string) => title === text || (typed.length >= 4 && withoutCity(title, city) === typed);
  const title = spelling(name);
  // A single generic word can be shared by several distant sites, e.g.
  // "Reggia". Only drop the town for a published alias or a local name.
  if (((local || typed.includes(' ')) && matches(title)) ||
      aliases?.some(alias => matches(spelling(alias)))) return rank;
  if (category === 'university' && title.replace(/^universita degli studi di /, 'universita di ') === text) return rank;
  if (category === 'nature_reserve' && title.replace(/^parco naturale /, 'parco ') === typed) return rank;
  const short = withoutCity(title, city);
  if (category === 'place_of_worship' && typed.length >= 6 &&
      short.replace(/^(?:chiesa|basilica|santuario) (?:del|della|delle|dei|degli|dell) /, '') === typed) return rank;
  // A local attraction can share a shortened title with a ferry stop.
  if (category === 'attraction' && typed.includes(' ') && short.startsWith(typed + ' ') &&
      /^(?:del|della|delle|dei|degli|dell) /.test(short.slice(typed.length + 1))) return rank;
  return 0;
}
