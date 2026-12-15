import test from 'node:test';
import assert from 'node:assert/strict';
import type { Place } from '../domain/types';
import { includeSavedPlaces } from '../features/search/saved-matches';
import { placeCatalog } from './place-catalog';
import { deduplicatePlaces, planQuery, preparePlaceSearch, searchLocalPlaces, searchLocalResult } from './search';

const center = { latitude: 45.0703, longitude: 7.6869 };
const ids = (query: string) => searchLocalPlaces(query, center).map(place => place.id);
const civicLabel = (place: Place) => place.kind === 'address' ? place.name : place.address ?? '';

test('a venue named after a street address cannot outrank businesses actually listed there', () => {
  for (const [query, address] of [
    ['Via Bardonecchia 35', /via bardonecchia,? 35\b/i],
    ['Via Roma 20', /via roma,? 20\b/i],
    ['Corso Ferrucci 105', /(?:corso|c\.so) francesco ferrucci,? 105\b/i],
  ] as const) {
    const result = searchLocalResult(query, center);
    const brand = result.places.find(place => place.kind !== 'address' && place.name.toLowerCase() === query.toLowerCase());
    assert.ok(brand && !address.test(brand.address!), query);
    assert.match(civicLabel(result.places[0]!), address, query);
    assert.equal(brand.kind ?? 'place', 'place', 'a business is not a geocoded house');
    assert.ok(result.places.some(place => place.kind !== 'address' && address.test(civicLabel(place))));
    assert.ok(result.places.findLastIndex(place => address.test(civicLabel(place))) < result.places.indexOf(brand));
    const withSaved = includeSavedPlaces(result, [brand], planQuery(query), center);
    assert.deepEqual(withSaved.places, result.places, 'the saved brand cannot override the civic');

    const short = query.slice(query.indexOf(' ') + 1);
    const unqualified = searchLocalResult(short, center);
    assert.match(civicLabel(unqualified.places[0]!), address, short);
    const bookmarked = includeSavedPlaces(unqualified, [brand], planQuery(short), center);
    assert.deepEqual(bookmarked.places, unqualified.places, short);
    const savedOnly = includeSavedPlaces({ ...unqualified, places: [] }, [unqualified.places[0]!], planQuery(short), center);
    assert.equal(savedOnly.places[0]?.id, unqualified.places[0]!.id, short);
  }
});

test('street matching recognises an optional given name and a terminal city alias while retaining civic suffixes', () => {
  const all = ids('Via Po 1');
  assert.ok(all.length >= 5);
  assert.deepEqual(ids('Via Po 1 Torino'), all);
  assert.deepEqual(ids('Via Po 1 Turin'), all);
  assert.deepEqual(ids('Via Cigna 118 Turin'), ids('Via Francesco Cigna 118'));
  assert.ok(ids('Via Torino 160 Settimo Torinese').length > 0);
  const city = ids('Via Torino 160 Torino');
  assert.ok(city.length);
  assert.deepEqual(ids('Via Torino 160 Turin'), city);
  assert.ok(!ids('Via Torino 160 Settimo Torinese').some(id => city.includes(id)));
  assert.ok(!ids('Via Turin 160').some(id => city.includes(id)), 'a street named Torino is not a city alias');
  const subunit = ids('Via Nizza 230/14');
  assert.ok(subunit.length);
  for (const query of ['Via Nizza 14', 'Nizza 14']) {
    assert.ok(!ids(query).some(id => subunit.includes(id)), '230/14 is not number 14');
  }
  for (const place of searchLocalPlaces('Via Giovanni 15', center)) {
    assert.match(place.address!, /giovanni,? 15\b/i, 'do not skip an arbitrary surname after the given name');
  }
  assert.ok(ids('Strada Comunale A 43').length, 'retain a connector that is part of the street name');
  assert.ok(ids('Via 20 Settembre 68').length);
  assert.match(civicLabel(searchLocalPlaces('Corso Tassoni 59', center)[0]!), /^corso tassoni,? 59/i);
  const suffix = ids('Via Po 14 bis/A');
  assert.ok(suffix.length);
  for (const query of ['Via Po 14', 'Via Po 14bis', 'Via Po 14bis/B']) {
    assert.ok(!ids(query).some(id => suffix.includes(id)), query);
  }
});

test('nearby branches retain their own civic, source identity and contacts from either map centre', () => {
  const branches = placeCatalog.entries.filter(place =>
    place.name === 'PrimaEdicola Point' && /Via Camillo Benso Di Cavour (44|94), Moncalieri/i.test(place.address ?? ''));
  assert.equal(branches.length, 2);
  for (const origin of branches) {
    const results = searchLocalPlaces('PrimaEdicola Point', origin.coordinate);
    assert.equal(results[0]!.id, origin.id);
    for (const branch of branches) {
      const result = results.find(item => item.id === branch.id)!;
      assert.equal(result?.address, branch.address);
      assert.equal(result.website, branch.website);
      assert.deepEqual(result.provenance, placeCatalog.materialize(branch.id)!.provenance);
    }
  }
  const venue: Place = { id: 'one', name: 'Caffè', source: 'Test', address: 'Via Cigna 4/A, Torino', attributions: [], coordinate: center };
  const group = (address: string) => deduplicatePlaces([venue, { ...venue, id: 'two', address }]);
  assert.equal(group('Via Francesco Cigna, 4a, Turin').length, 1);
  for (const address of ['Via Cigna 4', 'Via Cigna 4/B', 'Via Po 4A', 'Corso Cigna 4A', 'Via Cigna 4/A, Moncalieri']) {
    assert.equal(group(address).length, 2, address);
  }
  const ambiguous = { ...venue, id: 'three', address: 'Via Cigna, Torino', phone: '011 1234567' };
  const unresolved = deduplicatePlaces([...group('Via Cigna 4/B'), ambiguous]);
  assert.equal(unresolved.length, 3);
  assert.ok(unresolved.slice(0, 2).every(branch => !branch.phone), 'an ambiguous third result belongs to neither branch');
});

