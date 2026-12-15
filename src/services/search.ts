import type { Coordinate, Place, PlaceKind, SearchOptions, SearchPolicy, SearchResult } from "../domain/types";
import { distanceMeters, normalize, validCoordinate } from "./geo";
import { checkAbort, fetchJSON, parseServiceData, requestQueue, ServiceError } from "./network";
import { providerUrl } from "./endpoints";
import { getPlaceCoverage, LOCAL_SEARCH_RADIUS_METERS, localSearchCoverage } from "./place-coverage";
import { categoryRadius, matchesCity, titleInCity } from "./search-areas";
import { italianTown, sameTown, townPlace } from './italian-towns';
import { osmVenues } from './osm-venues';
import { NEARBY_DESTINATION_METERS, placeCity, PUBLISHED_TITLE_RANK, publishedTitleRank } from './landmark-titles';
import { distantCivic, MAPPED_CIVIC_RANK, MAPPED_STREET_RANK, nameTypo, osmAddressMatches } from './osm-addresses';
import { OSM_SOURCE } from './osm-source';
import localityData from "../data/localities.json";
import { RAIL_PILOT_DATA } from "./transitous-stations";
import { COORDINATE_SOURCE, pointAsPlace } from "./coordinate-query";
import { STATION_SEARCH_RADIUS_METERS, stationAsPlace } from "./transit-search";
import { addressesCompatible, areaTitles, namedPlaceTitles, asksForCivic, buildIndex, exactNearbyBusinesses, isParkLabel, matchesCivic, matchingEntries, readIndex, resolveSearchName, shoppingCenterTitle, titleCandidates, type Match } from "./place-index";
import { expandStreets, FILLER_WORDS, isCivic, LOCALITIES, normalizeAddress, oneTypo, onlineEligible, planQuery, possibleStoreName, STREET, termsFor, type Locality, type QueryPlan } from "./search-language";
import { correctionAttribution, placeCatalog, type CatalogPlace, type PlaceCatalog, type PlaceSearchEntry } from "./place-catalog";
import { joinInitials, withoutNumeral } from './street-index-language';
import { dialNumber, placeWebsite } from './place-contacts';
import { separateFacilities, venueAddressKey } from './venue-identity';
export { planQuery, type Locality, type QueryPlan } from "./search-language";

export function shouldSearchOnline(query: string) {
  return onlineEligible(resolveSearchName(planQuery(query)));
}

const request = requestQueue(1000, { rejectDuringBackoff: true });
const LOCAL_RESULT_LIMIT = 60;
const ONLINE_RESULT_LIMIT = 40;
type PlaceGroup = { place: Place; catalogIds: string[]; rank?: number };
type GroupInput = { place: Place | PlaceSearchEntry; catalogIds?: readonly string[]; catalogId?: string; name?: string; distanceMeters?: number; rank?: number };
export { placeCategoryLabel as categoryLabel } from '../domain/place-category';
function localityPlace(locality: Locality, center: Coordinate): Place {
  return {
    id: `locality:${locality.id}`, name: locality.name, coordinate: { ...locality.coordinate }, kind: "area",
    category: locality.kind, source: "OpenStreetMap (quartieri)", attributions: [localityData.attribution],
    dataUpdatedAt: localityData.osmBase ?? undefined, distanceMeters: distanceMeters(center, locality.coordinate),
  };
}

/** Match the bundled station records without fetching a board or claiming a source update time. */
function railMatches(plan: QueryPlan, center: Coordinate): Match[] {
  const request = plan.onlyRail ? '' : plan.normalized.replace(/^staz(?:ione|ioni)?(?: ferroviari[ae])?(?: di)?(?: |$)/, '');
  const explicit = request !== plan.normalized;
  if (!explicit && (!request.includes(' ') || request.length < 5)) return [];
  const city = plan.onlyRail ? plan.city : undefined;
  // From outside the area, rank an explicit city by its centre while displaying the actual distance.
  const remote = city && distanceMeters(center, city.coordinate) > STATION_SEARCH_RADIUS_METERS;
  return RAIL_PILOT_DATA.stations.flatMap(station => {
    if (plan.railId && plan.railId !== 'rail:' + station.key) return [];
    const name = normalize(station.name);
    if (city && !name.startsWith(city.words.join(' ') + ' ')) return [];
    const short = name.replace(/^torino /, '');
    const abbreviated = /^torino p ?[ns]$/.test(request) && short.startsWith('porta ') &&
      request.at(-1) === short.split(' ')[1]?.[0];
    const exact = request === name || request === short || abbreviated ||
      (short !== name && short.includes(' ') && request === short + ' torino');
    const prefix = explicit || /^(?:torino (?:[a-z]{3}|p$)|porta [ns])/.test(request);
    if (!exact && !(prefix && (!request || short.startsWith(request) || name.startsWith(request)))) return [];
    const fromCenter = distanceMeters(center, station.coordinate);
    if (!request && (plan.nearMe || (!plan.railId && !city)) && fromCenter > STATION_SEARCH_RADIUS_METERS) return [];
    const distance = remote ? distanceMeters(city.coordinate, station.coordinate) : fromCenter;
    const place = stationAsPlace(station);
    return [{ place, name, rank: 7, score: 0, distance, distanceMeters: fromCenter }];
  }).sort((a, b) => b.rank - a.rank || a.distance - b.distance).slice(0, 3);
}

type Candidate = GroupInput['place'];

/** “Porta Nuova” 230 m from the published Torino Porta Nuova is the same station. */
function sameStation(rail: { name: string; place: Candidate }, item: { name: string; place: Candidate }) {
  const { place } = item;
  return (place.category === 'station' || place.category === 'train_station') && !place.id.startsWith('rail:') &&
    (` ${rail.name} `.includes(` ${item.name} `) || ` ${item.name} `.includes(` ${rail.name} `)) &&
    distanceMeters(rail.place.coordinate, place.coordinate) <= 500;
}
const SQUARE = /^piazz(?:a|etta|ale) /;
const LANDMARKS = new Set(['attraction', 'castle', 'museum', 'monument', 'station']);
const MINOR_AREAS = new Set(['hamlet', 'village', 'locality', 'neighbourhood', 'suburb', 'quarter', 'district']);
const isSquare = (place: Candidate, name: string) => place.category === 'square' || (place.category === 'attraction' && SQUARE.test(name));

function inNamedCity(query: string, name: string, place: Candidate) {
  const city = placeCity(place);
  return !!city && (query === city + ' ' + name || query === name + ' ' + city || query === name + ' a ' + city);
}

const isShoppingCenter = (place: Candidate) => place.category === 'mall' || place.category === 'shopping_mall';
const CENTER_PREFIX = /^(?:centro commerciale|c ?c|shopping (?:cent(?:er|re)|mall)|mall) /;
const centerTitle = (name: string) => name.replace(CENTER_PREFIX, '').replace(/([a-z])(\d)/g, '$1 $2')
  .replace(/ (?:urban district|retail park|shopping cent(?:er|re))$/, '');

/** Match the centre's own name or published alias, never a tenant's address.
 * Some sites have a different mapped use (e.g. a hypermarket). An explicit
 * name can still surface the site without changing its published category. */
