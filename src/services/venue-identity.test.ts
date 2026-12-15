import test from 'node:test';
import assert from 'node:assert/strict';
import { matchingVenue } from './venue-identity';
import { buildIndex, matchingEntries, pairIndexes } from './place-index';
import { planQuery } from './search-language';
import type { PlaceSearchEntry } from './place-catalog';
import { distanceMeters, normalize } from './geo';
import { osmVenues } from './osm-venues';
import { reviewSavedContacts } from './saved-contacts';
import { savedPlace } from './saved-place';
import { enrichMapPlace, preparePlaceSearch, searchLocalPlaces } from './search';

const center = { latitude: 45.0703, longitude: 7.6869 };
const other = { latitude: 45.07032, longitude: 7.68689 };
function listing(id: string, changes: Partial<PlaceSearchEntry> = {}) {
  const place: PlaceSearchEntry = {
    id, coordinate: center, name: 'Bar Primavera', source: id, category: 'bar', hierarchy: ['food_and_drink'],
    attributions: [id], address: 'Via Po 10d, Torino', ...changes,
  };
  return { name: normalize(place.name), place };
}

test('two sources are one venue with the same name, line of business, town and civic within 50 m', () => {
  const business = listing('one', { phone: '+39 011 1234567', website: 'https://www.one.example' });
  const mapped = listing('two', { coordinate: other, name: 'Primavera', phone: '0111234567',
    address: 'V. Po, 10/D, 10123 Torino', website: 'http://one.example/main', openingHours: 'Mo-Fr 10:00-14:00' });
  const combined = matchingVenue(business, mapped)!;
  assert.equal(combined.id, business.place.id);
  assert.equal(combined.openingHours, mapped.place.openingHours);
  assert.equal(combined.phone, business.place.phone);
  assert.equal(combined.website, business.place.website);
  assert.deepEqual(combined.attributions, ['one', 'two']);
  assert.ok(!combined.conflictingContacts);
  // A missing letter, street or civic is not a conflict. Pins up to 50 m apart can be one storefront.
  for (const change of [
    { address: 'Via Po 10, Torino' }, { address: 'Torino' }, { address: null }, { category: 'cafe' },
    { coordinate: { ...center, latitude: center.latitude + 0.0004 } },
  ]) assert.ok(matchingVenue(business, listing('two', change)), JSON.stringify(change));
  // A shortened title needs the same civic or phone.
  assert.ok(matchingVenue(business, listing('two', { name: 'Primavera', address: 'Via Po 10/D, Torino' })));
  for (const change of [
    { name: 'Primavera Blu' }, { address: 'Via Po 10e, Torino' }, { address: 'Via Po 12, Torino' },
    { address: 'Via Po 10d/3, Torino' }, { address: 'Via Po 10d, Moncalieri' }, { category: 'pharmacy', hierarchy: [] },
    { category: 'atm', hierarchy: [] }, { name: 'Primavera', address: 'Torino', phone: undefined },
    { coordinate: { ...center, latitude: 45.071 } }, { amenity: { unnamed: true as const } },
  ]) assert.equal(matchingVenue(business, listing('two', change)), undefined, JSON.stringify(change));
  const disputed = matchingVenue(business, listing('two', { phone: '0112222222', website: 'https://another.example' }))!;
  assert.ok(disputed.conflictingContacts);
  assert.equal(disputed.phone, null);
  assert.equal(disputed.website, null);
});

test('a same-name neighbour prevents contact transfer even if it missed the query', () => {
  const index = (list: ReturnType<typeof listing>[]) => buildIndex({
    metadata: { count: list.length, release: 'fixture', bounds: [7, 45, 8, 46], inputSha256: '0'.repeat(64) },
    entries: list.map(item => item.place), at: row => list[row]!.place, materialize: () => undefined,
    latitude: row => list[row]!.place.coordinate.latitude, longitude: row => list[row]!.place.coordinate.longitude,
  });
  for (const reverse of [false, true]) {
    const ambiguous = index([listing('one'), listing('two', { address: 'Via Po 10E, Torino' })]);
    const third = index([listing('three', { coordinate: other, openingHours: '24/7' })]);
    const sources = reverse ? pairIndexes(third, ambiguous) : pairIndexes(ambiguous, third);
    for (const query of ['Via Po 10D', 'Primavera', 'Via Po 10D']) {
      const hits = matchingEntries(sources, planQuery(query), center, 5);
      assert.equal(hits.length, query === 'Primavera' ? 3 : 2);
      assert.ok(hits.every(hit => !hit.catalogIds));
      assert.equal(hits.find(hit => hit.place.id === 'one')!.place.openingHours, undefined);
    }
  }
});

