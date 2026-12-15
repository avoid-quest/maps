import test from 'node:test';
import assert from 'node:assert/strict';
import type { Place, SearchResult } from '../../domain/types';
import { osmVenues } from '../../services/osm-venues';
import { placeCatalog } from '../../services/place-catalog';
import { searchLocalResult } from '../../services/search';
import { planQuery } from '../../services/search-language';
import { includeSavedPlaces } from './saved-matches';

const center = { latitude: 45.07, longitude: 7.68 };
const empty: SearchResult = {
  source: 'locale', places: [], warnings: [], resultLimit: 60, truncated: false,
  coverage: { bounds: [7, 45, 8, 46], centerInside: true, radiusMeters: null, extent: 'package' },
};
const saved: Place = {
  id: 'saved', name: 'Caffè Prova', address: 'Via Po 11, Torino', source: 'fixture', attributions: ['fixture'],
  coordinate: { ...center }, distanceMeters: 900,
};
const find = (text: string, result = empty) => includeSavedPlaces(result, [saved], planQuery(text), center);

test('typing can find an explicit save offline without reviving an old map distance', () => {
  for (const text of ['caffe pro', 'prova', 'Caffè Prova', 'v. Po 11']) {
    const first = find(text).places[0];
    assert.equal(first?.id, saved.id, text);
    assert.deepEqual(first.attributions, saved.attributions);
    assert.equal(first.distanceMeters, 0);
  }
  assert.equal(saved.distanceMeters, 900);
  for (const text of ['', 'c', 'caffè', 'ristoranti', 'Via Po 1', 'torino', 'fermata Prova', '11']) {
    assert.equal(find(text), empty, text);
  }
});

test('a saved branch cannot override nearer results or leak back into another search area', () => {
  const plan = planQuery('Prova vicino a me');
  const another = { ...saved, id: 'another', coordinate: { ...center, latitude: 45.08 } };
  const local = { ...empty, coverage: { ...empty.coverage, radiusMeters: 5000 } };
  const nearby = { ...local, places: [saved] };
  assert.equal(includeSavedPlaces(nearby, [another], plan, center), nearby);
  assert.equal(includeSavedPlaces(local, [another], plan, center).places[0]!.id, 'another');
  assert.equal(includeSavedPlaces(local, [saved], plan, { latitude: 45.46, longitude: 9.19 }), local);
});

test('saved suggestions never displace a requested address, duplicate a result or override a newer record', () => {
  const address: Place = { ...saved, id: 'address', kind: 'address', name: 'Via Po 11' };
  const newer = { ...saved, phone: '011 123456' };
  const capped = { ...empty, places: [address, newer], resultLimit: 2 };
  assert.deepEqual(find('Via Po 11', capped).places, [address, newer]);
  assert.equal(find('Prova', capped).places[0], newer);
  const merged = find('Via Po 11', { ...empty, resultLimit: 1, places: [address] });
  assert.deepEqual(merged.places, [address]);
  assert.equal(merged.truncated, true);
});

test('old branch saves cannot reinsert a disputed pin or duplicate a corroborated branch', () => {
  const wrong = placeCatalog.materialize('overture:fc7e6789-ca1d-4b62-a78e-6af0f8c06f33')!;
  const old = osmVenues().materialize('osm:N:10794920701')!;
  const term = 'Carrefour Express';
  const result = searchLocalResult(term, old.coordinate);
  const choices = includeSavedPlaces(result, [wrong, old], planQuery(term), old.coordinate);
  assert.deepEqual(choices.places, result.places);
  assert.equal(choices.places[0]?.id, 'overture:0b49a4a4-af6f-41a8-af33-92f1a40d5c90');
  assert.equal(includeSavedPlaces(empty, [wrong], planQuery('via bertola 15b'), center), empty);
});
