import test from 'node:test';
import assert from 'node:assert/strict';
import type { Place } from '../domain/types';
import { isTransitQuery, parseTransitQuery } from './transit-search';
import { placeCatalog } from './place-catalog';
import { distanceMeters } from './geo';
import { prepareIndex } from './place-index';
import { deferredSearchData } from './search-preparation';
import { createLocalPlaceSearch, deduplicatePlaces, enrichMapPlace, planQuery, preparePlaceSearch, searchLocalPlaces, searchLocalResult, searchPlaces, shouldSearchOnline } from './search';

const center = { latitude: 45.0703, longitude: 7.6869 };
const names = (query: string) => searchLocalPlaces(query, center).map(place => place.id);
const addressOf = (place: Place) => place.kind === 'address' || place.kind === 'street' ? place.name : place.address ?? '';
const inCategory = (place: Place, ...terms: string[]) => {
  const tags = 'hierarchy' in place && Array.isArray(place.hierarchy) ? place.hierarchy : [];
  return terms.some(tag => tags.includes(tag) || place.category === tag);
};

test('the index never exposes half-built data, even when a synchronous lookup overtakes preparation', () => {
  let starts = 0;
  const data = deferredSearchData(function* () {
    starts++;
    yield;
    return { count: 42 };
  });
  const preparing = data.prepare();
  assert.equal(preparing.next().done, false);
  assert.equal(data.ready(), false);
  const loaded = data.read();
  assert.equal(preparing.next().value, loaded);
  assert.equal(data.read(), loaded);
  assert.equal(starts, 1);
  const invalid = deferredSearchData(function* () { yield; throw new Error('incomplete'); });
  assert.throws(invalid.read, /incomplete/);
  assert.equal(invalid.ready(), false);
  assert.throws(invalid.read, /incomplete/);
});

test('arbitrary field text cannot resolve prototype properties as categories', () => {
  for (const text of ['constructor', 'constructor foo', 'toString', '__proto__']) {
    assert.ok(Array.isArray(searchLocalPlaces(text, center)));
  }
});

test('nearby Italian requests keep the real category, radius, privacy and unknown hours', () => {
  const restaurants = searchLocalPlaces('ristoranti', center);
  assert.ok(restaurants.length >= 10);
  assert.ok(restaurants.every(place => !['cafe', 'bakery', 'bar', 'coffee_shop', 'cocktail_bar'].includes(place.category!)));
  assert.ok(searchLocalPlaces('burger', center).every(place => inCategory(place, 'burger_restaurant', 'american_restaurant')));
  assert.ok(searchLocalPlaces('farmacie', center).every(place => place.category === 'pharmacy' && !/para ?farmaci/i.test(place.name)));
  for (const [phrase, category] of [
    ['ristoranti vicino a me', 'ristoranti'], ['ristoranti vicini', 'ristoranti'], ['ristornti', 'ristoranti'],
    ['cerco una farmacia', 'farmacia'], ['bar in zona', 'bar'], ['dove mangiare vicino a me', 'mangiare'],
    ['caffè qui vicino', 'cafe'], ['farmacie di turno', 'farmacie'], ['farmacie aperte ora', 'farmacie'],
    ['vicino a me, farmacie', 'farmacie'], ['vicino a me, ristoranti aperti adesso', 'ristoranti'],
    ['farmacia di turno oggi', 'farmacie'], ['farmacia aperta 24 ore', 'farmacie'],
  ] as const) {
    assert.equal(shouldSearchOnline(phrase), false, phrase);
    assert.deepEqual(names(phrase), names(category), phrase);
    assert.equal(preparePlaceSearch(phrase, center, 'local-and-online').online, undefined);
  }
  assert.match(searchLocalResult('farmacie aperte ora', center).warnings.join(' '), /Nessun filtro per orario/);
  const outside = searchLocalResult('bar vicino a me', { latitude: 45.46, longitude: 9.19 });
  assert.equal(outside.coverage.extent, 'outside');
  assert.deepEqual(outside.places, []);
});

