import type { Coordinate, Place } from '../domain/types';
import { distanceMeters, normalize } from './geo';
import { readPack } from './data-packs';

type Town = readonly [
  name: string, province: string, region: string, seat: number, latitude: number, longitude: number,
  seatEdit: string, municipality: number, municipalityEdit: string, large: boolean,
];
type Directory = { towns: Record<string, Town>; aliases: Record<string, string> };

// Keep the national directory out of map startup and out of the street
// abbreviation rules. Use complete names only, never guesses from a prefix.
function namedTown(key: string) {
  const { aliases, towns } = readPack<Directory>('italian-towns');
  const name = Object.hasOwn(aliases, key) ? aliases[key]! : key;
  return Object.hasOwn(towns, name) ? towns[name] : undefined;
}

function qualifiedName(raw: string) {
  // “Città di Castello” is the municipality's own name.
  const key = raw.replace(/^(?:comune|citta) di /, '');
  return namedTown(raw) ?? (key === raw ? undefined : namedTown(key));
}

export function italianTown(text: string) {
  if (text.length < 2 || text.length > 120 || /[0-9]/.test(text)) return;
  const raw = text.replace(/ italia$/, '');
  const direct = qualifiedName(raw);
  if (direct) return direct;
  const qualified = /^(.+) ([a-z]{2})$/.exec(raw);
  if (!qualified) return;
  const town = qualifiedName(qualified[1]!);
  if (town && town[1].toLowerCase() === qualified[2]) return town;
}

export function townPlace(town: Town, center: Coordinate): Place {
  const [name, province, region, seat, latitude, longitude, seatEdit, municipality, municipalityEdit, large] = town;
  const coordinate = { latitude, longitude };
  return {
    name, coordinate, id: 'geonames:' + seat, kind: 'area', category: large ? 'city' : 'town',
    address: region + ' · ' + province, distanceMeters: distanceMeters(center, coordinate),
    source: 'GeoNames', dataUpdatedAt: seatEdit,
    attributions: ['GeoNames · CC BY 4.0 · posizione indicativa del comune. Dati adattati da geonames.org.'],
    provenance: [
      { dataset: 'GeoNames', property: 'località', license: 'CC BY 4.0', record_id: String(seat), update_time: seatEdit },
      { dataset: 'GeoNames', property: 'comune', license: 'CC BY 4.0', record_id: String(municipality), update_time: municipalityEdit },
    ],
  };
}

/** Corroboration requires a settlement, matching name and a close point.
 * A region, a district or a shop is a separate choice even with the same name. */
export function sameTown(a: Pick<Place, 'name' | 'coordinate'>, b: Pick<Place, 'kind' | 'name' | 'category' | 'coordinate'>) {
  return b.kind === 'area' && /^(city|town|village)$/.test(b.category ?? '') &&
    normalize(a.name) === normalize(b.name) && distanceMeters(a.coordinate, b.coordinate) < 3000;
}