function centerRank(place: Candidate, name: string, query: string) {
  const center = isShoppingCenter(place);
  if (!center && !(CENTER_PREFIX.test(query) && (place.category === 'supermarket' || place.category === 'attraction'))) return 0;
  if (place.category === 'shopping_mall' && !shoppingCenterTitle(name)) return 0;
  // “Conad” alone is a brand search. Keep the usual branch ordering.
  if (name === query && !CENTER_PREFIX.test(query)) return 0;
  const typed = centerTitle(query);
  if (!center && !typed.includes(' ')) return 0;
  const matches = (title: string) => title === typed || inNamedCity(typed, title, place);
  const title = centerTitle(name);
  const aliases = ('aliases' in place && place.aliases?.map(alias => centerTitle(normalize(alias)))) || [];
  if (matches(title) || aliases.some(matches)) {
    return place.category === 'mall' ? 10 : center ? 9 : 8;
  }
  if (center && CENTER_PREFIX.test(query) && typed.length >= 4 && !/\d$/.test(typed) &&
      (title.startsWith(typed) || aliases.some(alias => alias.startsWith(typed)))) return 7;
  return center && typed.length >= 4 && title.startsWith(typed + ' galleria ') ? 8 : 0;
}

function addNamedCenters(matches: Match[], plan: QueryPlan, center: Coordinate) {
  if (plan.categoryTerms.length || plan.street === 0) return;
  const typed = centerTitle(plan.normalized);
  if (typed === plan.normalized || typed.length < 3) return;
  // “Piazza Paradiso” is also a centre name. In this alternative reading a
  // title can contain street words, a district or a number (“Area12”).
  const titles = titleCandidates(typed.split(' ', 1)[0]!, name => {
    const title = centerTitle(name);
    return typed.startsWith(title + ' ') || title.startsWith(typed);
  });
  addTitles(matches, titles, center, (place, name) => centerRank(place, name, plan.normalized));
}

function addTitles(matches: Match[], titles: ReturnType<typeof titleCandidates>, center: Coordinate,
  priority: (place: Candidate, name: string) => number) {
  for (const { place, name, catalogIds } of titles) {
    const rank = priority(place, name);
    if (!rank || matches.some(item => item.place.id === place.id)) continue;
    const distance = distanceMeters(center, place.coordinate);
    matches.push({ place, name, catalogIds, catalogId: place.id, rank, score: 0, distance, distanceMeters: distance });
  }
}

const parkTitle = (name: string) => name.replace(/^parco (?:del|della|delle|dei|degli|dell) /, 'parco ');

function parkRank(place: Candidate, name: string, query: string, distance = Infinity) {
  if (place.category !== 'park') return 0;
  const matches = (title: string) => title === query || inNamedCity(query, title, place);
  const title = parkTitle(name);
  if (matches(name)) return 10;
  if (matches(title)) return 8;
  // “Parco Dora (area Vitali)” and its neighbours are different mapped
  // parts of one park. Retain the section names and their own coordinates.
  if (name.startsWith('parco ') && name.includes(' area ') && matches(name.split(' area ', 1)[0]!)) return 12;
  if ('aliases' in place && place.aliases?.some(alias => matches(normalize(alias)))) return 8;
  return distance <= LOCAL_SEARCH_RADIUS_METERS && title !== name && title === 'parco ' + query ? 7 : 0;
}

/** A district may consume every word (“Parco Dora”). A street may be part
 * of the name (“Giardino di Via Tolmino Torino”), not the park's address. */
function addNamedParks(matches: Match[], plan: QueryPlan, center: Coordinate) {
  if (plan.categoryTerms.length || (!plan.locality && plan.street < 0) || asksForCivic(plan)) return;
  const word = plan.tokens.find(token => /^(?:parco|giardin[io]|piazza)$/.test(token));
  if (!word) return;
  const query = plan.normalized;
  const titles = titleCandidates(word, name => name.startsWith(word + ' ') &&
    (query.includes(name) || query.includes(parkTitle(name).split(' area ', 1)[0]!)));
  addTitles(matches, titles, center, (place, name) => parkRank(place, name, query));
}

/** A piazza's own address is often just the municipality. The normal business
 * address matcher cannot find that record for “Piazza Castello Torino”. */
function addNamedSquares(matches: Match[], plan: QueryPlan, center: Coordinate) {
  if (plan.categoryTerms.length || plan.tokens.length < 3 || !/(?:^| )piazz(?:a|etta|ale) /.test(plan.normalized) || plan.tokens.some(isCivic)) return;
  const source = readIndex().find(index => index.catalog === osmVenues());
  if (!source) return;
  const query = joinInitials(plan.normalized);
  const streets = new Set(matches.filter(item => item.place.kind === 'street').map(item => item.name));
  for (const category of ['square', 'attraction']) {
    for (const row of source.taxonomy[category] ?? []) {
      const name = source.names[row]!;
      if (!SQUARE.test(name)) continue;
      const title = joinInitials(name);
      if (!query.includes(title) && !streets.has(title)) continue;
      const place = source.catalog.at(row);
      if (matches.some(item => item.catalogId === place.id)) continue;
      if (!inNamedCity(query, title, place) && !place.aliases?.some(alias => inNamedCity(query, normalize(alias), place))) continue;
      const distance = distanceMeters(center, place.coordinate);
      matches.push({ place, name, catalogId: place.id, rank: 10, score: 0, distance, distanceMeters: distance });
    }
  }
}

/** Reward a named public destination over shops merely mentioning its name.
 * The short form of a distant square is weaker than an exact local business. */
function landmarkRank(place: Candidate, name: string, query: string, distance: number) {
  if (place.category === 'park') return parkRank(place, name, query, distance);
  const shoppingCenter = centerRank(place, name, query);
  if (shoppingCenter) return shoppingCenter;
  // A hospital chapel or emergency department can share every word the
  // user typed. Prefer the hospital itself for a hospital name prefix.
  if (place.category === 'hospital' && query.startsWith('ospedale ') && !/\b(?:emergency|pronto soccorso)\b/.test(name)) {
    const city = placeCity(place);
    const title = city && query.endsWith(' ' + city) ? query.slice(0, -city.length - 1) : query;
    if (title.startsWith('ospedale ') && (name === title || name.startsWith(title + ' '))) return 8;
  }
  if (isSquare(place, name) || (place.kind === 'street' && SQUARE.test(name))) {
    const title = joinInitials(name), typed = joinInitials(query);
    if (title === typed || inNamedCity(typed, title, place) ||
        ('aliases' in place && place.aliases?.some(alias => normalize(alias) === typed || inNamedCity(typed, normalize(alias), place)))) return 10;
    const short = name.replace(SQUARE, '').replace(/^(?:di|del|della|dei|delle|degli) /, '');
    if (inNamedCity(query, short, place)) return 8;
    if (short === query && distance <= NEARBY_DESTINATION_METERS) return distance <= LOCAL_SEARCH_RADIUS_METERS ? 8 : 5.5;
  }
  const published = publishedTitleRank(place, name, query, distance);
  if (published) return published;
  if (distance > NEARBY_DESTINATION_METERS || !LANDMARKS.has(place.category ?? '')) return 0;
  if (name === query) return 8;
  return query.length >= 4 && name.startsWith(query + ' ') ? 5.5 : 0;
}

function distantNamesake(place: Candidate, distance: number, nearest: number) {
  return place.kind === 'area' && MINOR_AREAS.has(place.category ?? '') && distance > nearest + LOCAL_SEARCH_RADIUS_METERS;
}

/** A longer title can displace an exact one only with branch evidence.
 * A reseller or an unrelated business can start with the same words. */