test('supermarkets, pastry shops and groceries stay useful despite broad source categories', () => {
  const supermarkets = preparePlaceSearch('supermercati', center, 'local-and-online');
  assert.equal(supermarkets.online, undefined);
  assert.equal(supermarkets.local.places[0]!.category, 'supermarket');
  assert.ok(supermarkets.local.places[0]!.distanceMeters! < 350);
  assert.match(supermarkets.local.warnings.join(' '), /anche negozi di alimentari/);
  assert.ok(searchLocalPlaces('spesa', center).every(place => place.category !== 'discount_store'));
  const pastry = searchLocalPlaces('pasticceria', center);
  assert.match(pastry[0]!.name, /pasticceria/i);
  assert.ok(pastry.some(place => place.category === 'bakery' && /pasticceria/i.test(place.name)));
  assert.ok(!pastry.some(place => /gelato|yogurt|ice_cream/.test(place.category!) && !/pasticceria/i.test(place.name)));
  assert.deepEqual(names('caffè e bar'), names('bar'));
  assert.ok(searchLocalPlaces('frutta e verdura', center).every(place => inCategory(place, 'produce_store', 'greengrocer')));
});

test('street abbreviations and civic numbers match address words, never a typo in a business name', () => {
  assert.deepEqual(names('c.so Francia 1'), names('corso Francia 1'));
  assert.ok(names('corso Francia 1').length);
  assert.deepEqual(names('p.za Castello'), names('Piazza Castello'));
  assert.deepEqual(names('v. Roma'), names('Via Roma'));
  assert.deepEqual(names('Via Po 4/A'), names('Via Po 4a'));
  assert.deepEqual(names('Via Po 4 A'), names('Via Po 4a'));
  assert.deepEqual(names('Via Po 4 A Torino'), names('Via Po 4a'));
  const torino = searchLocalPlaces('Via Po 4 a Torino', center);
  assert.deepEqual(torino.map(place => place.id), searchLocalPlaces('Via Po 4', center).filter(place => /torino/i.test(place.address!)).map(place => place.id));
  assert.ok(torino.every(place => /via po,? 4\b/i.test(addressOf(place))));
  for (const address of ['Via Po n.4', 'Via Po n° 4', 'Via Po numero 4']) assert.deepEqual(names(address), names('Via Po 4'));
  const bis = names('Via Palazzo di Città 6 bis');
  assert.ok(bis.length);
  assert.deepEqual(names('Via Palazzo di Città 6/bis'), bis);
  assert.deepEqual(names('Via Palazzo di Città 6bis'), bis);
  assert.ok(!names('Via Palazzo di Città 6').some(id => bis.includes(id)));
  assert.deepEqual(searchLocalPlaces('Via Po 4/A', center).slice(0, 2).map(place => place.name), ['Via Po 4a', 'Farmacia Po']);
  assert.ok(!names('Via Po 4').some(id => names('Via Po 4a').includes(id)));
  for (const place of searchLocalPlaces('Via Nizza 224', center)) assert.match(addressOf(place), /nizza/i);
  for (const place of searchLocalPlaces('Nizza 224', center)) assert.match(addressOf(place), /nizza/i);
  const street = searchLocalPlaces('via po 1', center);
  assert.ok(street.length);
  assert.ok(street.every(place => /\bvia po,? 1\b/i.test(addressOf(place))));
  assert.ok(searchLocalPlaces('farmacie via po', center).every(place => /\bvia po\b/i.test(place.address ?? '')));
  const prefix = searchLocalPlaces('Via N', center);
  assert.ok(prefix.length);
  assert.ok(prefix.every(place => /via n/i.test(addressOf(place))));
  assert.ok(searchLocalPlaces('Via Cigna 118', center).some(place => place.name === 'Farmacia Dora'));
  for (const civic of [12, 25]) {
    const matches = searchLocalPlaces('Via San Secondo ' + civic, center);
    for (const place of matches) assert.match(addressOf(place), new RegExp('via san secondo,? ' + civic + '\\b', 'i'));
  }
});

