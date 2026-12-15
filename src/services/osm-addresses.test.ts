import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { distanceMeters } from './geo';
import { osmAddressMatches, osmAddressesReady, prepareOsmAddresses } from './osm-addresses';
import { searchLocalPlaces } from './search';
import { planQuery } from './search-language';

const torino = { latitude: 45.0703, longitude: 7.6869 };
const rivoli = { latitude: 45.069715, longitude: 7.517676 };
const milano = { latitude: 45.4642, longitude: 9.19 };
const matches = (query: string, center = torino) => osmAddressMatches(planQuery(query), center);
const first = (query: string, center = torino) => {
  const match = matches(query, center)[0];
  assert.ok(match, query);
  return match;
};

test('directory preparation and the first matching civic load their own packages on demand', () => {
  // The full suite shares a module cache and may already have read the package.
  const probe = spawnSync(process.execPath, ['-e', `
    import assert from 'node:assert/strict';
    import { osmAddressMatches, prepareOsmAddresses } from './osm-addresses';
    import { planQuery } from './search-language';
    const directory = require.resolve('../data/osm-streets.json');
    const index = require.resolve('../data/osm-streets.index.json');
    const civics = require.resolve('../data/osm-civics.json');
    const search = text => osmAddressMatches(planQuery(text), { latitude: 45.0703, longitude: 7.6869 });
    assert.ok(!require.cache[directory] && !require.cache[index] && !require.cache[civics]);
    await prepareOsmAddresses();
    assert.ok(require.cache[directory] && require.cache[index]);
    for (const text of ['Via Roma', 'Torino', 'pizza 224', 'linea 4', 'Via sconosciuta 42']) search(text);
    assert.ok(!require.cache[civics]);
    search('Via Nizza 224');
    assert.ok(require.cache[civics]);
  `], { cwd: __dirname, encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.stderr);
});

test('synchronous lookup and scheduled preparation use one complete street directory', async () => {
  const preparing = prepareOsmAddresses();
  assert.equal(prepareOsmAddresses(), preparing);
  const roma = first('Via Roma');
  assert.equal(osmAddressesReady(), true);
  await preparing;
  assert.equal(roma.place.id, 'osm:W:22907794');
  assert.equal(roma.place.kind, 'street');
  assert.equal(roma.place.address, 'Torino');
  assert.equal(roma.rank, 10);
  assert.deepEqual(first('v. Roma'), roma);
  assert.equal(first('Via Roma', rivoli).place.address, 'Rivoli');
});

test('a direct mapped number wins over a nearby business and retains its own object identity and dates', () => {
  const result = matches('Via Nizza 224');
  assert.equal(result.length, 1, 'a business at the same civic must not introduce a second house pin');
  const hit = result[0]!;
  assert.equal(hit.rank, 12);
  assert.equal(hit.catalogId, undefined);
  assert.equal(hit.name, 'via nizza 224');
  const place = hit.place;
  assert.equal(place.kind, 'address');
  assert.equal(place.id, 'osm:N:4735799592');
  assert.equal(place.name, 'Via Nizza 224');
  assert.equal(place.address, '10126 Torino');
  assert.equal(place.category, 'house');
  assert.equal(place.source, 'OpenStreetMap locale');
  assert.deepEqual(place.attributions, ['© OpenStreetMap contributors · ODbL']);
  assert.deepEqual(place.coordinate, { latitude: 45.035138, longitude: 7.668207 });
  assert.equal(place.dataUpdatedAt, '2017-04-28T09:15:12.000Z');
  assert.deepEqual(place.provenance?.map(item => item.record_id), ['node/4735799592', 'relation/43992']);
  assert.equal(place.distanceMeters, distanceMeters(torino, place.coordinate));
  assert.equal(hit.distance, hit.distanceMeters);
  assert.equal(hit.distanceMeters, place.distanceMeters);
  assert.equal(place.phone, undefined);
  assert.equal(place.website, undefined);
  assert.deepEqual(first('Nizza 224'), hit);
  place.provenance![0]!.record_id = 'changed';
  assert.equal(first('Nizza 224').place.provenance![0]!.record_id, 'node/4735799592');
});

test('postal codes, city aliases and leading or trailing locality qualifiers override distant map bias', () => {
  for (const text of [
    'Via Nizza 224 Torino', 'Via Nizza n.224 a Torino', 'Turin Via Nizza 224', '224 Via Nizza Torino',
    'Nizza 224 Turin', '10126 Torino Via Nizza 224', 'Via Nizza, 224, 10126 Torino TO, Italia',
  ]) {
    const hit = first(text, milano);
    assert.equal(hit.rank, 13, text);
    assert.equal(hit.place.id, 'osm:N:4735799592', text);
    assert.equal(hit.distance, distanceMeters(milano, hit.place.coordinate), text);
  }
  assert.deepEqual(matches('Via Nizza 224 10124 Torino'), []);
  assert.deepEqual(matches('Via Nizza 224 Rivoli'), []);
  assert.deepEqual(matches('Via Roma Milano'), []);
  assert.deepEqual(matches('Via Roma', milano), []);
  assert.equal(first('Via Roma Torino', milano).place.address, 'Torino');
  assert.equal(first('Torino', milano).place.kind, 'area');
  assert.equal(first('C.so Francia 345 Collegno').place.provenance?.[0]?.resource, 'entrance');
  assert.equal(first('Corso Francia 345 Torino', rivoli).place.id, 'osm:N:4734251824');
  assert.equal(first('Via Torino 160 Settimo Torinese').place.address, '10036 Settimo Torinese');
  assert.deepEqual(matches('Via Turin 160'), [], 'a city alias is not a street synonym');
});

test('a civic present only in neighbouring municipalities is a fallback and never an invented Torino address', () => {
  assert.deepEqual(matches('Via Roma 20 Torino'), []);
  const suggestions = matches('Via Roma 20');
  assert.deepEqual(suggestions.map(hit => [hit.rank, hit.place.address]), [[4, '10025 Pino Torinese'], [4, 'Rivoli']]);
  assert.equal(first('Via Roma 20 Rivoli').place.id, 'osm:N:12158165181');
  assert.equal(first('Via Roma 20', rivoli).rank, 12);
  const derived = first('Via Roma 20 Pino Torinese');
  assert.equal(derived.place.id, 'address:osm:N:7624072399');
  assert.equal(derived.place.provenance?.[0]?.resource, 'poi');
  const surface = first('Via Nizza 230');
  assert.equal(surface.place.id, 'osm:W:625793282');
  assert.equal(surface.place.provenance?.[0]?.resource, 'surface');
});

test('editing a destination from south Torino shows closer same-number businesses before another town', () => {
  const south = first('Via Nizza 224').place.coordinate;
  const pino = { latitude: 45.043, longitude: 7.765 };
  const rows = searchLocalPlaces('via roma 20', south);
  assert.deepEqual(rows.slice(0, 2).map(row => row.name), ['Anna Caffè', 'Desigual']);
  assert.ok(rows.some(row => row.kind === 'address' && row.address === '10025 Pino Torinese'));
  assert.equal(first('Via Roma 20', south).rank, 4);
  assert.equal(first('Via Roma 20 Pino Torinese', south).rank, 13);
  assert.equal(first('Via Roma 20 10025', south).rank, 12);
  assert.equal(searchLocalPlaces('via roma 20', pino)[0]!.address, '10025 Pino Torinese');
  assert.equal(searchLocalPlaces('via roma 20', rivoli)[0]!.address, 'Rivoli');
});

test('letter and bis suffixes are distinct and never recovered by dropping part of the number', () => {
  for (const text of ['Via Po 4a', 'Via Po 4/A', 'V. Po 4 A', 'Via Po 4 A Torino']) {
    assert.equal(first(text).place.id, 'osm:N:4736054566', text);
  }
  assert.equal(first('Via Po 4 a Torino').place.id, first('Via Po 4').place.id);
  assert.notEqual(first('Via Po 4').place.id, first('Via Po 4a').place.id);
  for (const text of ['Via Po 14 bis/A', 'Via Po 14bis/A', 'Via Po 14bisa Torino']) {
    assert.equal(first(text).place.id, 'osm:N:4736054636', text);
  }
  assert.notEqual(first('Via Po 14').place.id, first('Via Po 14 bis/A').place.id);
  assert.equal(first('Via Nizza 224/B').place.id, 'osm:N:4735799591');
  assert.equal(first('Corso Marconi 31 bis B Torino').place.id, first('Corso Marconi 31bis/B').place.id);
  for (const text of ['Via Po 14bis/B', 'Via Nizza 224c', 'Via Nizza 230/14', 'Nizza 230/14', 'Via Po 9999']) {
    assert.deepEqual(matches(text), [], text);
  }
});

test('street type and surname survive abbreviations, reversed names, omission and one typo', () => {
  for (const text of [
    'Via Giuseppe Garibaldi 14', 'Via G. Garibaldi 14', 'Garibaldi 14', 'Via Garibaldi G. 14',
    'Via Garibaldi Giuseppe 14', 'V. Garibaldi numero 14',
  ]) assert.equal(first(text).place.id, 'osm:N:4736080446', text);
  for (const [typed, exact] of [
    ['Corso Ferrucci 105', 'Corso Francesco Ferrucci 105'], ['Via Cigna 118', 'Via Francesco Cigna 118'],
    ['C.so De Gasperi 14', 'Corso Alcide De Gasperi 14'], ['Via Micca 10', 'Via Pietro Micca 10'],
    ['C.so V. Emanuele II 72a', 'Corso Vittorio Emanuele II 72a'],
    ['Via Cavour 44', 'Via Camillo Benso Conte di Cavour 44'], ['P.zza Castello', 'Piazza Castello'],
    ['Lungopo Diaz', 'Lungo Po Armando Diaz'], ['Via Palazzo di Citta 6', 'Via Palazzo di Città 6'],
  ] as const) assert.equal(first(typed).place.id, first(exact).place.id, typed);
  for (const text of ['Via Nizaz 224', 'Niza 224', 'Via Nizzaa 224']) {
    assert.equal(first(text).place.id, 'osm:N:4735799592', text);
    assert.equal(first(text).rank, 4, text);
  }
  assert.equal(first('Via Bardonecchia 35').place.id, 'osm:N:4734736800');
  assert.deepEqual(matches('Via Giovanni 15'), [], 'a given name alone must not supply a missing surname');
  assert.deepEqual(matches('Piazza Nizza 224'), [], 'another street with the same name is a different address');
  const prefix = matches('Via N');
  assert.equal(prefix.length, 61);
  assert.ok(prefix.every(hit => hit.rank === 6 && /^Via N/i.test(hit.place.name)));
  assert.equal(first('Via Garib').place.name, 'Via Giuseppe Garibaldi');
});

test('dates and geographic words can be part of the street, and conflicting segment aliases cannot transfer numbers', () => {
  assert.equal(first('Via XX Settembre').place.name, 'Via Venti Settembre');
  assert.equal(first('Via 20 Settembre 1').place.id, first('Via Venti Settembre 1').place.id);
  assert.equal(first('Via Italia').place.name, 'Via Italia');
  assert.equal(first('Via Grande Torino').place.name, 'Via Grande Torino');
  assert.equal(first('Strada Antica di Rivoli').place.name, 'Strada Antica di Rivoli');
  assert.equal(first('Via San Secondo 12').place.id, 'osm:N:4735718924');
  assert.equal(first('Via Po Torino').place.name, 'Via Po');
  assert.deepEqual(matches('C.so Tassoni 59').map(hit => hit.place.name), ['Corso Tassoni 59']);
  assert.equal(first('Piazza Carlina').place.name, 'Piazza Carlo Emanuele II');
  assert.equal(first('Piazza C.L.N. 251 Torino').place.id, first('Piazza CLN 251').place.id);
  assert.ok(matches('Piazza CLN').every(hit => hit.name === 'piazza cln'));
  assert.equal(first('Strada Provinciale 92').place.kind, 'street');
  assert.equal(first('Parco Ignazio Michelotti 11a Torino').place.id, 'osm:N:4735657790');
  assert.equal(first('Località Favorita 1 Caselette').place.id, 'osm:W:698131251');
  assert.equal(first('Zona Industriale 10 Trana').place.id, 'osm:N:13014452738');
});

test('a municipality can also be the last word of a different street', () => {
  const ambiguous = matches('Via Torino Pianezza');
  assert.ok(ambiguous.some(hit => hit.place.name === 'Via Torino Pianezza' && hit.place.address === 'Torino'));
  assert.ok(ambiguous.some(hit => hit.place.name === 'Via Torino' && hit.place.address === 'Pianezza'));
  assert.deepEqual(matches('Via Torino a Pianezza').map(hit => hit.place.name), ['Via Torino']);
  assert.equal(first('Via Torino Pianezza', milano).place.address, 'Pianezza');
});

test('all packaged locality names resolve, including numbers, alternative spellings and same-name neighbourhoods', () => {
  const { areas } = require('../data/osm-streets.json') as { areas: [string, string, unknown, number][] };
  for (const [name, , , id] of areas) {
    // A standalone "fontanelle" asks for drinking water. Name the hamlet explicitly.
    const text = name === 'Fontanelle' ? 'località Fontanelle' : name;
    assert.ok(matches(text).some(hit => hit.rank === 11 && hit.place.id === 'osm:N:' + id), name);
  }
  assert.equal(first('quartiere San Salvario').place.kind, 'area');
  assert.equal(first('Turin').place.id, 'osm:N:63621589');
  assert.equal(first('Leinì').place.name, 'Leini');
  assert.equal(first('S. Salvario').place.name, 'San Salvario');
  assert.equal(first('San Savlario').place.name, 'San Salvario');
  assert.equal(first('Italia 61 Torino').place.kind, 'area');
  assert.equal(first('Centro').place.address, 'Torino');
  assert.equal(first('Centro Venaria Reale').place.address, 'Venaria Reale');
  assert.equal(first('Centro San Mauro Torinese').place.id, 'osm:N:7976096775');
  assert.equal(first('Torino centro').place.id, 'osm:N:6173666600');
  assert.equal(first('Torino San Paolo').place.name, 'Borgo San Paolo');
  assert.equal(first('S. Paolo').place.name, 'Borgo San Paolo');
  assert.equal(first('Le Vallette').place.name, 'Vallette');
  assert.equal(first('Torin').rank, 6);
  assert.equal(first('San Mauro').rank, 6);
  assert.ok(matches('Riva').every(hit => hit.rank === 4), 'an ambiguous prefix remains a suggestion');
});

test('station, business, line, category and pin queries do not turn into address suggestions', () => {
  for (const text of [
    '', 'n', '45.0703, 7.6869', 'https://example.org/', 'fermata Castello', '472', 'linea 4', '13+',
    'GTT 15 verso Brissogne', 'Metro Nizza', 'Porta Nuova', 'Torino Porta Susa', 'Torino Lingotto',
    'stazione', 'Stazione di Torino Porta Nuova', 'farmacie vicino a me', 'farmacia via po', 'fontanelle',
    'Pizza 224', 'Bar 15', 'Amen Bar', 'Hangar 107', 'Eataly Lingotto', 'Mole Antonelliana', 'Museo Egizio',
  ]) assert.deepEqual(matches(text), [], text);
});