function nearbyBranch(match: Match, title: string, exact: Match | undefined, full: Match[]) {
  const at = (' ' + match.name + ' ').indexOf(' ' + title + ' ');
  const prefix = match.name.slice(0, at).trim();
  const suffix = match.name.slice(at + title.length).trim();
  if (prefix && (!termsFor(prefix) || (!suffix && !title.includes(' ')))) return false;
  if (/^(?:s ?p ?a|s ?r ?l|dal \d{4})$/.test(suffix)) return true;
  if (title.length < 3) return false;
  if (!exact) return !prefix || !suffix;
  const a = match.place, b = exact.place;
  if (suffix) {
    // “Grom Cernaia” supplies Via Cernaia as its own address. Some
    // post offices supply only a town and give the street in the title.
    const address = normalizeAddress(a.address ?? '').split(' ');
    if (suffix.split(' ').every(word => address.includes(word))) return true;
    if (suffix.includes(' ')) {
      const location = titleInCity(suffix);
      return !!location && a.category === b.category && matchesCity(location.city, a) &&
        STREET.has(location.title.split(' ', 1)[0]!);
    }
  }
  // Look for repeated branch labels such as “Conad City” in the same
  // line of business. Two listings for a single pin are insufficient.
  const related = a.category === b.category || ('hierarchy' in a && 'hierarchy' in b &&
    a.hierarchy.some(term => b.hierarchy.includes(term)));
  return related && full.some(other => other.name === match.name && distanceMeters(a.coordinate, other.place.coordinate) >= 70);
}

/** A nearby request prioritizes distance between genuine branches, including
 * descriptive titles (“Conad City”, “Gelateria La Romana”). A match in a
 * different word, a tenant's address or an approximate spelling is weaker. */
function nearbyMatches(matches: Match[], plan: QueryPlan) {
  if (!plan.nearbyName) return matches;
  // Short codes, streets, exact titles and landmarks can bypass the index.
  const close = matches.filter(match => match.distanceMeters <= LOCAL_SEARCH_RADIUS_METERS);
  if (plan.onlyTransit || plan.street >= 0 || plan.locality || plan.cityCenter ||
      plan.categoryTerms.length || close.some(match => match.rank > 6)) return close;
  const title = normalize(plan.nearbyName);
  const full = close.filter(match => match.catalogId && (' ' + match.name + ' ').includes(' ' + title + ' '));
  if (!full.length) {
    // “Grom” should not settle on an incidental “Geom.” in a long name.
    // Still allow short misspellings of the complete title.
    return close.filter(match => match.rank !== 2 || title.length > 4 || !match.name.includes(' '));
  }
  let exact: Match | undefined;
  for (const match of full) if (match.name === title && (!exact || match.distanceMeters < exact.distanceMeters)) exact = match;
  for (const match of full) {
    // At essentially the same corner trust the exact spelling. Two source
    // pins can refer to different entrances without proving a shared branch.
    if (exact && match.distanceMeters + 100 >= exact.distanceMeters) continue;
    if (nearbyBranch(match, title, exact, full)) {
      match.rank = 6;
      match.score = 0;
    }
  }
  return full;
}

/** Two tenants can be assigned effectively the same pin. For adjacent,
 * equally relevant category results at that civic, show useful details
 * first without sharing any fields or changing the measured distances. */
function preferDetails(matches: Match[]) {
  const useful = (place: Candidate) => place.openingHours || dialNumber(place.phone) || placeWebsite(place.website);
  for (let i = 0; i + 1 < matches.length; i++) {
    const first = matches[i]!, second = matches[i + 1]!;
    if (!first.place.address || !second.place.address || second.distance > first.distance + 5 ||
        distanceMeters(first.place.coordinate, second.place.coordinate) > 5 || useful(first.place)) continue;
    const civic = venueAddressKey(first.place.address);
    if (!civic) continue;
    let end = i + 1;
    for (; end < matches.length; end++) {
      const next = matches[end]!;
      if (next.rank !== first.rank || next.score !== first.score || next.distance > first.distance + 5 ||
          distanceMeters(first.place.coordinate, next.place.coordinate) > 5 || venueAddressKey(next.place.address) !== civic) break;
    }
    if (end === i + 1) continue;
    const detailed: Match[] = [], sparse: Match[] = [];
    for (const match of matches.slice(i, end)) (useful(match.place) ? detailed : sparse).push(match);
    matches.splice(i, end - i, ...detailed, ...sparse);
    i = end - 1;
  }
  return matches;
}