test('a restaurant can have a more specific type and a shorter address in one source', () => {
  const business = listing('business', {
    name: 'Piatto Blu', address: 'V. Antonio Bertola, 17/c, Torino', phone: '+39 011 1234567',
    website: 'https://example.it/negozi/bertola', category: 'chinese_restaurant',
    hierarchy: ['food_and_drink', 'restaurant', 'chinese_restaurant'],
  });
  const mapped = (change: Partial<PlaceSearchEntry>) => listing('mapped', {
    name: 'PIATTO BLU', coordinate: { ...center, latitude: center.latitude + 0.0001 },
    address: 'Torino', category: 'restaurant', openingHours: 'Mo-Sa 10:00-14:00', ...change,
  });
  for (const address of ['Torino', '10121 Turin', 'Via Antonio Bertola, 10121 Torino', 'Via Bertola 17c, Torino',
    'Via Antonio Giuseppe Bertola 17c, 10121 Torino', 'Via Antonio Giuseppe Bertola 17']) {
    const result = matchingVenue(business, mapped({ address }))!;
    assert.equal(result.address, business.place.address);
    assert.equal(result.phone, business.place.phone);
    assert.equal(result.openingHours, 'Mo-Sa 10:00-14:00');
    assert.deepEqual(result.attributions, ['business', 'mapped']);
  }
  // The listing with a civic supplies the address.
  assert.equal(matchingVenue(mapped({ address: 'Torino' }), business)!.address, business.place.address);
  for (const change of [
    { name: 'Ristorante Piatto Blu' }, { address: 'Settimo Torinese' }, { address: 'Via Antonio Bertola 17c, Nichelino' },
    { address: 'Via Antonio Giuseppe Bertola 17b, Torino' }, { address: 'Via Antonio Bertola 17c/2, Torino', phone: business.place.phone },
    { address: 'Via Antonio Bertola 19, Torino' }, { category: 'parking', hierarchy: [] },
    { coordinate: { ...center, latitude: center.latitude + 0.0005 } },
  ]) assert.equal(matchingVenue(business, mapped(change)), undefined, JSON.stringify(change));
  const phone = matchingVenue(business, mapped({ phone: '+39 011 7654321' }))!;
  assert.ok(phone.conflictingContacts);
  assert.equal(phone.phone, null);
  assert.equal(phone.website, business.place.website);
  const switchboard = matchingVenue(business, mapped({
    website: 'https://example.it/negozi/roma', phone: '011 1234567',
  }))!;
  assert.ok(switchboard.conflictingContacts);
  assert.equal(switchboard.website, null);
  assert.equal(switchboard.phone, business.place.phone);
});

test('nearby, named and map lookups keep one restaurant with both sources, including after saving', () => {
  const near = { latitude: 45.07, longitude: 7.68 };
  for (const [label, id, street] of [
    ['I love poke', 'osm:N:10794937917', /Bertola.*17\/c/i],
    ['Ling Hotpot & BBQ', 'osm:N:11574213050', /Tommaso.*22/],
  ] as const) {
    const original = osmVenues().materialize(id)!;
    const results = ['ristoranti', label, label + ' vicino a me'].map(query => {
      const hits = searchLocalPlaces(query, near).filter(place =>
        normalize(place.name) === normalize(label) && distanceMeters(place.coordinate, original.coordinate) < 70);
      assert.equal(hits.length, 1, query);
      return hits[0]!;
    });
    const pin = enrichMapPlace({ id: 'map:1', coordinate: original.coordinate, name: label, source: 'OpenFreeMap', attributions: [] });
    assert.deepEqual(pin.coordinate, original.coordinate);
    for (const result of [...results, pin]) {
      assert.equal(result.id, results[0]!.id);
      assert.ok(result.id.startsWith('overture:') && result.phone && result.website);
      assert.match(result.address!, street);
      assert.equal(result.openingHours, original.openingHours);
      assert.ok(result.provenance?.some(source => source.dataset === 'Overture'));
      assert.ok(result.provenance?.some(source => source.record_id === original.provenance[0]!.record_id &&
        source.update_time === original.provenance[0]!.update_time));
      const snapshot = savedPlace(JSON.parse(JSON.stringify(result)))!;
      const { details, unavailable } = reviewSavedContacts(snapshot, true);
      assert.ok(!unavailable);
      assert.equal(details.phone, result.phone);
      assert.equal(details.website, result.website);
      assert.equal(details.openingHours, result.openingHours);
    }
  }
});

