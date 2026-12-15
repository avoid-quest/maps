import assert from 'node:assert/strict';
import test from 'node:test';
import type { SearchResult } from '../../domain/types';
import { pointAsPlace } from '../../services/coordinate-query';
import { endpointText } from '../planner/saved-journey';
import { namedPins, withNamedPins } from './named-pins';

const center = { latitude: 45.0703, longitude: 7.6869 };
const pin = pointAsPlace(center);
const other = pointAsPlace({ latitude: 45.46, longitude: 9.19 });
const names = new Map([[other.id, 'Portico ovest · secondo'], [pin.id, 'Pòrtico ovest']]);
const result: SearchResult = {
  places: [pin], warnings: [], source: 'locale', resultLimit: 60, truncated: false,
  coverage: { bounds: [7, 45, 8, 46], centerInside: true, radiusMeters: null, extent: 'package' },
};

test('typed pin labels outrank partial names, remain private and never change their shareable name', () => {
  const { local, ids } = namedPins('Portico OVEST', names);
  assert.ok(local);
  assert.deepEqual(ids, [pin.id, other.id]);
  const { places } = withNamedPins(result, ids, [other, pin], center);
  assert.deepEqual(places.map(item => item.id), ids);
  assert.equal(places[0]!.name, 'Punto sulla mappa');
  assert.equal(places[0]!.distanceMeters, 0);
  assert.ok(places[1]!.distanceMeters! > 100_000);
  const nearby = withNamedPins({ ...result, coverage: { ...result.coverage, radiusMeters: 5000 } }, ids, [other, pin], center);
  assert.deepEqual(nearby.places.map(place => place.id), [pin.id]);
  assert.deepEqual(withNamedPins(result, ids, [], center), result);
  assert.equal(endpointText(pin.name, center, true, names), 'Pòrtico ovest');
  assert.equal(endpointText('La tua posizione', center, false, names), 'La tua posizione');
  assert.equal(endpointText('Museo', center, true, names), 'Museo');
  assert.equal(endpointText(pin.name, center, true, new Map()), '45.070300, 7.686900');
});

test('the privacy check also covers the read window, prefixes, accents, and qualified input', () => {
  assert.equal(namedPins('Portico', null).local, true);
  for (const typed of ['p', 'pòr', 'Ove', 'Portico-oves', 'Torino Portico ovest', 'Portico ovest a Torino']) {
    assert.ok(namedPins(typed, names).local, typed);
  }
  for (const typed of ['Piazza Castello', 'Portici', 'Torino', 'Via Roma 10']) {
    assert.equal(namedPins(typed, names).local, false, typed);
  }
  assert.deepEqual(namedPins('東京', new Map([[pin.id, '東京駅']])).ids, [pin.id]);
});
