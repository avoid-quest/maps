import { distanceMeters, normalize } from './geo';
import type { PlaceCatalog, PlaceSearchEntry } from './place-catalog';
import { isCivic, normalizeAddress, splitWords, STREET, termsFor } from './search-language';
import { joinInitials, streetAddress } from './street-index-language';
import { venueKey } from './venue-identity';

type Buckets = Record<string, number[]>;

/** Each file references one source by its own row numbers. Name variants follow the
 * source rows in names and point back to them through variants. No cross-source joins. */
export interface PlacePostings {
  schema: 1;
  inputSha256: string;
  names: string[];
  addresses: string[];
  variants: number[];
  prefix: Buckets;
  suffix: Buckets;
  taxonomy: Buckets;
  identities: string[];
  byIdentity: number[];
  aliases: [short: number, long: number][];
}

const genericAddressWords = new Set([...STREET, 'torino', 'turin']);
export const genericPrefixes = new Set([...genericAddressWords].flatMap(word => [...word].map((_, i) => word.slice(0, i + 1))));

function add(buckets: Buckets, key: string, row: number) {
  const values = buckets[key];
  if (!values) buckets[key] = [row];
  else if (values[values.length - 1] !== row) values.push(row);
}

/** Same-source aliases need an isolated pair with a shared phone, website, category and
 * numbered address. Retain both spellings and the shorter name's bookmark identity. */
function findAliases(catalog: PlaceCatalog, data: PlacePostings, contacts: Buckets) {
  for (const list of Object.values(contacts)) {
    if (list.length !== 2) continue;
    const a = list[0]!, b = list[1]!;
    const [short, long] = data.names[a]!.length < data.names[b]!.length ? [a, b] : [b, a];
    const head = catalog.entries[short]!, other = catalog.entries[long]!;
    const name = data.names[short]!, extended = data.names[long]!;
    if (!head.category || head.category !== other.category || name.length < 4 || !extended.endsWith(' ' + name)) continue;
    if (!termsFor(extended.slice(0, -name.length - 1))?.includes(head.category)) continue;
    const address = (row: number) => data.addresses[row]!.replace(/ turin$/, ' torino');
    if (!splitWords(address(short)).some(isCivic) || address(short) !== address(long) ||
      head.website!.replace(/\/$/, '') !== other.website!.replace(/\/$/, '') ||
      distanceMeters(head.coordinate, other.coordinate) > 10) continue;
    data.aliases.push([short, long]);
  }
}

/** A vehicle dealer or an auction is not an everyday shop. Apply this
 * exclusion to the generated category as well as mixed name queries. */
export const isRetail = (place: PlaceSearchEntry) => !place.hierarchy.some(term =>
  term === 'vehicle_dealer' || term === 'vehicle_parts_store' || term === 'auction_house');

/** Offline generator. Also used for small, independently validated fixture catalogs. */
export function generatePostings(catalog: PlaceCatalog): PlacePostings {
  const { entries, metadata } = catalog;
  const data: PlacePostings = {
    schema: 1, inputSha256: metadata.inputSha256,
    names: Array(entries.length), addresses: [], variants: [], prefix: Object.create(null),
    suffix: Object.create(null), taxonomy: Object.create(null), identities: [], byIdentity: [], aliases: [],
  };
  const contacts: Buckets = Object.create(null);
  const indexName = (name: string, ref: number) => {
    data.names[ref] = name;
    for (const word of splitWords(name)) {
      add(data.prefix, word.slice(0, 2), ref);
      if (word.length >= 4) add(data.suffix, word.slice(-2), ref);
    }
  };
  for (const [row, place] of entries.entries()) {
    // Two unnamed facilities can sit side by side. Their translated label
    // must not match names, join records or displace named businesses.
    const name = place.amenity?.unnamed ? '' : normalize(place.name);
    data.identities.push(name ? venueKey(name) : place.id);
    data.byIdentity.push(row);
    indexName(name, row);
    if (place.website && place.phone && /^\+?\d{8,15}$/.test(place.phone)) add(contacts, place.phone.replace(/^\+/, ''), row);
    const spellings = new Set([name, ...(place.aliases ?? []).map(normalize)]);
    for (const label of spellings) spellings.add(joinInitials(label));
    for (const alternate of spellings) {
      if (!alternate || alternate === name) continue;
      indexName(alternate, data.names.length);
      data.variants.push(row);
    }
    const address = normalizeAddress(streetAddress(place.address ?? ''));
    data.addresses.push(address);
    const words = splitWords(address);
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!, next = words[i + 1];
      if (!genericAddressWords.has(word)) add(data.prefix, word.slice(0, 2), row);
      if (next && STREET.has(word)) add(data.prefix, word + ' ' + next[0], row);
    }
    for (const term of [...place.hierarchy, place.category]) {
      if (term && (term !== 'shopping' || isRetail(place))) add(data.taxonomy, term, row);
    }
  }
  for (const list of Object.values(data.taxonomy)) list.sort((a, b) => entries[a]!.coordinate.latitude - entries[b]!.coordinate.latitude);
  data.byIdentity.sort((a, b) => data.identities[a]! < data.identities[b]! ? -1 : data.identities[a]! > data.identities[b]! ? 1 : a - b);
  findAliases(catalog, data, contacts);
  return data;
}