test('a bank, its ATM and other nearby services keep their own contacts, opening hours and map pins', () => {
  for (const pair of [
    ['osm:N:248406435', 'osm:N:248406387'], // Intesa Sanpaolo ATM and bank
    ['osm:W:1116231489', 'osm:W:854915941'], // ALDI parking and supermarket
    ['osm:N:9935363867', 'osm:N:9935483148'], // Oh! mioBio restaurant and shop
    ['osm:N:5113659421', 'osm:N:5493352636'], // Zara branches with distinct store links
    ['osm:N:10676396258', 'osm:N:13593356682'], // Same restaurant name with incompatible hours
  ]) {
    const entries = pair.map(id => osmVenues().materialize(id)!);
    for (const start of entries) {
      const results = searchLocalPlaces(start.name, start.coordinate);
      for (const entry of entries) {
        const found = results.find(item => item.id === entry.id)!;
        assert.ok(found, entry.id);
        assert.deepEqual(found.coordinate, entry.coordinate);
        assert.deepEqual(found.provenance, entry.provenance);
        assert.equal(found.phone, entry.phone);
        assert.equal(found.website, entry.website);
        assert.equal(found.openingHours, entry.openingHours);
      }
    }
  }
});

test('only a coincident map label of the right service can disambiguate its neighbour', () => {
  const mappedPin = (id: string, category: string) => {
    const entry = osmVenues().materialize(id)!;
    return { id: 'map:1', name: entry.name, category, coordinate: entry.coordinate, source: 'OpenFreeMap', attributions: [] };
  };
  // Warm the same local index used by category, name and map lookups.
  searchLocalPlaces('bancomat', center);
  const atm = mappedPin('osm:N:248406435', 'atm');
  const branch = mappedPin('osm:N:248406387', 'bank');
  assert.equal(enrichMapPlace(atm).id, 'osm:N:248406435');
  assert.equal(enrichMapPlace(atm).openingHours, undefined);
  assert.equal(enrichMapPlace(branch).id, 'osm:N:248406387');
  assert.ok(enrichMapPlace(branch).openingHours);
  for (const ambiguous of [
    { ...branch, coordinate: atm.coordinate }, { ...atm, category: undefined },
    { ...mappedPin('osm:W:123180294', 'bicycle_parking'), name: 'GAM' },
  ]) assert.equal(enrichMapPlace(ambiguous), ambiguous);
  const counter = enrichMapPlace(mappedPin('osm:N:8059810892', 'pharmacy'));
  assert.equal(counter.amenity?.dispensing, 'no');
  assert.equal(counter.category, 'non_dispensing');
  assert.equal(savedPlace(counter)?.category, 'non_dispensing');
});

test('category results prefer usable details at the same civic while preserving distinct titles and coordinates', () => {
  const civic = searchLocalPlaces('Via Giulio Biglieri 1', center)[0]!;
  const results = searchLocalPlaces('ristoranti', civic.coordinate);
  const [detailed, sparse] = results;
  assert.equal(detailed?.name, 'Monegato Primi Secondi a Nessuno');
  assert.equal(sparse?.name, 'Monegato Di Via Biglieri');
  assert.ok(detailed.phone && detailed.website);
  assert.ok(!sparse.phone && !sparse.website);
  assert.ok(detailed.distanceMeters! > sparse.distanceMeters!);
  for (const name of [detailed.name, sparse.name, 'Pizza Vol', 'Jin Chunwei']) {
    const exact = searchLocalPlaces(name, civic.coordinate)[0]!;
    const nearby = results.find(item => item.name === name)!;
    assert.equal(exact.id, nearby.id);
    assert.deepEqual(exact.coordinate, nearby.coordinate);
    assert.deepEqual(exact.provenance, nearby.provenance);
    assert.equal(nearby.distanceMeters, distanceMeters(civic.coordinate, nearby.coordinate));
  }
});