function localMatches(query: string, center: Coordinate, catalog = placeCatalog, index?: ReturnType<typeof readIndex>) {
  const plan = resolveSearchName(planQuery(query), index);
  const { normalized: q, categoryTerms } = plan;
  const area = categoryTerms.length ? plan.locality?.locality : undefined;
  const radius = categoryRadius(plan);
  const coverage = catalog === placeCatalog ? localSearchCoverage(area?.coordinate ?? center, radius)
    : getPlaceCoverage(area?.coordinate ?? center, radius, [...catalog.metadata.bounds]);
  if (plan.pin) {
    const groups: PlaceGroup[] = [];
    if (plan.pin.coordinate) {
      const place = pointAsPlace(plan.pin.coordinate);
      place.distanceMeters = distanceMeters(center, place.coordinate);
      groups.push({ place, catalogIds: [] });
    }
    return { groups, coverage, plan };
  }
  if (q.length < 2 || plan.ambiguousLandmark) return { groups: [] as PlaceGroup[], coverage, plan };
  if (catalog === placeCatalog && plan.cityCenter?.id.startsWith('geonames:')) {
    const town = italianTown(plan.cityCenter.words.join(' '));
    if (town) return { groups: [{ place: townPlace(town, center), catalogIds: [] }], coverage, plan };
  }
  // A complete title such as “Bar Roma” has already become a name search.
  if (coverage.extent === "outside") return { groups: [] as PlaceGroup[], coverage, plan };
  if (plan.onlyTransit) {
    // A code or published line still leads the list. Only exact business
    // names (“Linea”, “Gtt”, “Binario 27”), never fuzzy address hits, can
    // share it. Store-shaped codes also find their branches. No geocoder request.
    const matches: Match[] = [];
    const store = possibleStoreName(plan);
    const branch = plan.nearbyName && /^[a-z]{1,2}\d+$/.test(q);
    const scoped = store && q.includes(' ') ? titleInCity(q) : undefined;
    const titles = titleCandidates(q, name => name === q || (store && (name === scoped?.title ||
      (!q.includes(' ') && name.startsWith(q + ' ') && !!(branch || termsFor(name.slice(q.length + 1)))))), index)
      .filter(({ place, name }) => !scoped || name !== scoped.title || matchesCity(scoped.city, place));
    addTitles(matches, titles, center, () => 6);
    const nearby = nearbyMatches(matches, plan);
    nearby.sort((a, b) => a.distance - b.distance);
    return { groups: deduplicateGroups(nearby, LOCAL_RESULT_LIMIT + 1), coverage, plan };
  }
  const compare = (a: Match, b: Match) => b.rank - a.rank || b.score - a.score ||
    a.distance - b.distance || a.place.id.localeCompare(b.place.id);
  const titles: Match[] = [];
  if (area) addTitles(titles, namedPlaceTitles(areaTitles(plan, index)), center, () => 6);
  if (radius && radius > 850 &&
      categoryTerms.some(term => term === 'shopping' || term === 'restaurant' || term === 'bar' || term === 'cafe')) {
    // Keep a further 70 m of contributors around the last visible row.
    // Sparse places need the full area. Exact titles can be beyond the inner circle.
    const near = matchingEntries(index ?? readIndex(), plan, center, LOCAL_RESULT_LIMIT + 1, 850);
    if (near.length > LOCAL_RESULT_LIMIT) {
      near.push(...titles);
      const groups = deduplicateGroups(preferDetails(near.sort(compare)), LOCAL_RESULT_LIMIT + 1);
      const last = groups[LOCAL_RESULT_LIMIT - 1];
      if (groups.length > LOCAL_RESULT_LIMIT && last && distanceMeters(area?.coordinate ?? center, last.place.coordinate) <= 780) {
        return { groups, coverage, plan };
      }
    }
  }
  const matches = plan.onlyRail ? [] : matchingEntries(index ?? readIndex(), plan, center, LOCAL_RESULT_LIMIT + 1);
  matches.push(...titles);
  if (!categoryTerms.length && !plan.onlyRail && !plan.namedDistrict && !plan.cityCenter && !asksForCivic(plan)) {
    // Street and unit rules can alter a business name (“S.p.A.”, “100 E Lode”).
    // Keep an exact spelling as an alternative to the address interpretation.
    const typed = normalize(plan.nearbyName || query);
    // A real venue title can include a street word ("Galleria Sabauda Torino").
    const scoped = typed.includes(' ') && (plan.street < 0 || !plan.tokens.some(isCivic)) ? titleInCity(typed) : undefined;
    const title = scoped?.title ?? typed;
    if (title.length >= 2 && title !== q && !STREET.has(title)) {
      const word = title.split(' ').find(word => word.length >= 2 && !termsFor(word)) ?? title;
      const titles = titleCandidates(word, name => name === title, index);
      addTitles(matches, titles, center, place => !scoped || matchesCity(scoped.city, place) ? 6 : 0);
    }
  }
  if (categoryTerms.includes('mall') && plan.city) {
    // “Centro Commerciale Lingotto Torino” still names the actual centre.
    for (const match of matches) if (inNamedCity(q, match.name, match.place)) match.rank = 6;
  }
  if (catalog === placeCatalog) {
    matches.push(...osmAddressMatches(plan, center));
    addNamedSquares(matches, plan, center);
    addNamedCenters(matches, plan, center);
    addNamedParks(matches, plan, center);
  }
  if (!categoryTerms.length && (plan.onlyRail || q.length >= 3)) {
    for (const candidate of LOCALITIES) {
      const key = candidate.words.join(" ");
      const exact = key === q || key === plan.namedDistrict;
      if (exact || (key.startsWith(q) && q.length >= 4)) {
        // The neighbourhood catalogue can abbreviate the same mapped node.
        // Keep the address index's full name, municipality and provenance.
        const id = candidate.id.replace(/^osm:node:/, 'osm:N:');
        const mapped = matches.find(item => item.place.id === id);
        if (mapped) {
          mapped.rank = Math.max(mapped.rank, exact ? 7 : 4.5);
          continue;
        }
        const place = localityPlace(candidate, center);
        matches.push({ place, name: key, rank: exact ? 7 : 4.5, score: 0, distance: 0, distanceMeters: place.distanceMeters! });
      }
    }
    // The station board row stands for the mapped station and its other labels.
    const rails = railMatches(plan, center);
    for (let i = matches.length - 1; i >= 0; i--) if (rails.some(rail => sameStation(rail, matches[i]!))) matches.splice(i, 1);
    matches.push(...rails);
    let nearest = Infinity;
    for (const item of matches) {
      const rank = item.place.id.startsWith('rail:') ? 10 : landmarkRank(item.place, item.name, q, item.distanceMeters);
      if (rank) {
        // An indexed alias can match the same result twice. Once the title
        // is established, distance breaks ties between namesakes.
        if (rank === PUBLISHED_TITLE_RANK) item.score = 0;
        item.rank = Math.max(item.rank, rank);
        nearest = Math.min(nearest, item.distanceMeters);
      }
    }
    for (const item of matches) {
      if (distantNamesake(item.place, item.distanceMeters, nearest)) item.rank = 5;
    }
  }
  const nearby = nearbyMatches(matches, plan);
  nearby.sort(compare);
  if (catalog === placeCatalog && !categoryTerms.length && !plan.onlyRail && plan.nearbyName === undefined &&
      !plan.nearMe && !plan.namedDistrict && !plan.cityCenter) {
    const town = italianTown(q);
    if (town) {
      const place = townPlace(town, center);
      if (!nearby.some(match => sameTown(place, match.place))) {
        // A station, neighbourhood or shop may have exactly the name of a
        // distant town. Keep both in reach, especially for short names.
        const first = nearby[0];
        const local = first && first.distanceMeters <= NEARBY_DESTINATION_METERS &&
          ((first.rank >= 8 && isSquare(first.place, first.name)) ||
            (normalize(first.place.name) === q && (place.category === 'town' ||
              first.place.kind === 'area' || first.place.category === 'station')));
        nearby.splice(local ? 1 : 0, 0, { place, name: normalize(place.name), rank: 7, score: 0,
          distance: place.distanceMeters!, distanceMeters: place.distanceMeters! });
      }
    }
  }
  // One extra group tells the UI the list is capped. Still collect all providers of displayed rows.
  return { groups: deduplicateGroups(categoryTerms.length ? preferDetails(nearby) : nearby, LOCAL_RESULT_LIMIT + 1), coverage, plan };
}
function materialize(catalog: PlaceCatalog, id: string) {
  return catalog === placeCatalog && id.startsWith('osm:') ? osmVenues().materialize(id) : catalog.materialize(id);
}

function limitedPlaces(groups: PlaceGroup[], limit: number, catalog: PlaceCatalog) {
  return {
    places: groups.slice(0, limit).map(({ place, catalogIds }) => {
      // Cap complete result groups first; only displayed duplicates need full source objects.
      const contributors = catalogIds.map((id) => materialize(catalog, id)).filter((item): item is CatalogPlace => Boolean(item));
      const full = contributors.find((item) => item.id === place.id);
      const result = { ...full, ...place, coordinate: { ...place.coordinate }, attributions: [...place.attributions],
        ...(place.amenity ? { amenity: { ...place.amenity } } : {}),
        ...(full ? { hierarchy: contributors.length === 1 ? full.hierarchy
          : [...new Set(contributors.flatMap(item => item.hierarchy))] } : {}) };
      if (contributors.length) {
        if ('aliases' in result) delete result.aliases;
        result.provenance = contributors.flatMap((item) => item.provenance);
        // Keep upstream timestamp strings intact, including those with no stated timezone.
        result.dataUpdatedAt = contributors.reduce((latest, item) => (item.dataUpdatedAt ?? '') > latest ? item.dataUpdatedAt! : latest, '');
        const corrections = [...new Map(contributors.flatMap((item) => item.fieldCorrections ?? [])
          .map((correction) => [JSON.stringify(correction), correction] as const)).values()];
        const applied = corrections.filter((correction) => result[correction.field] === correction.value);
        const unusedNotices = new Set(corrections.filter((correction) => result[correction.field] !== correction.value).map(correctionAttribution));
        const appliedNotices = new Set(applied.map(correctionAttribution));
        result.attributions = result.attributions.filter((notice) => !unusedNotices.has(notice) || appliedNotices.has(notice));
        delete result.fieldCorrections;
        if (applied.length) result.fieldCorrections = applied;
      }
      return result;
    }),
    resultLimit: limit, truncated: groups.length > limit,
  };
}

