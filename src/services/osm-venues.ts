import { meta, pois } from '../data/osm-manifest.json';
import type { Place, PlaceCoverage } from '../domain/types';
import { placeCategoryLabel } from '../domain/place-category';
import { branchContacts } from './branch-review';
import { catalogRows, type IndexedCatalog, type PlaceSearchEntry } from './place-catalog';
import { OSM_CREDIT, OSM_SOURCE, osmId, osmProvenance } from './osm-source';
import { readPack } from './data-packs';

type Row = [
  name: string | null, ref: number, x: number, y: number, edited: number, aliases: string[] | null,
  street: string | null, number: string | null, city: string | null, postcode: string | null,
  boundary: number | null, hours: string | null, phone: string | null, website: string | null, cuisine: string | null,
  details?: Place['amenity'],
];
interface Package { categories: Record<string, Row[]>; meta: typeof meta; poiSchema: number }
const credits = [OSM_CREDIT];

// OSM values remain the source of the displayed category. These aliases only
// determine which Italian searches match the record, never what is open now.
const tags = new Map(Object.entries({
  fast_food: 'fast_food_restaurant', ice_cream: 'ice_cream_shop', convenience: 'convenience_store',
  greengrocer: 'produce_store', grocery: 'grocery_store', food: 'grocery_store',
  clothes: 'clothing_store', shoes: 'shoe_store', books: 'bookstore', tobacco: 'tobacco_shop',
  hardware: 'hardware_store', electronics: 'electronics_store', butcher: 'butcher_shop',
  newsagent: 'newspaper_and_magazines_store', pastry: 'dessert_shop', deli: 'delicatessen',
  wine: 'wine_bar', car: 'vehicle_dealer', car_parts: 'vehicle_parts_store',
}));
const kitchens = new Map(Object.entries({
  pizza: 'pizza_restaurant', italian_pizza: 'pizza_restaurant', burger: 'burger_restaurant',
  italian: 'italian_restaurant', kebab: 'doner_kebab_restaurant', sandwich: 'sandwich_shop',
  chinese: 'chinese_restaurant', japanese: 'japanese_restaurant', sushi: 'sushi_restaurant',
  ice_cream: 'ice_cream_shop', coffee_shop: 'coffee_shop', vegan: 'vegan_restaurant',
  vegetarian: 'vegetarian_restaurant',
}));
const food = new Set(['bar', 'cafe', 'fast_food', 'restaurant', 'pub', 'food_court', 'ice_cream']);
const nonRetail = new Set(['car_repair', 'hairdresser', 'repair', 'laundry', 'dry_cleaning', 'travel_agency', 'tailor']);

function hierarchyFor(tag: string, category: string, cuisine: string | null) {
  const hierarchy: string[] = [];
  if (tag.startsWith('shop:') && !nonRetail.has(category)) hierarchy.push('shopping');
  const term = tags.get(category);
  if (term) hierarchy.push(term);
  if (food.has(category)) {
    hierarchy.push('food_and_drink');
    for (const item of cuisine?.split(';') ?? []) {
      const match = kitchens.get(item);
      if (match) hierarchy.push(match);
    }
  }
  return hierarchy;
}

/** Keep the compact source rows separate. Decode provenance only for results people see. */
function readVenues(): IndexedCatalog {
  const data = readPack<Package>('osm-pois');
  if (data.meta.schema !== 1 || data.poiSchema !== 2 || data.meta.sourceSha256 !== meta.sourceSha256) throw new Error('Dati OpenStreetMap non compatibili.');
  const rows = Object.values(data.categories).flat();
  if (rows.length !== pois) throw new Error('Dati OpenStreetMap incompleti.');
  const types = Object.entries(data.categories).flatMap(([tag, group]) => {
    const category = tag.slice(tag.indexOf(':') + 1);
    return Array<{ tag: string; category: string; hierarchy: string[] }>(group.length)
      .fill({ tag, category, hierarchy: hierarchyFor(tag, category, null) });
  });
  const entry = (position: number): PlaceSearchEntry => {
    const { category, tag, hierarchy } = types[position]!;
    const [name, ref, x, y, edited, aliases, street, number, city, postcode, , hours, phone, website, cuisine, details] = rows[position]!;
    const amenity = name === null ? { ...details, unnamed: true as const } : details;
    const display = details?.dispensing === 'no' ? 'non_dispensing' : category;
    const address = [street && [street, number].filter(Boolean).join(' '), [postcode, city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return branchContacts({
      id: osmId(ref), name: name ?? placeCategoryLabel(display), kind: 'place', category: display,
      coordinate: { longitude: x / 1e6, latitude: y / 1e6 },
      ...(amenity ? { amenity: { ...amenity } } : {}),
      hierarchy: cuisine ? hierarchyFor(tag, category, cuisine) : hierarchy,
      source: OSM_SOURCE, attributions: credits, address: address || null, phone, website,
      ...(hours ? { openingHours: hours } : {}), ...(aliases ? { aliases } : {}),
    }, edited);
  };
  return catalogRows({
    count: rows.length, inputSha256: meta.sourceSha256, release: meta.osmTimestamp, bounds: meta.bounds as PlaceCoverage['bounds'],
  }, {
    id: position => osmId(rows[position]![1]),
    latitude: position => rows[position]![3] / 1e6,
    longitude: position => rows[position]![2] / 1e6,
    at: entry,
    details(position) {
      const row = rows[position]!;
      const provenance = osmProvenance(row[1], row[4], types[position]!.tag, row[10]);
      const { aliases: _aliases, ...details } = entry(position);
      return {
        ...details, coordinate: { ...details.coordinate }, hierarchy: [...details.hierarchy], attributions: [...details.attributions],
        provenance, dataUpdatedAt: provenance[0]!.update_time,
      };
    },
  });
}

let bundled: IndexedCatalog | undefined;
export const osmVenues = () => bundled ??= readVenues();

/**
 * Points of one public-facility category for a map layer. Reads only that category's rows: the
 * search catalogue is built on the first search or the first opened facility, never to draw dots.
 */
export function osmFacilityPoints(category: 'drinking_water' | 'toilets'): { id: string; longitude: number; latitude: number }[] {
  const rows = readPack<Package>('osm-pois').categories[`amenity:${category}`] ?? [];
  return rows.map(row => ({ id: osmId(row[1]), longitude: row[2] / 1e6, latitude: row[3] / 1e6 }));
}

/** A facility opened from its map symbol, with the same details and sources as a search result. */
export const osmFacility = (id: string): Place | undefined => osmVenues().materialize(id);
