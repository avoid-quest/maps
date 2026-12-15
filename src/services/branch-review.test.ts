import assert from 'node:assert/strict';
import test from 'node:test';
import { placeHours, positionNote, sourceLines } from '../features/places/place-detail-model';
import { distanceMeters } from './geo';
import { osmVenues } from './osm-venues';
import { placeCatalog } from './place-catalog';
import { savedPlace } from './saved-place';
import { enrichMapPlace, searchLocalPlaces } from './search';

const bertola = { latitude: 45.070156, longitude: 7.680694 };
const officialWebsite = 'https://www.carrefour.it/punti-vendita/carrefour-express-torino-via-bertola-15b-3994.html';
const wrongBranch = 'https://www.carrefour.it/punti-vendita/carrefour-express-torino-via-monte-di-pieta-n24-1564.html';
const copiedHours = 'Mo-Sa 08:00-21:00; Su 10:00-20:00';

test('branch name, civic, official phone and pin agree across queries and a tap on the storefront', () => {
  const civic = searchLocalPlaces('Via Bertola 15b', bertola)[0]!;
  assert.equal(civic.kind, 'address');
  const pin = enrichMapPlace({ id: 'map:1', coordinate: bertola, name: 'Carrefour Express', attributions: [], source: 'Map' });
  const results = ['Carrefour Express', 'Carrefour Bertola', 'Carrefour Express Bertola', 'Carrefour via Bertola 15/B',
    'Via Antonio Giuseppe Bertola 15b'].map(query => {
    const matches = searchLocalPlaces(query, bertola).filter(place =>
      /carrefour/i.test(place.name) && /bertola/i.test(place.address ?? ''));
    assert.equal(matches.length, 1, query);
    return matches[0]!;
  });
  for (const result of [pin, ...results]) {
    assert.equal(result.id, 'overture:0b49a4a4-af6f-41a8-af33-92f1a40d5c90');
    assert.ok(distanceMeters(civic.coordinate, result.coordinate) < 15);
    assert.equal(result.phone, '0115613203');
    assert.equal(result.website, officialWebsite);
    assert.equal(placeHours(result), null);
    assert.ok(result.provenance?.some(source => source.record_id === 'node/10794920701'));
    assert.ok(result.provenance?.some(source => source.dataset === 'Overture'));
    assert.match(sourceLines(result).join(' '), /14\/12\/2026/);
    const saved = savedPlace(result)!;
    assert.equal(saved.website, officialWebsite);
    assert.equal(placeHours(saved), null);
    assert.deepEqual(sourceLines(saved), sourceLines(result));
  }
});

test('withhold only the disputed branch link and hours from old saves and changed sources', () => {
  const original = {
    ...osmVenues().materialize('osm:N:10794920701')!, attributions: ['OSM'], conflictingContacts: undefined,
    website: wrongBranch, openingHours: copiedHours,
  };
  const saved = savedPlace(original)!;
  assert.equal(saved.id, original.id);
  assert.equal(saved.website, null);
  assert.equal(saved.openingHours, undefined);
  assert.equal(saved.conflictingContacts, true);
  assert.equal(original.website, wrongBranch);
  assert.equal(original.openingHours, copiedHours);
  assert.deepEqual(saved.provenance, original.provenance);
  assert.deepEqual(savedPlace(saved), saved);
  const updated = savedPlace({ ...original, website: officialWebsite, openingHours: 'Mo-Sa 08:00-20:30' })!;
  assert.equal(updated.website, officialWebsite);
  assert.equal(updated.openingHours, 'Mo-Sa 08:00-20:30');
  assert.equal(updated.conflictingContacts, undefined);
  assert.equal(savedPlace({ ...original, openingHours: 'Mo-Sa 08:00-20:30' })!.openingHours, 'Mo-Sa 08:00-20:30');
  const pieta = osmVenues().materialize('osm:N:9891868875')!;
  assert.equal(pieta.website, wrongBranch);
  assert.equal(pieta.openingHours, copiedHours);
  assert.equal(savedPlace(pieta)!.website, wrongBranch);
});

test('other branches of a chain keep their own website and schedule', () => {
  const breglio = osmVenues().materialize('osm:N:10682653682')!;
  const vibo = osmVenues().materialize('osm:N:4733986957')!;
  assert.equal(breglio.website, null);
  assert.equal(breglio.openingHours, undefined);
  assert.ok(breglio.phone && breglio.phone !== vibo.phone);
  assert.match(vibo.website!, /vibo-n-42/);
  assert.equal(vibo.openingHours, 'Mo-Sa 08:00-20:00; Su 09:00-13:00');
  const [pam] = searchLocalPlaces('Pam Venti Settembre', bertola);
  assert.equal(pam?.id, 'osm:N:8298411056');
  assert.equal(pam.website, null);
  assert.equal(pam.conflictingContacts, true);
  assert.match(searchLocalPlaces('Pam Bogino', bertola)[0]!.website!, /torino-bogino/);
});

test('a disputed duplicate pin stays visible only as an explicitly saved point with a civic warning', () => {
  const raw = placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33')!;
  const saved = savedPlace(raw)!;
  assert.ok(distanceMeters(saved.coordinate, bertola) > 750);
  assert.deepEqual(saved.coordinate, raw.coordinate);
  assert.equal(saved.id, raw.id);
  assert.match(positionNote(saved)!, /Via Bertola 15/);
  assert.equal(positionNote({ ...saved, coordinate: bertola }), null);
  for (const query of ['Carrefour', 'Carrefour Express Bertola', 'alimentari', 'Via Bertola 15b']) {
    assert.ok(!searchLocalPlaces(query, raw.coordinate).some(place => place.id === raw.id), query);
  }
  const supplied = { id: 'map:2', coordinate: raw.coordinate, name: raw.name, source: 'Map', attributions: [] };
  assert.deepEqual(enrichMapPlace(supplied), supplied);
});