function localResult(matches: ReturnType<typeof localMatches>, catalog = placeCatalog): SearchResult {
  if (matches.plan.pin) return {
    ...limitedPlaces(matches.groups, LOCAL_RESULT_LIMIT, catalog),
    warnings: matches.plan.pin.warning ? [matches.plan.pin.warning] : [],
    source: COORDINATE_SOURCE, coverage: matches.coverage,
  };
  const sources = matches.plan.onlyRail ? [] : ['Overture Places locale'];
  const area = matches.plan.locality?.locality;
  const townArea = area?.id.startsWith('geonames:') ? area : undefined;
  if (townArea || matches.groups.some(item => item.place.id.startsWith('geonames:'))) sources.push('GeoNames');
  if (area?.kind === 'landmark' || matches.plan.ambiguousLandmark || (matches.plan.city && !townArea) ||
      matches.groups.some(item => item.place.source.includes(OSM_SOURCE))) sources.push(OSM_SOURCE);
  if (matches.plan.onlyRail || area?.kind === 'station' || matches.groups.some(item => item.place.id.startsWith('rail:'))) sources.push('Transitous');
  if ((area && area.kind !== 'station' && area.kind !== 'landmark' && area !== matches.plan.city) ||
      matches.groups.some(item => item.place.id.startsWith('locality:'))) sources.push('OpenStreetMap (quartieri)');
  const warnings: string[] = [];
  if (townArea && matches.coverage.extent === 'outside' && matches.groups.length) {
    warnings.push('Solo luoghi con questo nome. La ricerca in zona non copre ' + townArea.name + '.');
  }
  if (matches.plan.ambiguousLandmark) warnings.push(matches.plan.city
    ? 'Più luoghi con questo nome nel comune. Prova un nome più preciso.'
    : 'Ci sono più luoghi con questo nome. Aggiungi il comune.');
  const town = matches.plan.cityCenter;
  if (town && matches.groups[0]?.place.name === town.name) warnings.push('Non trovo il centro esatto. Mostro ' + town.name + '.');
  if (matches.plan.hoursUnavailable) {
    const pharmacy = matches.plan.categoryTerms.includes('pharmacy');
    if (!matches.groups.length) warnings.push(pharmacy ? 'Turni e orari non verificati.' : 'Orari non verificati.');
    else warnings.push(pharmacy
      ? "Nessun filtro per orario. Turni e orari non verificati. Chiama prima di partire."
      : "Nessun filtro per orario. Verifica l’apertura prima di partire.");
  }
  if (matches.plan.categoryTerms.includes('supermarket') && !matches.plan.storeName && matches.groups.length) {
    warnings.push("Sono inclusi anche negozi di alimentari.");
  }
  return {
    ...limitedPlaces(matches.groups, LOCAL_RESULT_LIMIT, catalog),
    warnings,
    source: sources.join(' · '), coverage: { ...matches.coverage, bounds: [...matches.coverage.bounds] },
  };
}

/** The same local search over an injected catalog, used to validate package boundaries and migrations. */
export function createLocalPlaceSearch(catalog: PlaceCatalog) {
  const { entries } = catalog;
  const searchIndex = buildIndex({
    ...catalog, metadata: { ...catalog.metadata, count: entries.length },
    at: row => entries[row]!,
    latitude: row => entries[row]!.coordinate.latitude,
    longitude: row => entries[row]!.coordinate.longitude,
  });
  return (query: string, center: Coordinate): SearchResult => localResult(localMatches(query, center, catalog, [searchIndex]), catalog);
}

export function searchLocalResult(query: string, center: Coordinate): SearchResult {
  return localResult(localMatches(query, center));
}

export function searchLocalPlaces(query: string, center: Coordinate): Place[] {
  return searchLocalResult(query, center).places;
}
const TRANSPORT_TAGS = new Set(['station', 'halt', 'bus_stop', 'tram_stop', 'bus_station', 'subway_entrance', 'platform', 'Fermata', 'Fermata GTT']);
const FACILITY_TAGS = new Set(['atm', 'bank', 'parking', 'bicycle_parking', 'bicycle_repair_station', 'charging_station',
  'fuel', 'car_wash', 'drinking_water', 'toilets', 'board', 'dormitory', 'pharmacy', 'non_dispensing']);

/** Use the same contacts, conflicts and source credits in every entry point. */
export function materializeBusiness(candidate: ReturnType<typeof exactNearbyBusinesses>[number]): Place | undefined {
  return candidate.catalogIds
    ? limitedPlaces(deduplicateGroups([candidate]), 1, placeCatalog).places[0]
    : materialize(placeCatalog, candidate.place.id);
}

/**
 * A map tap must remain immediate, even during startup. Enrich a uniquely identified venue
 * only when the index is already available. Keep the coordinate the user actually tapped.
 */
export function enrichMapPlace(place: Place): Place {
  if ((place.kind && place.kind !== 'place') || TRANSPORT_TAGS.has(place.category ?? '')) return place;
  const nearby = exactNearbyBusinesses(place.name, place.coordinate);
  let candidate = nearby.length === 1 ? nearby[0] : undefined;
  // A rendered ATM can share its title with the bank next door. Require
  // both a unique mapped service and a point coincident with its label.
  if (!candidate && place.category && nearby.length > 1 && nearby.every(item => item.place.id.startsWith('osm:'))) {
    const same = nearby.filter(item => item.place.category === place.category);
    if (same.length === 1 && distanceMeters(place.coordinate, same[0]!.place.coordinate) < 3) candidate = same[0];
  }
  if (!candidate) return place;
  const mapped = candidate.place.category;
  const pharmacy = place.category === 'pharmacy' && (mapped === 'non_dispensing' || mapped === 'drugstore');
  if (!pharmacy && place.category && mapped && mapped !== place.category &&
      (FACILITY_TAGS.has(place.category) || FACILITY_TAGS.has(mapped))) return place;
  const business = materializeBusiness(candidate);
  if (!business) return place;
  for (const key of ['address', 'phone', 'website'] as const) {
    const current = place[key], incoming = business[key];
    if (current && incoming && current !== incoming) return place;
  }
  return {
    ...business, name: place.name, coordinate: { ...place.coordinate },
    address: place.address || business.address, category: pharmacy ? business.category : place.category || business.category,
    phone: place.phone || business.phone, website: place.website || business.website,
    source: business.source + ' + ' + place.source, attributions: [...new Set([...business.attributions, ...place.attributions])],
  };
}

/** Nearby namesakes can still be distinct branches or services. */
export function deduplicatePlaces(input: readonly (Place | PlaceSearchEntry)[]): Place[] {
  return deduplicateGroups(input.map((place) => ({ place, catalogIds: [] }))).map((group) => group.place);
}

/** Separate street ways and the named piazza can be a block apart. Show the
 * piazza itself without borrowing any fields from the surrounding streets. */
