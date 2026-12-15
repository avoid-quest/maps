import test from 'node:test';
import assert from 'node:assert/strict';
import { placeCategoryLabel } from './category-label';
import { osmVenues } from '../../services/osm-venues';

test('OpenStreetMap values from online search are shown in Italian', () => {
  assert.equal(placeCategoryLabel('tower'), 'Torre');
  assert.equal(placeCategoryLabel('attraction'), 'Attrazione');
  assert.equal(placeCategoryLabel('museum'), 'Museo');
  assert.equal(placeCategoryLabel('place_of_worship'), 'Luogo di culto');
  assert.equal(placeCategoryLabel('bus_stop'), 'Fermata bus');
  assert.equal(placeCategoryLabel('residential'), 'Via');
});

test('the offline place catalog retains its source tags and supplies specific labels in Italian', () => {
  const categories = new Set(osmVenues().entries.map(place => place.category));
  assert.ok(categories.has('pastry'));
  for (const tag of categories) {
    const label = placeCategoryLabel(tag);
    assert.ok(label !== 'Luogo' && label !== 'Attività', String(tag));
  }
  for (const [tag, label] of Object.entries({
    pastry: 'Pasticceria', car_repair: 'Autofficina', optician: 'Ottico', beauty: 'Centro estetico',
    chemist: 'Prodotti per la casa e la persona', pharmacy: 'Farmacia', coffee: 'Negozio di caffè', cafe: 'Caffè',
    water_point: 'Punto acqua', drinking_water: 'Acqua potabile',
  })) assert.equal(placeCategoryLabel(tag), label);
});

test('Overture categories share everyday labels while unknown subcategories retain their families', () => {
  assert.equal(placeCategoryLabel('pizza_restaurant'), 'Pizzeria');
  assert.equal(placeCategoryLabel('cafe'), 'Caffè');
  assert.equal(placeCategoryLabel('sushi_restaurant'), 'Sushi');
  assert.equal(placeCategoryLabel('seafood_restaurant'), 'Ristorante di pesce');
  assert.equal(placeCategoryLabel('produce_store'), placeCategoryLabel('greengrocer'));
  assert.equal(placeCategoryLabel('shopping_mall'), placeCategoryLabel('mall'));
  assert.equal(placeCategoryLabel('bistro'), 'Bistrot');
  assert.equal(placeCategoryLabel('unknown_restaurant'), 'Ristorante');
  assert.equal(placeCategoryLabel('vintage_clothing_store'), 'Negozio');
  assert.equal(placeCategoryLabel('some_unknown_overture_kind'), 'Attività');
});

test('multi-value tags use the first known value; untranslated provider values never leak', () => {
  assert.equal(placeCategoryLabel('bar;restaurant'), 'Bar');
  assert.equal(placeCategoryLabel('vending_machine;cafe'), 'Caffè', 'a specific label beats the generic business family');
  assert.equal(placeCategoryLabel('unknown_store | pastry'), 'Pasticceria');
  assert.equal(placeCategoryLabel('vending_machine;windmill'), 'Attività');
  assert.equal(placeCategoryLabel('windmill;tower'), 'Torre');
  assert.equal(placeCategoryLabel('Tower Hill'), 'Luogo', 'capitalised or spaced provider text is not trusted as Italian');
  assert.equal(placeCategoryLabel('Café'), 'Luogo');
});

test('provider strings never resolve inherited object properties', () => {
  for (const value of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf;bar']) {
    const label = placeCategoryLabel(value);
    assert.equal(typeof label, 'string', value);
  }
  assert.equal(placeCategoryLabel('constructor'), 'Luogo');
  assert.equal(placeCategoryLabel('valueOf;bar'), 'Bar');
});

test('unknown raw tags never leak; app-written Italian labels pass through', () => {
  assert.equal(placeCategoryLabel('yes'), 'Luogo');
  assert.equal(placeCategoryLabel('windmill'), 'Luogo');
  assert.equal(placeCategoryLabel(''), 'Luogo');
  assert.equal(placeCategoryLabel(null), 'Luogo');
  assert.equal(placeCategoryLabel('Fermata GTT'), 'Fermata GTT');
});