test('an independent restaurant has one stable id, source dates, hours and a safe saved snapshot', () => {
  const close = { latitude: 45.07327, longitude: 7.68275 };
  const names = ['Piola Da Cianci', 'Da Cianci', 'Cianci', 'ristoranti'];
  const selected = names.map(name => {
    const places = searchLocalPlaces(name, close).filter(place => /da cianci/i.test(place.name));
    assert.equal(places.length, 1, name);
    return places[0]!;
  });
  const restaurant = selected[0]!;
  for (const place of selected) {
    assert.equal(place.id, restaurant.id);
    assert.equal(place.name, 'Piola Da Cianci');
    assert.equal(place.openingHours, 'Mo-Su 12:00-01:00');
    assert.equal(place.website, null, 'the two sites disagree');
    assert.ok(place.conflictingContacts && place.phone);
    assert.ok(place.provenance?.some(item => item.record_id === 'node/5610302928'));
    assert.ok(place.provenance?.some(item => item.dataset === 'Overture'));
    const snapshot = savedPlace(JSON.parse(JSON.stringify(place)))!;
    assert.equal(snapshot.conflictingContacts, true);
    assert.equal(snapshot.openingHours, place.openingHours);
    assert.deepEqual(snapshot.provenance, place.provenance);
  }
  const mapPlace = enrichMapPlace({ name: 'Da Cianci', id: 'map:1', coordinate: close, attributions: [], source: 'Map' });
  assert.equal(mapPlace.id, restaurant.id);
  assert.deepEqual(mapPlace.coordinate, close);
  assert.equal(mapPlace.openingHours, restaurant.openingHours);
});

test('local public services and landmarks remain discoverable without a name lookup', () => {
  for (const [term, category] of [
    ['bancomat', 'atm'], ['musei', 'museum'], ['biblioteche', 'library'], ['ospedali', 'hospital'],
    ['parcheggi', 'parking'], ['fontanelle', 'drinking_water'], ['cinema', 'cinema'],
    ['parco giochi', 'playground'], ['poste', 'post_office'], ['colonnine di ricarica', 'charging_station'],
  ]) {
    const search = preparePlaceSearch(term!, center, 'local-and-online');
    assert.equal(search.online, undefined, term);
    assert.ok(search.local.places.length > 0, term);
    assert.ok(search.local.places.every(place => place.category === category), term);
  }
  const [museum] = searchLocalPlaces('Museo Egizio', center);
  assert.equal(museum?.name, 'Museo Egizio');
  assert.match(museum.openingHours!, /Dec 25/);
  const airport = searchLocalPlaces('Aeroporto di Torino', center)[0]!;
  assert.equal(airport.category, 'aerodrome');
});

test('the wider OSM extract can supply a category beyond the denser Overture boundary', () => {
  const search = preparePlaceSearch('ristoranti', { latitude: 45.0697, longitude: 7.5177 }, 'local-only');
  assert.equal(search.local.coverage.extent, 'partial');
  assert.ok(search.local.places.length);
  assert.ok(search.local.places.every(place => place.source === 'OpenStreetMap locale'));
});

test('one row per venue across both sources in name, chain and category searches', () => {
  // OSM and Overture spell the civic differently (31e and 31, 57 and 57a) or omit it.
  for (const [query, address] of [['Farmacia Montanaro', /Vinzaglio, 31/], ['Boero caffè', /De Gasperi, 57a/],
    ['Caffè dei Guardinfanti', /Mercanti, 5/]] as const) {
    const places = searchLocalPlaces(query, center).filter(place => normalize(place.name) === normalize(query));
    assert.equal(places.length, 1, query);
    assert.match(places[0]!.address!, address, query);
    assert.ok(places[0]!.provenance!.some(source => source.dataset === 'Overture'), query);
    assert.ok(places[0]!.provenance!.length > 1, query);
  }
  const twice = (places: { name: string; coordinate: typeof center }[]) => places.filter((place, i) => places.some((other, j) =>
    j < i && normalize(other.name) === normalize(place.name) && distanceMeters(other.coordinate, place.coordinate) < 50)).length;
  for (const query of ['grom', 'esselunga', 'bar', 'farmacia', 'pizzeria', 'supermercato']) {
    assert.equal(twice(searchLocalPlaces(query, center).slice(0, 20)), 0, query);
  }
  // The published station row stands for the mapped station, and a castle mapped twice is one site.
  for (const [query, id] of [['porta nuova', 'rail:torino-porta-nuova'], ['porta susa', 'rail:torino-porta-susa']] as const) {
    const places = searchLocalPlaces(query, center);
    assert.equal(places[0]?.id, id, query);
    assert.ok(!places.some(place => place.category === 'station' && place.id.startsWith('osm:') &&
      distanceMeters(place.coordinate, places[0]!.coordinate) < 500), query);
  }
  assert.equal(searchLocalPlaces('reggia di venaria', center).filter(place => place.category === 'castle').length, 1);
});