function redundantSegments(input: readonly GroupInput[]) {
  const squares = new Map<string, Candidate[]>();
  const parks = new Map<string, Candidate[]>();
  const segments = new Set<Candidate>();
  for (const { place } of input) {
    if (place.category === 'park' && /^osm:[WR]:/.test(place.id)) {
      const name = normalize(place.name);
      parks.set(name, [...(parks.get(name) ?? []), place]);
      continue;
    }
    if (place.category !== 'square' && place.category !== 'attraction') continue;
    const name = joinInitials(normalize(place.name));
    if (SQUARE.test(name)) squares.set(name, [...(squares.get(name) ?? []), place]);
  }
  // Prefer the mapped park area over separate, identically named point
  // labels. Named sections and actual entrances keep their own identity.
  if (parks.size) for (const { place } of input) {
    if (place.category !== 'park' || !place.id.startsWith('osm:N:')) continue;
    if (parks.get(normalize(place.name))?.some(park => isParkLabel(place, park))) segments.add(place);
  }
  if (squares.size) for (const { place } of input) {
    if (place.kind !== 'street') continue;
    const named = squares.get(joinInitials(normalize(place.name)));
    if (named?.some(square => {
      if (square.id === place.id) return true;
      const streetCity = placeCity(place), squareCity = placeCity(square);
      const distance = distanceMeters(square.coordinate, place.coordinate);
      return streetCity && squareCity ? streetCity === squareCity && distance <= 300 : distance <= 150;
    })) {
      segments.add(place);
    }
  }
  return segments;
}

/** “Reggia di Venaria Reale” and “Reggia di Venaria” are one castle: the last word
 * only repeats the end of the town's name. The title without it groups both. */
function withoutTown(name: string, place: Candidate) {
  const words = name.split(' ');
  const city = placeCity(place), last = words.at(-1)!;
  return words.length > 2 && !!city && (city === last || city.endsWith(' ' + last)) ? words.slice(0, -1).join(' ') : undefined;
}

function deduplicateGroups(input: readonly GroupInput[], limit = Infinity): PlaceGroup[] {
  const results: PlaceGroup[] = [];
  const byId = new Map<string, PlaceGroup>();
  const byName = new Map<string, PlaceGroup[]>();
  const segments = redundantSegments(input);
  for (const item of input) {
    const { place } = item;
    if (segments.has(place)) continue;
    const normalized = place.amenity?.unnamed ? '' : item.name ?? normalize(place.name);
    const kind = isSquare(place, normalized) ? 'square' : isShoppingCenter(place) ? 'mall'
      : place.category && TRANSPORT_TAGS.has(place.category) ? place.category : place.kind ?? 'place';
    const short = kind === 'place' && normalized ? withoutTown(normalized, place) : undefined;
    const name = kind + ':' + (short ?? (normalized || place.id));
    const same = byId.get(place.id);
    // A mapped square can be both a street geometry and a named destination.
    // Prefer the higher-ranked interpretation without transferring unrelated details.
    if (same && (same.place.kind ?? 'place') !== (place.kind ?? 'place')) continue;
    // Different parts of a large shopping centre can have separate pins.
    // Show one result without transferring addresses, hours or contacts.
    if (kind === 'mall' && !same && byName.get(name)?.some(({ place: other }) =>
      distanceMeters(other.coordinate, place.coordinate) <= 160 && addressesCompatible(other, place))) continue;
    const nearby = byName.get(name)?.filter(({ place: candidate }) => {
      // The local indexes have already reconciled unambiguous cross-source businesses.
      // Do not undo a rejected match when grouping the final display rows.
      if (kind === 'place' && (candidate.source.includes(OSM_SOURCE) !== place.source.includes(OSM_SOURCE))
        && (candidate.id.startsWith('overture:') || place.id.startsWith('overture:'))
        && ![candidate.source, place.source].some(source => source.startsWith('Photon'))) return false;
      // An ATM and its bank or a supermarket and its parking lot can share
      // a name and a pin. Never borrow the other's hours or contact details.
      if (kind === 'place' && candidate.id.startsWith('osm:') && place.id.startsWith('osm:') &&
          separateFacilities(candidate, place)) return false;
      // Large sites such as a castle can be mapped twice, once with the town in the title.
      const titled = !!(short ?? withoutTown(normalize(candidate.name), candidate));
      if (titled && candidate.category !== place.category) return false;
      return distanceMeters(candidate.coordinate, place.coordinate) < (titled ? 150 : 70) && addressesCompatible(candidate, place);
    });
    // An unnumbered Photon hit between two branches cannot supply either shop's details.
    const coincident = nearby && nearby.length > 1 && place.source.startsWith('Photon')
      ? nearby.filter(group => distanceMeters(group.place.coordinate, place.coordinate) < 3) : undefined;
    const existing = same ?? (nearby?.length === 1 ? nearby[0] : coincident?.length === 1 ? coincident[0] : undefined);
    if (!existing && results.length >= limit) continue;
    const catalogIds = item.catalogIds ?? (item.catalogId ? [item.catalogId] : []);
    if (!existing) {
      const next: PlaceGroup = { place: { ...place, coordinate: { ...place.coordinate }, attributions: [...place.attributions] }, catalogIds: [...catalogIds] };
      if (item.distanceMeters !== undefined) next.place.distanceMeters = item.distanceMeters;
      // The street index can verify aliases such as "XX" for "Venti".
      // Keep that evidence through both grouping passes, off the public Place.
      if (place.kind === 'address' || place.kind === 'street') next.rank = item.rank;
      results.push(next);
      byId.set(place.id, next);
      for (const id of catalogIds) byId.set(id, next);
      const sameName = byName.get(name) ?? [];
      sameName.push(next);
      byName.set(name, sameName);
    } else {
      byId.set(place.id, existing);
      if (existing.place.id.startsWith('rail:')) continue;
      for (const id of catalogIds) byId.set(id, existing);
      existing.catalogIds = [...new Set([...existing.catalogIds, ...catalogIds])];
      existing.place.attributions = [
        ...new Set([...existing.place.attributions, ...place.attributions]),
      ];
      if (!existing.place.conflictingContacts) {
        existing.place.website ||= place.website;
        existing.place.phone ||= place.phone;
      }
      existing.place.address ??= place.address;
      existing.place.openingHours ??= place.openingHours;
      if (!existing.place.source.includes(place.source))
        existing.place.source += ` + ${place.source}`;
    }
  }
  return results;
}
type PhotonResponse = {
  features: {
    geometry: { coordinates: number[] };
    properties: Record<string, string | number>;
  }[];
};
const AREA_TYPES = new Set(["city", "district", "locality", "county", "state", "country"]);
/** One Photon feature as a result, labelled as a venue, civic address, street or area. */
function photonPlace(feature: PhotonResponse["features"][number], center: Coordinate): Place[] {
  if (!Array.isArray(feature?.geometry?.coordinates) || feature.geometry.coordinates.length < 2) return [];
  const p = feature.properties ?? {};
  const text = (value: unknown) => typeof value === "number" || typeof value === "string" ? String(value).trim() : "";
  const coordinate = { longitude: feature.geometry.coordinates[0]!, latitude: feature.geometry.coordinates[1]! };
  if (!validCoordinate(coordinate) || !text(p.osm_type) || !text(p.osm_id)) return [];
  const key = text(p.osm_key), value = text(p.osm_value), type = text(p.type);
  const street = [text(p.street), text(p.housenumber)].filter(Boolean).join(" ");
  const locality = [text(p.postcode), text(p.city)].filter(Boolean).join(" ");
  const kind: PlaceKind = !p.name && (type === "house" || value === "house") && p.housenumber ? "address"
    // Only Photon's street type is a street: named highway objects include bus stops (type "house").
    : key === 'place' && value === 'square' ? 'place' : type === "street" ? "street"
      : key === "place" || key === "boundary" || AREA_TYPES.has(type) ? "area" : "place";
  const name = text(p.name) || (kind === "address" ? street : "") || text(p.street) || text(p.city);
  if (!name) return [];
  const district = p.district === p.city ? "" : text(p.district);
  const address = kind === "address" ? locality : kind === "street" ? [district, locality].filter(Boolean).join(", ")
    : kind === "area" ? [name === text(p.city) ? '' : locality, text(p.state), text(p.country)].filter(Boolean).join(', ')
    : [street, locality].filter(Boolean).join(", ");
  return [{
    kind, id: `osm:${text(p.osm_type)}:${text(p.osm_id)}`, name, coordinate,
    category: kind === "address" ? "house" : value, address,
    source: "Photon / OpenStreetMap", attributions: ["© OpenStreetMap contributors · ODbL"],
    distanceMeters: distanceMeters(center, coordinate),
  }];
}

