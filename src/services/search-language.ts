import { normalize } from './geo';
import { normalizeAddress, splitWords, STREET } from './street-index-language';
import { pinQuery, type PinQuery } from './coordinate-query';
import { categoryScope, isRailLabel } from './search-areas';
import type { Coordinate } from '../domain/types';
import localityData from '../data/localities.json';
import { isPublishedStopLabel, isTransitQuery, timetableTarget } from './transit-search';
export { expandStreets, normalizeAddress, splitWords, STREET } from './street-index-language';

// Exact taxonomy nodes, including ancestors. Looking for a substring such as "american_restaurant"
// also used to match every Latin American and South American restaurant.
const categories: [string, string][] = [
  ['ristorante|ristoranti|restaurant|restaurants|pranzare|cenare', 'restaurant fast_food_restaurant bistro'],
  ['mangiare|dove mangiare|dove si mangia|cosa mangiare|posto dove mangiare|posti dove mangiare|cibo', 'restaurant fast_food_restaurant bistro sandwich_shop delicatessen diner cafe'],
  ['pizza|pizzeria|pizzerie', 'pizza_restaurant pizzeria'],
  ['burger|hamburger|hamburgeria|hamburgerie', 'burger_restaurant american_restaurant'],
  ['sushi', 'sushi_restaurant'],
  ['cinese|ristorante cinese|ristoranti cinesi', 'chinese_restaurant'],
  ['giapponese|ristorante giapponese|ristoranti giapponesi', 'japanese_restaurant'],
  ['ristorante italiano|ristoranti italiani', 'italian_restaurant'],
  ['vegetariano|ristorante vegetariano|ristoranti vegetariani', 'vegetarian_restaurant vegan_restaurant'],
  ['vegan|vegano|ristorante vegano|ristoranti vegani', 'vegan_restaurant'],
  ['kebab|kebap', 'doner_kebab_restaurant'],
  ['panini|paninoteca|paninoteche', 'sandwich_shop'],
  ['fast food', 'fast_food_restaurant'],
  ['bar|caffe e bar|bar e caffe', 'bar cafe coffee_shop lounge'],
  ['caffe|cafe|caffetteria|caffetterie|coffee', 'cafe coffee_shop'],
  ['wine bar|enoteca|enoteche', 'wine_bar'],
  ['birra|birreria|birrerie|pub', 'pub beer_bar gastropub brewery'],
  ['negozi|negozio', 'shopping'],
  ['centro commerciale|centri commerciali|parco commerciale|parchi commerciali|shopping center|shopping centre|shopping mall|mall', 'mall shopping_mall'],
  ['supermercato|supermercati|supermarket', 'supermarket grocery_store'],
  ['spesa|fare la spesa|alimentari|minimarket', 'grocery_store convenience_store supermarket'],
  ['frutta|verdura|frutta e verdura|fruttivendolo|fruttivendoli', 'produce_store'],
  ['abbigliamento|vestiti', 'clothing_store fashion_boutique'],
  ['scarpe|calzature', 'shoe_store'],
  ['elettronica', 'electronics_store'],
  ['farmacia|farmacie|farmacista|pharmacy|pharmacies|farmacia comunale|farmacie comunali', 'pharmacy'],
  ['gelato|gelateria|gelaterie', 'ice_cream_shop gelato_shop'],
  ['ferramenta', 'hardware_store'],
  ['panetteria|panetterie|panificio|panifici', 'bakery'],
  ['pasticceria|pasticcerie', 'dessert_shop bakery custom_cakes_shop'],
  ['macelleria|macellerie', 'butcher_shop'],
  ['libreria|librerie', 'bookstore'],
  ['tabacchi|tabaccheria|tabaccherie', 'tobacco_shop'],
  ['edicola|edicole', 'newspaper_and_magazines_store'],
  ['fiorista|fioristi', 'florist flowers_and_gifts_store'],
  ['bancomat|atm|sportello bancomat|prelievo contanti|prelevare|prelevare contanti', 'atm'],
  ['banca|banche', 'bank'],
  ['posta|poste|ufficio postale|uffici postali|sportello postale|sportelli postali|ufficio delle poste|uffici delle poste', 'post_office'],
  ['copisteria|copisterie|fotocopie', 'copyshop'],
  ['parcheggio|parcheggi|parking', 'parking'],
  ['ricarica auto|ricarica auto elettrica|colonnina|colonnine|colonnina di ricarica|colonnine di ricarica|colonnina elettrica|colonnine elettriche|colonnina auto elettrica|colonnine auto elettriche', 'charging_station'],
  ['stazione di ricarica|stazioni di ricarica|stazione di ricarica auto|stazioni di ricarica auto|punto di ricarica|punti di ricarica', 'charging_station'],
  ['benzina|benzinaio|benzinai|distributore|distributori|distributore benzina|distributore di benzina|distributori di benzina|carburante|stazione di servizio|stazioni di servizio', 'fuel'],
  ['taxi|posteggio taxi|stazione taxi', 'taxi'],
  ['fontanella|fontanelle|toret|toretti|acqua potabile|fontana di acqua potabile|fontanelle acqua potabile|fontanelle di acqua potabile|acqua da bere|bere acqua', 'drinking_water'],
  ['bagno|bagni|bagno pubblico|bagni pubblici|servizi igienici|servizi igienici pubblici|toilette|toilet|toilets|wc|wc pubblico|wc pubblici|toilette pubblica|toilette pubbliche|toilet pubblici', 'toilets'],
  ['veterinario|veterinari|ambulatorio veterinario|ambulatori veterinari', 'veterinary'],
  ['ospedale|ospedali', 'hospital'],
  ['museo|musei', 'museum'],
  ['cinema|sale cinematografiche', 'cinema'],
  ['teatro|teatri', 'theatre'],
  ['biblioteca|biblioteche', 'library'],
  ['parco|parchi|parco pubblico|parchi pubblici', 'park'],
  ['parco giochi|parchi giochi|area giochi|aree giochi|parco per bambini|parchi per bambini', 'playground'],
  ['area cani|aree cani|area per cani|aree per cani|parco per cani|parchi per cani', 'dog_park'],
  ['palestra|palestre', 'fitness_centre'],
  ['piscina|piscine', 'swimming_pool'],
  ['albergo|alberghi|hotel', 'hotel'],
  ['ostello|ostelli', 'hostel'],
  ['mercato|mercati', 'marketplace'],
  ['parrucchiere|parrucchieri', 'hairdresser'],
  ['ottico|ottici', 'optician'],
  ['lavanderia|lavanderie', 'laundry dry_cleaning'],
  ['officina|officine|meccanico|meccanici', 'car_repair'],
  ['noleggio auto|autonoleggio', 'car_rental'],
];
const aliases = new Map<string, string[]>();
for (const [phrases, taxonomy] of categories) {
  const terms = taxonomy.split(' ');
  for (const phrase of phrases.split('|')) aliases.set(phrase, terms);
}