test('an empty provider response keeps literal street results in their original order', async () => {
  const search = preparePlaceSearch('Corso Tassoni 59', center, 'local-and-online');
  const previous = global.fetch;
  try {
    global.fetch = async () => Response.json({ features: [] });
    const settled = await search.online!();
    assert.deepEqual(settled.places, search.local.places);
  } finally { global.fetch = previous; }
});

test('the requested street, number and city outrank a nearer civic and a saved shop after online enrichment', async () => {
  const text = 'Corso Ferrucci 105 Torino';
  const saved = searchLocalPlaces('Corso Ferrucci 105', center).find(place => place.name === 'Corso ferrucci 105')!;
  const local = preparePlaceSearch(text, center, 'local-only');
  assert.equal(local.online, undefined);
  const search = preparePlaceSearch(text, center, 'local-and-online');
  const previous = global.fetch;
  const sent: string[] = [];
  const house = (id: number, city: string, housenumber = '105') => ({
    geometry: { type: 'Point', coordinates: [7.6869 - id / 10000, 45.0703] },
    properties: { type: 'house', osm_id: id, osm_type: 'N', street: 'Corso Francesco Ferrucci', housenumber, city },
  });
  try {
    global.fetch = async input => {
      sent.push(new URL(String(input)).searchParams.get('q')!);
      return Response.json({ features: [house(1, 'Moncalieri'), house(2, 'Torino', '105/B'), house(3, 'Turin')] });
    };
    const enriched = await search.online!();
    const results = includeSavedPlaces(enriched, [saved], planQuery(text), center);
    assert.equal(results.places[0]?.id, 'osm:N:3');
    assert.equal(results.places[0]?.kind, 'address');
    const firstVenue = results.places.find(place => place.kind !== 'address')!;
    assert.match(firstVenue.address!, /ferrucci,? 105, (?:torino|turin)/i);
    assert.deepEqual(sent, [text], 'local spelling aliases and favorites never modify the outbound query');
  } finally { global.fetch = previous; }
});

test('a street numeral left out of the query still finds the street, its civics and its businesses', async () => {
  for (const query of ['corso vittorio emanuele 12', 'Corso Vittorio Emanuele II 12', 'c.so vittorio emanuele 12']) {
    const places = searchLocalPlaces(query, center);
    assert.equal(places[0]?.kind, 'address', query);
    assert.equal(places[0]?.name, 'Corso Vittorio Emanuele II 12', query);
    assert.ok(places.some(place => place.name === 'Cantine Rivella S.r.l.'), query);
  }
  // A nearby street with the numeral outranks a namesake without it in another town.
  for (const [query, name] of [['corso vittorio emanuele', 'Corso Vittorio Emanuele II'],
    ['via vittorio amedeo', 'Vittorio Amedeo II']] as const) {
    const first = searchLocalPlaces(query, center)[0]!;
    assert.equal(first.kind, 'street', query);
    assert.ok(first.name.endsWith(name) && first.address === 'Torino', query);
  }
  // A different numeral names a different street.
  assert.deepEqual(searchLocalPlaces('corso vittorio emanuele iii 12', center), []);
  // Photon's own civic counts as confirmed, ahead of distant streets that only share words.
  const search = preparePlaceSearch('corso vittorio emanuele 12', center, 'local-and-online');
  const feature = (id: number, x: number, y: number, properties: Record<string, string>) =>
    ({ geometry: { type: 'Point', coordinates: [x, y] }, properties: { osm_type: 'N', osm_id: id, ...properties } });
  const previous = global.fetch;
  try {
    global.fetch = async () => Response.json({ features: [
      feature(1, 7.36, 44.75, { name: 'Corso Vittorio Emanuele III', type: 'street', osm_key: 'highway', osm_value: 'tertiary', city: 'Bagnolo Piemonte' }),
      feature(2, 7.6815, 45.0625, { type: 'house', osm_key: 'place', osm_value: 'house', street: 'Corso Vittorio Emanuele II', housenumber: '12', city: 'Torino' }),
    ] });
    const settled = await search.online!();
    assert.equal(settled.places[0]?.name, 'Corso Vittorio Emanuele II 12');
    assert.deepEqual(settled.warnings, []);
    assert.ok(settled.places.every(place => place.name !== 'Corso Vittorio Emanuele III'));
  } finally { global.fetch = previous; }
});