const PHOTON_CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; places: Place[] }>();
/** One rate-limited, cached Photon lookup; the same text and rounded bias reuse the answer for five minutes. */
async function photon(text: string, bias: Coordinate, signal?: AbortSignal): Promise<Place[]> {
  const key = `${normalizeAddress(text)}:${bias.latitude.toFixed(3)}:${bias.longitude.toFixed(3)}`;
  const cached = cache.get(key);
  if (cached && performance.now() - cached.at < PHOTON_CACHE_MS) return cached.places;
  const params = new URLSearchParams({ q: text, lat: String(bias.latitude), lon: String(bias.longitude), limit: "12" });
  const result = await request(
    () => fetchJSON<PhotonResponse>(providerUrl('photon', `/api/?${params}`), { signal }, 'photon'),
    signal,
  );
  const places = parseServiceData('photon', () => {
    if (!Array.isArray(result?.features))
      throw new ServiceError("Risposta non valida dalla ricerca online.", "invalid");
    const valid = result.features.slice(0, 12).flatMap((feature) => photonPlace(feature, bias));
    if (result.features.length && !valid.length) throw new ServiceError("Risposta non valida dalla ricerca online.", "invalid");
    return valid;
  });
  if (cache.size > 80) cache.clear();
  checkAbort(signal);
  cache.set(key, { at: performance.now(), places });
  return places;
}

/** The query without its neighbourhood words, keeping the typed spelling when it splits the same way. */
function withoutLocality(query: string, plan: QueryPlan): string {
  const span = plan.locality!;
  const raw = query.trim().split(/\s+/);
  const keep = raw.length === plan.tokens.length
    ? raw.filter((_, i) => i < span.start || i >= span.end)
    : plan.tokens.filter((_, i) => i < span.start || i >= span.end);
  return keep.filter((word, i) => !FILLER_WORDS.has(normalize(word)) || i > 0 && i < keep.length - 1).join(" ");
}

// Within the same strong match, the nearest wins. For the weaker matches keep each source's
// original ordering, with the first three of each on the first page even when the list is capped.
const PRIORITY = {
  civicWithCity: 13, civic: 12, area: 11, streetOrStation: 10, streetAlias: 9, boundary: 9, atAddress: 8,
  exactName: 7, streetSuggestion: 6, local: 5, online: 4, moreLocal: 3, moreOnline: 2, otherCivic: 1,
} as const;

/** A city supplied after the street or number should beat a nearer street of the same name. */
function requestedCity(named: string, query: string, address?: string | null): boolean {
  if (!address || !query.startsWith(named + ' ')) return false;
  const suffix = query.slice(named.length + 1).replace(/^(?:a|in|di) /, '');
  return (' ' + normalize(address) + ' ').includes(' ' + suffix + ' ');
}

function confirmedCivic(group: PlaceGroup, plan: QueryPlan) {
  return (group.rank ?? 0) >= MAPPED_CIVIC_RANK || matchesCivic(group.place, plan);
}

/** Photon may return a street on another continent containing just one
 * word of a restaurant name. Require stronger evidence only once the
 * query already has an answer. Keep alternative spellings as a fallback. */
function relevantSuggestions(online: Place[], local: PlaceGroup[], plan: QueryPlan) {
  if (!online.length) return online;
  const known = (place: Place) => local.some(group => group.place.id === place.id || group.catalogIds.includes(place.id));
  if (asksForCivic(plan)) {
    // An unqualified distant civic is a fallback. Avoid hiding alternatives
    // around the map centre unless there is a closer match or a named town.
    const qualified = !isCivic(plan.tokens.at(-1)!);
    const resolved = local.some(group => (qualified || (group.place.distanceMeters ?? Infinity) <= NEARBY_DESTINATION_METERS) &&
      confirmedCivic(group, plan)) || online.some(place => matchesCivic(place, plan));
    if (!resolved) return online;
    return online.filter(place => known(place) ||
      (place.kind !== 'street' && (place.kind !== 'address' || matchesCivic(place, plan))));
  }
  if (plan.street >= 0 || plan.locality || plan.tokens.some(isCivic)) return online;
  const terms = plan.tokens.filter((_, i) => plan.required[i]);
  if (terms.some(term => term.length < 3) || new Set(terms).size < 2) return online;
  const title = terms.join(' ');
  const resolved = local.some(({ place }) => {
    if ((place.distanceMeters ?? Infinity) > NEARBY_DESTINATION_METERS) return false;
    const name = normalize(place.name).split(' ').filter(word => !FILLER_WORDS.has(word)).join(' ');
    return title === name || inNamedCity(title, name, place) || (local.length === 1 && nameTypo(title, name));
  });
  if (!resolved) return online;
  return online.filter(place => {
    const name = normalize(place.name);
    if (!name || known(place)) return true;
    const words = (name + ' ' + normalize(place.address ?? '')).split(' ');
    let typo = false;
    return terms.every(term => {
      if (words.some(word => word.startsWith(term)) || termsFor(term)?.includes(place.category ?? '')) return true;
      if (typo || !words.some(word => oneTypo(term, word))) return false;
      typo = true;
      return true;
    });
  });
}

