import { distanceMeters } from './geo';
import type { PlaceSearchEntry } from './place-catalog';
import { dialNumber, placeWebsite } from './place-contacts';
import { isCivic } from './search-language';
import { cityKey, normalizeAddress, roadTypes, splitWords, streetAddress } from './street-index-language';

type Venue = { name: string; place: PlaceSearchEntry };

// Keep the full lookup spellings in both indexes. A short key finds possible
// duplicates. On its own it never decides that two listings are one branch.
export function venueKey(name: string) {
  const short = name.replace(/^(?:(?:il|la) )?(?:ristorante|trattoria|piola|pizzeria|gelateria|bar|caffe|farmacia) /, '')
    .replace(/ (?:bar|ristorante|pizzeria)$/, '');
  return short.length >= 4 ? short : name;
}

// The sources file food and shops differently: OSM has “pastry” shops, Overture
// bakeries. Services such as a bank, an ATM, a car park or a pharmacy keep their own type.
function family({ category, hierarchy }: PlaceSearchEntry) {
  if (category === 'pharmacy') return 'pharmacy';
  if (hierarchy.includes('food_and_drink') || hierarchy.includes('shopping')) return 'retail';
  return category;
}

// Keep a street with no number distinct from a city-only row. In particular,
// the five digits after a street in an OSM address may be the postcode.
function addressParts(value?: string | null) {
  const parts = streetAddress(value ?? '').split(',');
  const tail = cityKey(parts.at(-1)!.trim().replace(/^\d{5} /, ''));
  const city = /^[a-z ]{2,}$/.test(tail) && !roadTypes.has(tail.split(' ', 1)[0]!) ? tail : '';
  if (city) parts.pop();
  const words = splitWords(normalizeAddress(parts.join(',')).replace(/\b(?:quattro|iv) marzo\b/g, '4 marzo')
    .replace(/\bxx settembre\b/g, 'venti settembre').replace(/\bsant /g, 'sant'));
  if (words[0] === 'str') words[0] = 'strada';
  const start = words.findIndex(word => roadTypes.has(word));
  if (start < 0) return { city, road: words.join(' '), number: '' };
  const end = words.findIndex((word, i) => i > start + 1 && isCivic(word) && !/^\d{5}$/.test(word));
  const road = words.slice(start, end < 0 ? undefined : end).join(' ');
  if (end < 0) {
    const number = start === 1 && isCivic(words[0]!) && !/^\d{5}$/.test(words[0]!) ? words[0]! : '';
    return { city, road, number };
  }
  const sub = words[end + 1];
  const number = words[end]! + (sub && /^(?:\d{1,4}[a-z]?|[a-z]|bis|ter|quater)$/.test(sub) ? '/' + sub : '');
  return { road, number, city };
}

/** An exact civic can break a ranking tie. It never proves two tenants are one business. */
export function venueAddressKey(address?: string | null) {
  const { road, number, city } = addressParts(address);
  return road && number && city ? [road, number, city].join('|') : undefined;
}

const phone = (number?: string | null) => dialNumber(number)?.replace(/^\+39/, '');
const site = (url: string) => placeWebsite(url)?.replace(/^(?:https?:\/\/)?(?:www\.)?([^/?#]+)/i, (_, host: string) => host.toLowerCase())
  .replace(/\/$/, '');

function siteConflict(a: string, b: string) {
  const first = site(a), second = site(b);
  if (!first || !second) return 'domain';
  if (first === second) return;
  // Two different branch URLs can share a domain. A bare domain, on the
  // other hand, is compatible with a link to a page on the same site.
  const host = first.split(/[/?#]/, 1)[0];
  if (host !== second.split(/[/?#]/, 1)[0]) return 'domain';
  if (first !== host && second !== host) return 'page';
}

type MappedVenue = Pick<PlaceSearchEntry, 'category' | 'phone' | 'website' | 'openingHours'>;

/** Separate mapped features can describe distinct services of the same
 * business, even on the same building or with a shared switchboard. */
export function separateFacilities(a: MappedVenue, b: MappedVenue) {
  return !!((a.category && b.category && a.category !== b.category) ||
    (a.openingHours && b.openingHours && a.openingHours !== b.openingHours) ||
    (a.phone && b.phone && phone(a.phone) !== phone(b.phone)) ||
    (a.website && b.website && siteConflict(a.website, b.website)));
}

/** Two listings farther apart than this are never merged. */
export const MERGE_METERS = 50;

// “57” and “57a” or “13” and “13/1” describe one storefront, while “10d” and
// “10e” are two entrances. “33, B” is read as 33/b, the same as “33b”.
function sameCivic(first: string, second: string) {
  const [a, b] = [first, second].map(number => number.replace(/\/(?=[a-z])/, '')) as [string, string];
  const digits = (number: string) => /^\d+/.exec(number)?.[0];
  return a === b || a === digits(b) || b === digits(a);
}

/** Two sources describe one venue when both give the same name in the same line of
 * business, with pins under 50 m apart in the same town and no conflicting house
 * number. A shortened title (“Primavera” for “Bar Primavera”) also needs the same
 * civic or phone. Contacts are kept only where the sources agree: a dispute is
 * visible in the details and never becomes a one-tap call or web link. */
export function matchingVenue(first: Venue, second: Venue): PlaceSearchEntry | undefined {
  const a = first.place, b = second.place;
  if (a.amenity?.unnamed || b.amenity?.unnamed || venueKey(first.name) !== venueKey(second.name)) return;
  if ((a.category !== b.category && family(a) !== family(b)) || distanceMeters(a.coordinate, b.coordinate) >= MERGE_METERS) return;
  const left = addressParts(a.address), right = addressParts(b.address);
  if (left.city && right.city && left.city !== right.city) return;
  const sameNumber = !!left.number && !!right.number && sameCivic(left.number, right.number);
  if (left.number && right.number && !sameNumber) return;
  const samePhone = !!phone(a.phone) && phone(a.phone) === phone(b.phone);
  if (first.name !== second.name && !samePhone && !sameNumber) return;
  const differentPhone = !!(a.phone && b.phone && !samePhone);
  const differentSite = !!(a.website && b.website && siteConflict(a.website, b.website));
  return {
    ...a, address: right.number && !left.number ? b.address : a.address || b.address,
    phone: differentPhone ? null : a.phone || b.phone,
    website: differentSite ? null : a.website || b.website,
    // A dispute recorded on either source survives the merge.
    ...(differentPhone || differentSite || a.conflictingContacts || b.conflictingContacts ? { conflictingContacts: true } : {}),
    ...(b.openingHours ? { openingHours: b.openingHours } : {}),
    ...(b.amenity ? { amenity: { ...b.amenity } } : {}),
    source: a.source + ' + ' + b.source,
    attributions: [...new Set([...a.attributions, ...b.attributions])],
  };
}