test('a bundled rail station leads incidental shop names without disclosing a stop request', () => {
  for (const term of ['stazione', 'stazioni ferroviarie', 'stazione vicino a me']) {
    const search = preparePlaceSearch(term, center, 'local-and-online');
    assert.equal(search.online, undefined);
    assert.ok(search.local.places.length && search.local.places.every(place => place.id.startsWith('rail:')));
    assert.equal(searchLocalPlaces(term, { latitude: 45.46, longitude: 9.19 }).length, 0);
  }
  for (const query of ['Porta Nuova', 'Torino Porta Nuova', 'Stazione di Porta Nuova']) {
    const first = preparePlaceSearch(query, center, 'local-only').local.places[0];
    assert.equal(first?.id, 'rail:torino-porta-nuova');
    assert.equal(first.category, 'station');
    assert.ok(first.attributions.some(text => text.includes('Trenitalia') && text.includes('transitous.org/sources/')));
    assert.equal(first.dataUpdatedAt, undefined);
  }
  for (const query of ['472', 'linea 4', 'metro Porta Nuova', 'fermata Castello',
    '15 verso Brissogne', '16 CS per Porta Palazzo', '15 → Brissogne', 'GTT 15 verso Brissogne',
    '13+ fermata Castello', 'STAR 2 direzione Porta Susa', '4 dir. Falchera', '472 fermata Castello']) {
    assert.deepEqual(names(query), []);
    assert.equal(shouldSearchOnline(query), false);
  }
});

test('published line names, including alphabetic and punctuated ones, are line lookups that never go online', () => {
  // Names as MATO publishes them for GTT (probe of 2026-12-15).
  for (const name of ['4', '13+', '58/', '16 CS', 'STAR 2', 'VEX', 'SPX', 'M1', 'M1S', '10N', 'N04', 'W15', 'E68', '3990']) {
    for (const query of new Set([name, name.toLowerCase()])) {
      assert.equal(parseTransitQuery(query)?.line?.name.toUpperCase(), name.toUpperCase(), query);
      assert.equal(isTransitQuery(query), true, query);
      assert.equal(preparePlaceSearch(query, center, 'local-and-online').online, undefined, query);
    }
  }
});

test('pasted stop labels and nearby transport stay local while ordinary numbered addresses remain searchable', () => {
  for (const query of ['fermata n. 472', '472 - Castello', 'fermata 132699', 'mezzi vicino a me',
    'fermate nei dintorni', 'fermate in zona', 'bus 4 a Torino', 'metro in direzione Bengasi']) {
    assert.equal(preparePlaceSearch(query, center, 'local-and-online').online, undefined, query);
  }
  for (const query of ['15 Via Brissogne', '4 Torri', 'Bar 15', '16 case', '15 marzo', '2 Via del Porto',
    '350 Fifth Avenue', '10 Downing Street', '472 Main Street', '472 Castel', '472 Castello Road', '123456', '472 Castello']) {
    assert.ok(preparePlaceSearch(query, center, 'local-and-online').online, query);
  }
});

test('only an exact stop label overrides a false link or coordinate warning', () => {
  for (const query of ['10095 - CROTTE (V. S.CARLO/BV. STRAMBINO)', 'Fermata 12201 - BORGIALLO (P.ZA 16.3.1948)']) {
    assert.equal(planQuery(query).onlyTransit, true, query);
    assert.equal(preparePlaceSearch(query, center, 'local-and-online').online, undefined, query);
  }
  for (const query of ['Fermata 472 - CASTELLO https://example.com/', '45.0703,']) {
    assert.ok(planQuery(query).pin?.warning, query);
    assert.equal(preparePlaceSearch(query, center, 'local-and-online').online, undefined, query);
  }
});

test('a nearby line is local and searching the map area keeps the correct line variant', () => {
  for (const [query, name] of [
    ['4 vicino a me', '4'], ['bus 4 vicino a me', '4'], ['vicino a me, 13+', '13+'],
    ['linea 58/ vicino a me', '58/'], ['16 CS near me', '16 CS'],
  ] as const) {
    const plan = planQuery(query);
    assert.equal(plan.nearMe, true, query);
    assert.equal(preparePlaceSearch(query, center, 'local-and-online').online, undefined, query);
    assert.equal(parseTransitQuery(plan.areaQuery!)?.line?.name, name.toLowerCase(), query);
    assert.equal(planQuery(plan.areaQuery!).nearMe, false, query);
    assert.equal(preparePlaceSearch(plan.areaQuery!, center, 'local-and-online').online, undefined, query);
  }
});