export const termsFor = (value: string) => aliases.get(value);
export const isCivic = (token: string) => /^\d+(?:bis|ter|quater)?[a-z]?$/.test(token);
/** One insertion/deletion/substitution or adjacent transposition, only for alphabetic tokens. */
export function oneTypo(a: string, b: string): boolean {
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
  if (!/^[a-z]+$/.test(a) || !/^[a-z]+$/.test(b)) return false;
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i += 1;
  if (i === Math.min(a.length, b.length)) return true;
  if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
  if (b.length > a.length) return a.slice(i) === b.slice(i + 1);
  return a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

export interface Locality { id: string; name: string; kind: string; coordinate: Coordinate; radiusMeters: number; words: string[] }
export const LOCALITIES: readonly Locality[] = localityData.localities.map((item) => ({
  id: item.id, name: item.name, kind: item.kind, radiusMeters: item.radiusMeters,
  coordinate: { latitude: item.latitude, longitude: item.longitude }, words: splitWords(normalize(item.name)),
}));
export const FILLER_WORDS = new Set(['di', 'del', 'della', 'dei', 'delle', 'da', 'a', 'al', 'alla', 'ai', 'in', 'presso', 'vicino', 'zona', 'quartiere']);
const NEARBY = /(?:^| )(?:qui (?:vicin[oaie]|intorno)|nelle vicinanze|nei (?:dintorni|paraggi)|(?:pi[uù] )?vicin[oaie]|in (?:questa )?zona|near me)$/i;
const NEAR_ME = /(?:^| )(?:(?:(?:pi[uù] )?vicin[oaie]|intorno) (?:a me|alla mia posizione)|near me)(?= |$)/i;
const HOURS = /(?:^| )(?:(?:ora |adesso )?apert[oaie]|di turno|di guardia|notturn[oaie]|24 ore(?: su 24)?|24h|h24|open now|stasera|stanotte)(?: (?:ora|adesso|oggi|stasera|stanotte|domani|24 ore(?: su 24)?|24h|h24))?(?= |$)/i;
const REQUEST = /^(?:cerco|cerca(?:mi)?|trova(?:mi)?|dove trovo|dove trovare|dove posso trovare|dov[ '’][eè]|dove [eè]|mi serve) /i;
const ARTICLE = /^(?:un|una|uno|le|la|il|i) /;
const ACTION = /^dove (?:(?:posso|si puo) )?(?:(?:mangiare|bere|prendere|prendo|comprare) (?=un |una |uno |il |la ))?/;
const LANDMARK_LINK = / (?:(?:(?:pi[uù] )?vicin[oaie]|intorno|attorno|accanto) (?:a|ad|al|allo|alla|agli|alle|ai|all|il|la|l)|(?:nei dintorni|nei pressi|nelle vicinanze) (?:di|del|dello|della|degli|delle|dei|dell))(?: |['’])/i;

export interface QueryPlan {
  normalized: string;
  tokens: string[];
  required: boolean[];
  locality: { locality: Locality; start: number; end: number } | null;
  /** A municipality constrains category and rail discovery, even when a district supplies the center. */
  city?: Locality;
  /** An exact neighbourhood name and its confirmed municipality. */
  namedDistrict?: string;
  /** The centre of a named municipality, with no business or category words. */
  cityCenter?: Locality;
  /** A pharmacy requested on a particular street must have its own matching address. */
  pharmacyStreet?: Pick<QueryPlan, 'tokens' | 'required' | 'street'>;
  /** A hospital name confirmed against an indexed title can also name an unrelated district. */
  namedHospital?: string;
  /** A full indexed title takes priority over an incomplete municipal name. */
  literalTitle?: boolean;
  /** Preserve a meaningful accent that distinguishes a shop from a category. */
  storeName?: string;
  categoryTerms: string[];
  street: number;
  onlyTransit: boolean;
  onlyRail: boolean;
  /** A complete published station name with an explicit rail qualifier. */
  railId?: string;
  pin?: PinQuery;
  /** Applies only to a device-only request. A geocoder never receives the device fix. */
  nearMe?: boolean;
  /** Literal name or address after removing a device or map proximity request. */
  nearbyName?: string;
  /** A prospective area. Only a complete, unambiguous mapped name can activate it. */
  landmark?: {
    title: string; start: number; end: number; areaQuery: string;
    categoryTerms: string[]; hoursUnavailable: boolean; storeName?: string;
  };
  ambiguousLandmark?: boolean;
  /** What remains in the field after the user explicitly searches the visible area. */
  areaQuery?: string;
  hoursUnavailable: boolean;
}

function readQuery(query: string, nearby = false): QueryPlan {
  const pin = pinQuery(query);
  // Street abbreviations and dates in printed GTT labels can resemble a domain or partial pin.
  // Only an exact code and title can override a warning. A real coordinate always wins.
  if (pin && (!pin.warning || !isPublishedStopLabel(query))) return {
    normalized: '', tokens: [], required: [], locality: null, street: -1,
    onlyTransit: false, onlyRail: false, categoryTerms: [], hoursUnavailable: false, pin,
  };
  // A missing apostrophe can join a saint's name. Restore only spellings
  // supported by a local name, keeping brands and other queries untouched.
  const normalized = normalizeAddress(query).replace(/\bospedale (sant[a-z]+)\b/, (phrase, word) => {
    const area = LOCALITIES.find(({ words }) => words[0] === 'sant' && words.join('') === word);
    return area ? 'ospedale ' + area.words.join(' ') : phrase;
  });
  const tokens = splitWords(normalized);
  const optional = tokens.map((token) => FILLER_WORDS.has(token));
  const required = optional.some((item) => !item) ? optional.map((item) => !item) : tokens.map(() => true);
  let locality: QueryPlan['locality'] = null;
  const streetWord = (token: string, i: number) => STREET.has(token) && i + 1 < tokens.length;
  let street = tokens.findIndex(streetWord);
  for (const candidate of LOCALITIES) {
    const size = candidate.words.length;
    if (locality && locality.end - locality.start >= size) continue;
    // "Via San Secondo" is a street even though San Secondo is also a neighbourhood.
    // “Pozzo Strada Torino” ends the district name with a street word.
    const end = street < 0 ? tokens.length : street + 1;
    for (let start = 0; start + size <= end; start += 1) {
      if (start === street) continue;
      if (candidate.words.every((word, offset) => tokens[start + offset] === word)) {
        locality = { locality: candidate, start, end: start + size };
        break;
      }
    }
  }
  if (locality && locality.end === street + 1) {
    const after = locality.end;
    street = tokens.findIndex((word, i) => i >= after && streetWord(word, i));
  }
  // Interpret a named area only when the rest is a recognised category. Preserve the original
  // spelling for specific businesses ("Eataly Lingotto") and online lookups.
  const nearMe = NEAR_ME.test(normalized);
  // An hours qualifier can follow the municipality. Keep it when the
  // user repeats the category in another area.
  const hours = HOURS.exec(normalized);
  const end = hours && hours.index + hours[0].length === normalized.length
    ? tokens.length - splitWords(hours[0]).length : tokens.length;
  const scope = categoryScope(tokens, street, locality, nearby || nearMe || NEARBY.test(normalized), end);
  const unscoped = scope.text.replace(NEAR_ME, '').trim();
  const target = unscoped.replace(HOURS, '').trim().replace(REQUEST, '').replace(ARTICLE, '').replace(NEARBY, '');
  const bare = aliases.has(target) ? target : target.replace(ACTION, '').replace(ARTICLE, '');
  const pharmacyStreet = requestedPharmacyStreet(bare);
  // Avoid turning an explicit brand such as “Blanche Torino” into “banche”.
  const allowTypo = !scope.city || /\b(?:in|a|vicino|zona)\b/.test(normalized);
  const storeName = /^(?:(?:supermercat[oi]|market) )?mercato(?: (?:supermercat[oi]|market))?$/.test(bare)
    && /(?:^|[^a-z])mercatò(?![a-z])/i.test(query.normalize('NFC')) ? 'Mercatò' : undefined;
  const categories = aliases.get(storeName ? 'supermercato' : pharmacyStreet ? 'farmacia' : bare) ?? (allowTypo && bare.length >= 7 && !bare.includes(' ')
    ? [...aliases].find(([alias]) => oneTypo(bare, alias))?.[1] : undefined);
  if (categories) locality = scope.area;
  const hoursUnavailable = !!categories && HOURS.test(unscoped);
  const remaining = unscoped.replace(NEARBY, '');
  const railText = timetableTarget(remaining);
  // Airports, districts and municipalities also have timetables. Only the two
  // central terminals can omit the rail label in “partenze Porta Susa”.
  const terminal = remaining && /^rail:torino-porta-(?:nuova|susa)$/.test(scope.area?.locality.id ?? '');
  const railId = !railText ? scope.railId ?? (terminal ? scope.area?.locality.id : undefined) : undefined;
  const railCity = scope.railCity && isRailLabel(railText);
  const onlyRail = !!railId || !!railCity || isRailLabel(timetableTarget(normalized.replace(NEAR_ME, '').trim().replace(NEARBY, '')));
  const onlyTransit = !onlyRail && isTransitQuery(query);
  // Retargeting must retain station names and line variants, including "13+" and "58/".
  const areaText = onlyTransit && nearMe ? query.replace(/[^a-z0-9À-ÿ+/]+/gi, ' ').trim() : normalized;
  const areaQuery = categories && (nearMe || locality) ? (storeName ? unscoped.replace(/\bmercato\b/, storeName) : unscoped)
    : nearMe ? areaText.replace(NEAR_ME, '').trim() : undefined;
  return { normalized, tokens, required, locality, street, onlyTransit, onlyRail, railId, categoryTerms: categories ?? [],
    city: categories || scope.namedDistrict || railCity ? scope.city : undefined, namedDistrict: scope.namedDistrict, cityCenter: scope.cityCenter,
    pharmacyStreet, storeName, hoursUnavailable, nearMe, areaQuery };
}

export function planQuery(query: string): QueryPlan {
  const direct = readQuery(query);
  if (direct.pin || direct.onlyRail || (direct.categoryTerms.length && !direct.locality)) return direct;
  if (!direct.nearMe && !direct.onlyTransit && !direct.categoryTerms.length && LANDMARK_LINK.test(direct.normalized)) {
    const landmark = landmarkRequest(query, direct);
    if (landmark) return { ...direct, landmark };
  }
  // A single "Vicino" can itself be part of a name or address. Require an
  // explicit nearby phrase and keep articles in names such as La Romana.
  const nearby = NEARBY.exec(direct.normalized.replace(HOURS, '').trim())?.[0].trim();
  if (!direct.nearMe && (!nearby || (direct.street >= 0 && !nearby.includes(' ')))) return direct;
  const raw = query.normalize('NFC').replace(/[\s,;:?!]+/g, ' ').trim().replace(/\.$/, '')
    .replace(NEAR_ME, '').trim();
  // “Bar Aurora” is also a literal title in the requested neighbourhood.
  // Keep the explicit location but let its exact name lead that category.
  if (direct.categoryTerms.length) {
    const scoped = readQuery(raw.replace(NEARBY, '').trim(), true);
    return scoped.categoryTerms.length && scoped.locality ? { ...scoped, nearMe: direct.nearMe, areaQuery: direct.areaQuery } : direct;
  }
  const text = raw.replace(REQUEST, '');
  const title = text.replace(HOURS, '').trim().replace(NEARBY, '').trim();
  const withoutArticle = title.replace(/^(?:un|una|il|la) /i, '');
  const first = normalize(withoutArticle).split(' ', 1)[0]!;
  const name = /^[a-z]{1,2}\d+$/.test(first) || termsFor(first) ? withoutArticle : title;
  const hours = HOURS.exec(text)?.[0].trim();
  // Re-read the original spelling, including accents and civic suffixes.
  // A map retarget must not silently turn this into a geocoder request.
  const plan = readQuery(name, true);
  // A published line like SPX remains a transport request. A literal shop
  // like “Linea Bagno” can still be found beside other code-shaped names.
  if (direct.onlyTransit && (!possibleStoreName(plan) || !plan.normalized.includes(' ') ||
      isTransitQuery(plan.tokens.slice(1).join(' ')))) return direct;
  return { ...plan, nearMe: direct.nearMe, nearbyName: name, hoursUnavailable: !!hours,
    areaQuery: direct.nearMe && name ? [name, hours, 'in zona'].filter(Boolean).join(' ') : undefined };
}

/** Parse just the intent here. Reading the large venue index must wait
 * until it is ready, as for named hospitals and literal business names. */
function landmarkRequest(query: string, plan: QueryPlan): QueryPlan['landmark'] {
  const raw = query.normalize('NFC').replace(/[\s,;:?!]+/g, ' ').trim().replace(/\.$/, '');
  const link = LANDMARK_LINK.exec(raw);
  if (!link) return;
  const target = raw.slice(link.index + link[0].length).trim();
  const hours = HOURS.exec(target);
  const after = hours && hours.index + hours[0].length === target.length ? hours[0] : '';
  // “P.zza” expands to “Piazza”. A V. inside a landmark title,
  // however, can be a genuine initial rather than an abbreviated Via.
  const name = target.slice(0, target.length - after.length);
  const title = /^p[.z]/i.test(name) ? normalizeAddress(name) : normalize(name);
  if (!title.includes(' ')) return;
  const areaQuery = raw.slice(0, link.index) + after;
  const category = readQuery(areaQuery);
  if (!category.categoryTerms.length || category.locality || category.pharmacyStreet || category.nearMe ||
      category.onlyTransit || category.onlyRail) return;
  const end = plan.tokens.length - splitWords(after).length;
  const { categoryTerms, hoursUnavailable, storeName } = category;
  return { title, start: end - splitWords(title).length, end, areaQuery, categoryTerms, hoursUnavailable, storeName };
}

function requestedPharmacyStreet(text: string) {
  const address = text.replace(/^farmaci[ae] (?:(?:in|di|a) )?/, '').replace(/ farmaci[ae]$/, '');
  if (!address || address === text) return;
  // Removing “a Torino” can expose a final civic suffix (“15 A”).
  const words = splitWords(normalizeAddress(address));
  if (words.length < 2) return;
  const street = STREET.has(words[0]!) ? 0 : -1;
  // “Po 51” can also identify a civic. “Farmacia Comunale 4” names a branch.
  if (street < 0 && (/^comunal[ei]$/.test(words[0]!) || !isCivic(words.at(-1)!))) return;
  return { tokens: words, street, required: words.map(word => !FILLER_WORDS.has(word)) };
}

/** Some literal business names look like a route number or an operator query. */
export function possibleStoreName(plan: QueryPlan) {
  return plan.onlyTransit && /^(?:[a-z]{1,2}\d{1,4}[a-z]?|\d{3,5}|linea \d{3,5}(?: [a-z ]+)?|(?:line[ae]|stop|fermata|metro|bus|tram) [a-z][a-z ]+)$/.test(plan.normalized);
}

export function onlineEligible(plan: QueryPlan): boolean {
  if (plan.normalized.length < 2 || plan.nearMe || plan.nearbyName || plan.onlyTransit || plan.onlyRail || plan.categoryTerms.length || plan.namedDistrict || plan.cityCenter || plan.literalTitle) return false;
  // A neighbourhood or categories with linking words remain device-only.
  return plan.tokens.some((token, i) => plan.required[i] && !aliases.has(token)
    && !(plan.locality && i >= plan.locality.start && i < plan.locality.end));
}
