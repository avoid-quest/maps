import test from 'node:test';
import assert from 'node:assert/strict';
import { geoUri } from '../features/app/external-link';
import { coordinateText, openStreetMapUrl, placeShareText } from '../features/places/place-sharing';
import { COORDINATE_SOURCE, pinQuery, pointAsPlace } from './coordinate-query';
import { preparePlaceSearch, shouldSearchOnline } from './search';
import { planQuery } from './search-language';

const turin = { latitude: 45.0703, longitude: 7.6869 };
const elsewhere = { latitude: -33.8688, longitude: 151.2093 };
const pin = { name: 'Caffè e tè (cortile)', coordinate: turin };

test('pasting the shared message, Android intent or localised numbers opens one identical pin', () => {
  for (const text of [
    coordinateText(pin), geoUri(pin), openStreetMapUrl(pin), placeShareText(pin), openStreetMapUrl(pin).replace('https://www.', ''),
    placeShareText(pin).replace(/\n/g, ''), 'geo:0,0?q=45.0703%2C7.6869(Caff%C3%A8)',
    'geo:45.0703,7.6869?z=16', '45,0703; 7,6869', '45,0703 7,6869', '45,0703, 7,6869',
    '45.0703, +7.6869', '45.0703° N, 7.6869° E', 'N45.0703 E7.6869', 'N 45,0703° E 7,6869°',
    'Castello\n45.0703, 7.6869', 'Castello 45.0703,7.6869', '45.0703, 7.6869 (Castello)',
    'Castello (45.0703,7.6869)', '(45.0703, 7.6869)', '@45.0703,7.6869', '[45.0703, 7.6869]',
    'Castello: 45,0703; 7,6869', '45.0703 7.6869 Castello', 'Castello · N45.0703 E7.6869',
    'Castello 45.0703N 7.6869E', '45.0703 N / 7.6869 E (Castello)',
    'lat: 45.0703 lon: 7.6869', 'latitudine 45,0703 longitudine 7,6869', 'lng=7.6869&lat=45.0703',
  ]) {
    const result = preparePlaceSearch(text, elsewhere, 'local-and-online');
    assert.equal(result.online, undefined, text);
    assert.equal(result.local.source, COORDINATE_SOURCE);
    assert.deepEqual(result.local.warnings, []);
    assert.equal(result.local.places.length, 1, text);
    const place = result.local.places[0]!;
    assert.deepEqual(place.coordinate, turin);
    assert.equal(place.id, 'point:45.070300,7.686900');
    assert.equal(place.id, pointAsPlace(turin, 'Punto scelto sulla mappa').id);
    assert.ok(place.distanceMeters! > 1_000_000);
    assert.deepEqual(place.attributions, []);
  }
  assert.deepEqual(pinQuery('−33.8688,151.2093')?.coordinate, elsewhere);
  assert.deepEqual(pinQuery('33.8688 S 151.2093 E')?.coordinate, elsewhere);
  assert.deepEqual(pinQuery('S33.8688 E151.2093')?.coordinate, elsewhere);
  assert.deepEqual(pinQuery('N 45.07° W 7.68°')?.coordinate, { latitude: 45.07, longitude: -7.68 });
  assert.deepEqual(pinQuery('45.07, 7.68 (Castello)')?.coordinate, { latitude: 45.07, longitude: 7.68 });
  assert.deepEqual(pinQuery('12N34W')?.coordinate, { latitude: 12, longitude: -34 });
  assert.deepEqual(pinQuery('Castello [45, 7]')?.coordinate, { latitude: 45, longitude: 7 });
});

test('no typed coordinate prefix, incomplete geo intent or invalid link is eligible for online lookup', () => {
  for (const text of ['45.0703, 7.6869', '-33.8688,151.2093', '45,0703; 7,6869',
    'N45.0703 E7.6869', '(45.0703, 7.6869)', '@45.0703,7.6869', geoUri(pin), openStreetMapUrl(pin)]) {
    const start = text.includes(':') ? text.indexOf(':') + 1 : 1;
    for (let i = start; i <= text.length; i++) {
      const partial = text.slice(0, i);
      assert.equal(shouldSearchOnline(partial), false, partial);
    }
  }
  for (const text of [
    '45.0703,', '45.0703,7.68x', '91, 7', '45, -181', '90, 0', '-89.999,0',
    'geo:0,0?q', 'geo:0,0?q=', 'geo:0,0?q=%zz', 'geo:0,0?q=unsupported',
    'https://www.openstreetmap.org/?mlat=45.07', 'https://maps.example.org/?private=1',
    'Nome del luogo https://www.openstreetmap.org.example.org/?mlat=45&mlon=7',
    'maps.app.goo.gl/example', 'maps.example.org/?q=45,7', 'lat=45.0703&lat=7.6869', '45°04′13″N 7°41′13″E',
    'N45° 4′ 13.1″ E7° 41′ 12.8″', 'Castello 45°04′13″N 7°41′13″E', 'Castello N45 4 13.1 E7 41 12.8',
    'Torino 45º 4\' 13.1" N 7º 41\' 12.8" E', 'osm:45,7', 'openstreetmap:45,7', 'here-route:45,7',
    'mymaps:ll=45,7', 'https%3A%2F%2Fexample.org', 'Piazza 18 Dicembre 45.0734,7.6655',
    'Castello 45.0703,', 'Castello 45.0703,7.6869x', 'Castello 45.0703, 7.6869 → 45.03,7.66',
    'maps:q=45.0703,7.6869', 'google.navigation:q=45.0703,7.6869', 'geo:0,0?daddr=45.07,7.68',
    'Cerca su maps:address=Castello', 'intent:place?id=42', 'maps.apple.com/?ll=45.0703,7.6869',
    'geo:0,0?q=Castello%2045.0703,7.6869', 'http:/example.org/maps?q=45.0703,7.6869',
    'Visita <https://example.org/maps?q=45.0703,7.6869>', 'lat:45.0703', 'N45.0703 W', 'Castello @45.07,',
  ]) {
    const result = preparePlaceSearch(text, turin, 'local-and-online');
    assert.equal(result.online, undefined, text);
    assert.deepEqual(result.local.places, [], text);
    assert.equal(result.local.warnings.length, 1, text);
  }
  assert.match(pinQuery('91, 7')!.warning!, /intervallo/);
  assert.match(pinQuery('90, 7')!.warning!, /poli/);
});

test('bare stop numbers, special line variants and street addresses keep their own interpretation', () => {
  for (const text of ['4', '16 CS', '58/', '13+', '472', '10N', 'N4', 'S1']) {
    assert.equal(planQuery(text).pin, undefined, text);
    assert.equal(planQuery(text).onlyTransit, true, text);
  }
  for (const text of ['Via Po 1', '14 Via Garibaldi', '45 RPM', 'Via Po, 4, 10124 Torino',
    'Via Po 1,10124 Torino', '1° Maggio', 'Via Po n° 4', 'Corso Moncalieri 29', 'Piazza 18 Dicembre 1',
    'Via Roma 10 N', 'Via Po 4 N 10124 Torino', 'Caffè 2.0', '10 Corso Como', 'Via S. Donato 12',
    'Piazza IV Marzo, 7', '45 Via Europa', 'Torino: Via Po 1', 'Via Lat 15']) {
    assert.equal(planQuery(text).pin, undefined, text);
    assert.equal(shouldSearchOnline(text), true, text);
  }
});