test('a verified category prefix alias keeps the same save identity and both contributors in every search', () => {
  const aliases = placeCatalog.entries.filter(place => /giunca/i.test(place.name));
  assert.equal(aliases.length, 2);
  const short = aliases.find(place => place.name === 'La Giunca')!;
  const long = aliases.find(place => place.name !== short.name)!;
  for (const query of ['ristoranti', 'cinese', 'La Giunca', 'Ristorante Cinese La Giunca']) {
    for (const origin of [short.coordinate, long.coordinate]) {
      const matches = searchLocalPlaces(query, origin).filter(place => /giunca/i.test(place.name));
      assert.equal(matches.length, 1, query);
      assert.equal(matches[0]!.id, short.id);
      assert.equal(matches[0]!.name, short.name);
      assert.equal(matches[0]!.phone, short.phone);
      assert.deepEqual(matches[0]!.coordinate, short.coordinate);
      assert.ok(matches[0]!.attributions.some(text => text.includes('BrightQuery')));
      assert.ok(matches[0]!.attributions.some(text => text.includes('meta')));
    }
  }
  for (const alias of [short, long]) {
    const tapped = enrichMapPlace({ name: alias.name, id: 'map:1', coordinate: alias.coordinate, attributions: [], source: 'OSM' });
    assert.equal(tapped.id, short.id);
    assert.deepEqual(tapped.coordinate, alias.coordinate);
    assert.ok(tapped.attributions.some(text => text.includes('BrightQuery')));
  }
  for (const changed of [
    { phone: null }, { phone: '+391234567890' }, { address: 'Corso Moncalieri 31, Torino' },
    { website: 'https://other.example/' }, { category: 'italian_restaurant' }, { name: 'Bar La Giunca' },
    { coordinate: { ...long.coordinate, latitude: long.coordinate.latitude + 0.00015 } },
  ]) {
    const find = createLocalPlaceSearch({ ...placeCatalog, entries: [short, { ...long, ...changed }] });
    assert.equal(find('La Giunca', short.coordinate).places.length, 2, JSON.stringify(changed));
  }
  // Two other shops share their site, telephone and address. The name evidence is missing.
  const neighbours = searchLocalPlaces('Via Po 1', center);
  assert.ok(neighbours.some(place => place.name === 'Fravshop'));
  assert.ok(neighbours.some(place => place.name === 'F.r.a.v.'));
});

test('a category naming a neighbourhood uses that area even when the map is far away', () => {
  const search = preparePlaceSearch('farmacie aperte ora a San Salvario', { latitude: 45.46, longitude: 9.19 }, 'local-and-online');
  assert.equal(search.online, undefined);
  assert.equal(search.local.coverage.radiusMeters, 2000);
  assert.match(search.local.warnings.join(' '), /Nessun filtro per orario/);
  assert.ok(search.local.places.length > 10);
  for (const place of search.local.places) {
    assert.equal(place.category, 'pharmacy');
    assert.ok(distanceMeters(place.coordinate, { latitude: 45.05495, longitude: 7.68015 }) <= 2000);
    assert.ok(place.distanceMeters! > 100_000);
  }
  assert.equal(shouldSearchOnline('cerco una pizzeria in zona San Salvario'), false);
  assert.equal(shouldSearchOnline('Eataly Lingotto'), true);
});