/** Merge duplicates locally first so a Photon hit can never discard a shop's contact records. */
function combinedResults(local: PlaceGroup[], online: Place[], plan: QueryPlan, inCoverage: boolean) {
  const { normalized, tokens, street } = plan;
  // Keep the geocoder's own settlement ID when both datasets identify
  // the same town. Never copy a contact or a coordinate between them.
  const retained = local.filter(({ place }) => !place.id.startsWith('geonames:') || !online.some(hit => sameTown(place, hit)));
  const groups = deduplicateGroups([...retained, ...online.map(place => ({ place }))]);
  const remote = new Set(online.map(place => place.id));
  const civic = asksForCivic(plan);
  const expectsHouse = civic || (street !== 0 && tokens.some((token, i) => i > 0 && isCivic(token)));
  let nearest = Infinity;
  // A nearby local place containing every query word outranks a distant online namesake
  // ("ospedale valdese" in Turin before Ospedale Valdese in another valley).
  const nearbyLocal = Math.min(...retained.filter(({ place }) => tokens.every(token => normalize(place.name).includes(token)))
    .map(({ place }) => place.distanceMeters ?? Infinity));
  let closestCivic: { distance: number; city: string } | undefined;
  const candidates = groups.map(group => {
    const { place } = group;
    // A numeral left out of the query still names the same street (“Corso Vittorio Emanuele 12”).
    const named = withoutNumeral(normalizeAddress(place.name), normalized);
    const distance = place.distanceMeters ?? Infinity;
    const destination = expectsHouse ? centerRank(place, named, normalized) : landmarkRank(place, named, normalized, distance);
    if (destination || (inCoverage && place.id.startsWith('rail:'))) nearest = Math.min(nearest, distance);
    const atCivic = civic && confirmedCivic(group, plan);
    if (atCivic && (!closestCivic || distance < closestCivic.distance)) {
      const city = placeCity(place);
      if (city) closestCivic = { distance, city };
    }
    return { group, named, destination, atCivic };
  });
  function rank({ group: { place, rank: mappedRank }, named, destination, atCivic }: typeof candidates[number], index: number) {
    if (place.id.startsWith('geonames:')) return index === 0 ? PRIORITY.area : PRIORITY.exactName;
    const exact = !!named && named === normalized;
    const inQuery = exact || normalized.startsWith(named + ' ');
    if (civic) {
      if (atCivic) {
        if (place.kind === 'address' && !distantCivic(place.distanceMeters ?? Infinity, placeCity(place), closestCivic)) {
          return inQuery ? PRIORITY.civicWithCity : PRIORITY.civic;
        }
        return PRIORITY.atAddress;
      }
      if (place.kind === 'address') return mappedRank ? PRIORITY.streetSuggestion : PRIORITY.otherCivic;
    } else if (place.kind === 'address' && expectsHouse) {
      if (mappedRank && mappedRank >= MAPPED_CIVIC_RANK) return mappedRank;
      if (requestedCity(named, normalized, place.address)) return PRIORITY.civicWithCity;
      if (inQuery || normalized.endsWith(' ' + named) || (street < 0 && named.endsWith(' ' + normalized))) return PRIORITY.civic;
      // Preserve apartment numbers as published. An address sharing only the house number
      // (Via Ventimiglia 224 for Via Nizza 224) is not evidence that the street matched.
      if (named.startsWith(normalized + ' ')) return PRIORITY.streetOrStation;
    }
    if (place.kind === 'area' && exact) {
      if (distantNamesake(place, place.distanceMeters ?? Infinity, nearest)) return PRIORITY.online;
      return place.category === 'administrative' ? PRIORITY.boundary : PRIORITY.area;
    }
    if (place.kind === 'area' && requestedCity(named, normalized, place.address)) return PRIORITY.area;
    if (place.kind === 'street' && street === 0 && !expectsHouse && inQuery) {
      return requestedCity(named, normalized, place.address) ? PRIORITY.civicWithCity : PRIORITY.streetOrStation;
    }
    if (place.kind === 'street' && mappedRank === MAPPED_STREET_RANK) return PRIORITY.streetAlias;
    if (place.id.startsWith('rail:') && (exact || (inCoverage && (named.endsWith(' ' + normalized) || normalized.startsWith('staz'))))) {
      return PRIORITY.streetOrStation;
    }
    if (remote.has(place.id) && (place.distanceMeters ?? Infinity) > nearbyLocal + LOCAL_SEARCH_RADIUS_METERS) return PRIORITY.online;
    if (destination) return destination;
    if (exact && place.category !== 'bus_stop' && place.category !== 'tram_stop' && place.category !== 'platform') return PRIORITY.exactName;
    if (!remote.has(place.id)) return inCoverage && index < 3 ? PRIORITY.local : PRIORITY.moreLocal;
    if (place.kind === 'street' && street === 0 && !expectsHouse) return PRIORITY.streetSuggestion;
    return !inCoverage || index - local.length < 3 ? PRIORITY.online : PRIORITY.moreOnline;
  }
  return candidates.map((candidate, index) => ({ group: candidate.group, rank: rank(candidate, index) }))
    .sort((a, b) => b.rank - a.rank || (a.rank >= PRIORITY.exactName ? (a.group.place.distanceMeters ?? Infinity) - (b.group.place.distanceMeters ?? Infinity) : 0))
    .map(item => item.group);
}

export interface PreparedPlaceSearch {
  local: SearchResult;
  /** Absent for category, transit, empty and local-only searches, even when a cached result exists. */
  online?: (signal?: AbortSignal) => Promise<SearchResult>;
}

/** Prepare once per edit and reuse the exact same candidate groups when Photon answers. */
export function preparePlaceSearch(query: string, center: Coordinate, policy: SearchPolicy): PreparedPlaceSearch {
  const q = query.trim();
  const matches = localMatches(q, center);
  const local = localResult(matches);
  if (policy === 'local-only' || !onlineEligible(matches.plan)) return { local };
  return { local, online: signal => searchOnline(q, { center, signal }, matches, local) };
}

export async function searchPlaces(query: string, options: SearchOptions): Promise<SearchResult> {
  checkAbort(options.signal);
  const search = preparePlaceSearch(query, options.center, options.policy ?? 'local-and-online');
  if (!search.online) return search.local;
  try {
    return await search.online(options.signal);
  } catch (error) {
    checkAbort(options.signal);
    if (!search.local.places.length) throw error;
    return { ...search.local, warnings: ["Ricerca online non disponibile. Solo risultati locali."] };
  }
}

/**
 * Local results plus Photon for names and addresses when online search is allowed. When
 * Photon finds nothing for a query that names a known neighbourhood ("Eataly Lingotto"), one more
 * lookup sends only the remaining words, biased to that neighbourhood's public OSM node instead of
 * the map centre, and keeps answers inside its approximate radius.
 */
async function searchOnline(
  q: string,
  options: SearchOptions,
  matches: ReturnType<typeof localMatches>,
  local: SearchResult,
): Promise<SearchResult> {
  checkAbort(options.signal);
  const { plan } = matches;
  // The map centre may be a recent device fix, a saved pin or a route
  // endpoint. Photon only needs the surrounding area. Keep precise ranking
  // here and use the same coarse grid for both the URL and the cache.
  const areaBias = {
    latitude: Number(options.center.latitude.toFixed(2)),
    longitude: Number(options.center.longitude.toFixed(2)),
  };
  let online = await photon(expandStreets(q), areaBias, options.signal);
  const remaining = plan.locality && plan.street < 0 ? withoutLocality(q, plan) : "";
  if (!online.length && plan.locality && normalize(remaining).length >= 2) {
    const area = plan.locality.locality;
    online = (await photon(remaining, area.coordinate, options.signal))
      .filter((place) => distanceMeters(place.coordinate, area.coordinate) <= area.radiusMeters);
  }
  checkAbort(options.signal);
  online = online.map((place) => ({ ...place, distanceMeters: distanceMeters(options.center, place.coordinate) }));
  online = relevantSuggestions(online, matches.groups, plan);
  // Photon's mapped station repeats the published station board row, which also opens departures.
  const rails = matches.groups.filter(group => group.place.id.startsWith('rail:'))
    .map(group => ({ name: normalize(group.place.name), place: group.place }));
  if (rails.length) online = online.filter(place => !rails.some(rail => sameStation(rail, { name: normalize(place.name), place })));
  // Keep the index's source, result limit and ranking when Photon adds nothing.
  if (!online.length) return local;
  const merged = combinedResults(matches.groups, online, plan, matches.coverage.centerInside);
  const approximateCivic = !local.places.length && asksForCivic(plan) && !online.some(place => matchesCivic(place, plan));
  return {
    ...limitedPlaces(merged, ONLINE_RESULT_LIMIT, placeCatalog),
    warnings: approximateCivic ? ['Civico non confermato online.'] : [],
    source: local.source + " · Photon / OpenStreetMap",
    coverage: matches.coverage,
  };
}
