/**
 * Photon GeoJSON answers for a small catalogue of public places. Objects also present in the app's
 * bundled OpenStreetMap extract keep that public OSM ID and coordinate, so the app merges them as it
 * merges real Photon hits. The others use IDs from 990 billion, above any current OSM ID.
 */
type Properties = Record<string, string | number>;
interface PhotonPlace { coordinates: [number, number]; properties: Properties }

const ITALY = { state: 'Piemonte', country: 'Italia', countrycode: 'IT' };
export const PHOTON_PLACES: readonly PhotonPlace[] = [
  { coordinates: [7.668207, 45.035138], properties: { osm_type: 'N', osm_id: 4735799592, osm_key: 'place', osm_value: 'house', type: 'house',
    housenumber: '224', street: 'Via Nizza', postcode: '10126', city: 'Torino', district: 'Nizza Millefonti', county: 'Torino', ...ITALY } },
  { coordinates: [7.684351, 45.068435], properties: { osm_type: 'N', osm_id: 246516587, osm_key: 'tourism', osm_value: 'museum', type: 'house',
    name: 'Museo Egizio', housenumber: '6', street: 'Via Accademia delle Scienze', postcode: '10123', city: 'Torino', district: 'Centro', county: 'Torino', ...ITALY } },
  { coordinates: [7.67836, 45.0621], properties: { osm_type: 'N', osm_id: 990000000003, osm_key: 'railway', osm_value: 'station', type: 'house',
    name: 'Torino Porta Nuova', housenumber: '53', street: 'Corso Vittorio Emanuele II', postcode: '10123', city: 'Torino', district: 'Centro', county: 'Torino', ...ITALY } },
  { coordinates: [7.68589, 45.070927], properties: { osm_type: 'W', osm_id: 1008214981, osm_key: 'place', osm_value: 'square', type: 'other',
    name: 'Piazza Castello', postcode: '10122', city: 'Torino', district: 'Centro', county: 'Torino', ...ITALY } },
  { coordinates: [7.681052, 45.06562], properties: { osm_type: 'W', osm_id: 22907794, osm_key: 'highway', osm_value: 'pedestrian', type: 'street',
    name: 'Via Roma', postcode: '10123', city: 'Torino', district: 'Centro', county: 'Torino', ...ITALY } },
  // A distant namesake listed first, as a larger town can be: ranking must still prefer the nearby one.
  { coordinates: [12.4204, 44.1067], properties: { osm_type: 'R', osm_id: 990000000006, osm_key: 'place', osm_value: 'town', type: 'city',
    name: 'San Mauro Pascoli', postcode: '47030', county: 'Forlì-Cesena', state: 'Emilia-Romagna', country: 'Italia', countrycode: 'IT' } },
  { coordinates: [7.761996, 45.104412], properties: { osm_type: 'N', osm_id: 63630397, osm_key: 'place', osm_value: 'town', type: 'city',
    name: 'San Mauro Torinese', postcode: '10099', county: 'Torino', ...ITALY } },
];

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const WORDS = PHOTON_PLACES.map(place => normalize(['name', 'street', 'housenumber', 'postcode', 'city', 'district'].map(key => place.properties[key] ?? '').join(' ')).split(' '));

/** Every query word must begin a word of the place (Photon's prefix matching, without typo tolerance). */
export function photonSearch(query: string, limit = 12) {
  const terms = normalize(query).split(' ').filter(Boolean);
  const features = terms.length ? PHOTON_PLACES.filter((_, index) => terms.every(term => WORDS[index]!.some(word => word.startsWith(term)))) : [];
  return {
    type: 'FeatureCollection',
    features: features.slice(0, Math.max(0, Math.min(limit, 50))).map(place => ({
      type: 'Feature', geometry: { type: 'Point', coordinates: place.coordinates }, properties: place.properties,
    })),
  };
}