test('only a unique nearby map label gets local contacts, preserving the tapped coordinate and notices', async () => {
  await prepareIndex();
  const original = placeCatalog.materialize('overture:9272829b-485e-4885-94cb-01661af1dceb')!;
  const label: Place = {
    id: 'map:1', name: original.name.toUpperCase(), coordinate: { ...original.coordinate, latitude: original.coordinate.latitude + 0.00005 },
    category: 'bakery', source: 'OpenStreetMap', attributions: ['© OpenStreetMap contributors'],
  };
  const result = enrichMapPlace(label);
  assert.equal(result.id, original.id);
  assert.deepEqual(result.coordinate, label.coordinate);
  assert.ok(result.phone);
  assert.deepEqual(result.provenance, original.provenance);
  assert.deepEqual(result.attributions, [...new Set([...original.attributions, ...label.attributions])]);
  const duplicate = placeCatalog.materialize('overture:15c8811e-1259-41b7-90f7-b65fc5b01f13')!;
  for (const rejected of [
    { ...label, coordinate: center }, { ...label, name: label.name.slice(0, -1) },
    { ...label, name: duplicate.name, coordinate: duplicate.coordinate }, { ...label, category: 'bus_stop' },
    { ...label, phone: '011 000 000' }, { ...label, address: 'Via diversa 100' },
  ]) assert.equal(enrichMapPlace(rejected), rejected);
  assert.equal(deduplicatePlaces([label, { ...label, id: 'b', category: 'bus_stop' }, { ...label, id: 'c', kind: 'street' }]).length, 3);
  // The listed “Via Po 10” and the mapped “Via Po 10d” are one pastry shop.
  const abrate = placeCatalog.materialize('overture:b91d18f3-bda7-4b00-9e75-576666df527a')!;
  const tapped = enrichMapPlace({ ...label, name: abrate.name, coordinate: abrate.coordinate });
  assert.equal(tapped.id, abrate.id);
  assert.ok(tapped.provenance!.length > abrate.provenance.length);
});

const feature = (id: number, coordinates: number[], properties: Record<string, string>) => ({
  geometry: { type: 'Point', coordinates }, properties: { osm_type: 'N', osm_id: id, ...properties },
});

const street = { type: 'street', osm_key: 'highway', osm_value: 'pedestrian', name: 'Via Roma' };
const civic = { type: 'house', osm_key: 'place', osm_value: 'house', street: 'Via Nizza', housenumber: '224', city: 'Torino' };
const fixtures: Record<string, unknown[]> = {
  'Via Roma': [feature(1, [7.934, 44.697], { ...street, city: 'Santa Vittoria d’Alba' }), feature(2, [7.684, 45.070], { ...street, city: 'Torino' })],
  'Via Roma Milano': [feature(8, [7.684, 45.070], { ...street, city: 'Torino' }), feature(9, [9.18, 45.46], { ...street, city: 'Milano' })],
  'Cigna 118': [feature(10, [7.684, 45.07], { ...civic, street: 'Via Francesco Cigna', housenumber: '118' })],
  'Via 20 Settembre': [feature(11, [7.68, 45.07], { ...street, name: 'Via 20 Settembre', city: 'Torino' })],
  Milano: [feature(3, [9.18, 45.46], { type: 'city', osm_key: 'place', osm_value: 'city', name: 'Milano' })],
  'Via Nizza 224': [
    feature(4, [7.68, 45.06], { ...civic, street: 'Via Ventimiglia' }),
    feature(5, [7.668, 45.035], civic), feature(6, [7.67, 45.04], { ...civic, housenumber: '224b' }),
    feature(7, [Infinity, 45], civic), feature(8, [7, 99], civic),
  ],
};
for (const [text, id, kind] of [
  ['Via Roma', 2, 'street'], ['Milano', 3, 'area'], ['Via Nizza 224', 4735799592, 'address'],
  ['Via Roma Milano', 9, 'street'], ['Cigna 118', 10, 'address'], ['Via 20 Settembre', 11, 'street'],
] as const) {
  test(`“${text}” leads with the requested ${kind} before capping online results`, async () => {
    const previous = global.fetch;
    try {
      global.fetch = async input => Response.json({ features: fixtures[new URL(String(input)).searchParams.get('q')!] });
      const result = await searchPlaces(text, { center });
      assert.equal(result.places[0]?.id, 'osm:N:' + id, text);
      assert.equal(result.places[0]?.kind, kind, text);
      if (text === 'Via Nizza 224') assert.ok(!result.places.some(place => ['osm:N:7', 'osm:N:8'].includes(place.id)));
      if (text === 'Via Roma') assert.equal(result.truncated, true);
    } finally { global.fetch = previous; }
  });
}
