import test from 'node:test';
import assert from 'node:assert/strict';
import { confidenceLabel, freshnessLabel, needsFullWidthName, placeActionLayout, placeHours, positionNote, sourceDate, sourceLines, websiteLabel } from './place-detail-model';

test('websites read without scheme, www or trailing slash', () => {
  assert.equal(websiteLabel('https://www.eataly.net/it_it/negozi/torino-lagrange'), 'eataly.net/it_it/negozi/torino-lagrange');
  assert.equal(websiteLabel('http://example.it/'), 'example.it');
  assert.equal(websiteLabel('example.it/menu'), 'example.it/menu');
});

test('source dates keep the upstream date part, with or without a timezone', () => {
  assert.equal(sourceDate('2026-09-17T22:52:12Z'), '17/09/2026');
  assert.equal(sourceDate('2022-02-03T08:09:10'), '03/02/2022');
  assert.equal(sourceDate(''), null);
  assert.equal(sourceDate(null), null);
  assert.equal(sourceDate('2026-02-29'), null);
  assert.equal(sourceDate('2024-02-29'), '29/02/2024');
  assert.equal(freshnessLabel({ dataUpdatedAt: '' }), 'Data di aggiornamento non indicata dalla fonte');
  assert.equal(freshnessLabel({ dataUpdatedAt: '2026-09-17T22:52:12Z' }), 'Ultimo aggiornamento indicato dalle fonti: 17/09/2026');
});

test('the place action row preserves the direction label and both 48 dp targets as text scales', () => {
  for (const width of [320, 340, 360, 390, 392, 400, 412, 434]) {
    for (const scale of [1, 1.15, 1.3, 1.5, 1.75, 2]) {
      const { showSaveLabel, showDirectionsIcon, narrowPadding, compactDirections } = placeActionLayout(width, scale);
      const available = width - 24 - (narrowPadding ? 16 : 32) - 16;
      const save = showSaveLabel ? 70 + Math.ceil(58 * scale) : 48;
      const directions = compactDirections ? 16 + Math.ceil(74 * scale) : 40 + (showDirectionsIcon ? 28 : 0) + Math.ceil(83 * scale);
      assert.ok(directions + save + 48 <= available, `width ${width} dp, font scale ${scale}`);
    }
  }
  assert.equal(placeActionLayout(412, 1).showSaveLabel, true);
  assert.equal(placeActionLayout(360, 1).showDirectionsIcon, true);
  assert.equal(placeActionLayout(360, 1.5).showDirectionsIcon, false);
});

const osm = {
  dataset: 'OpenStreetMap', license: 'ODbL-1.0', record_id: 'node/123', provider: 'BBBike', resource: 'amenity:cafe',
  version: '2026-12-12T00:00:00Z', update_time: '2023-01-14T09:00:00Z',
};
const boundary = { ...osm, record_id: 'relation/43992', resource: 'boundary:administrative', update_time: '2026-11-11T14:32:25Z' };

test('place, municipal boundary and extract dates remain distinct alongside other contributors', () => {
  const credit = '© OpenStreetMap contributors · ODbL';
  assert.deepEqual(sourceLines({
    provenance: [osm, boundary, { dataset: 'meta', license: 'CDLA-Permissive-2.0', property: '/properties/names' }],
    attributions: [credit, 'meta · CDLA-Permissive-2.0'],
  }), [
    'OpenStreetMap · ODbL-1.0 · node/123 · ultima modifica 14/01/2023 · estratto BBBike del 12/12/2026',
    'OpenStreetMap (confine comunale) · ODbL-1.0 · relation/43992 · ultima modifica 11/11/2026 · estratto BBBike del 12/12/2026',
    'meta (nome) · CDLA-Permissive-2.0 · data non indicata', credit,
  ]);
  assert.deepEqual(sourceLines({ provenance: [{ ...osm, update_time: null }], attributions: [] }), [
    'OpenStreetMap · ODbL-1.0 · node/123 · data di modifica non indicata · estratto BBBike del 12/12/2026',
  ]);
});

test('a provider field cannot resolve a method or render an inherited object', () => {
  for (const key of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.deepEqual(sourceLines({ provenance: [{ dataset: 'Test', property: '/properties/' + key }], attributions: [] }),
      [`Test (${key}) · data non indicata`]);
  }
});

test('place hours show a schedule with uncertainty, never verification or an open-now claim', () => {
  const provenance = [osm, boundary];
  assert.deepEqual(placeHours({ openingHours: 'Mo-Su 12:00-01:00', provenance }), {
    title: 'Orari di apertura', lines: ['Tutti i giorni · 12:00–01:00 (giorno dopo)'], raw: false,
    note: 'OpenStreetMap · Gli orari possono cambiare. Verifica prima di partire.',
  });
  const exception = 'Tu-Su 09:00-18:30; Dec 25 off; Mo 09:00-14:00';
  const raw = placeHours({ openingHours: exception, provenance });
  assert.equal(raw?.title, 'Orari nel formato originale');
  assert.deepEqual(raw?.lines, [exception]);
  assert.equal(placeHours({ provenance }), null);
  assert.equal(placeHours({ kind: 'address', provenance, openingHours: '24/7' }), null);
});

test('distinguish mapped entrances from representative street and building points', () => {
  assert.match(positionNote({ kind: 'street' })!, /numero civico/);
  assert.match(positionNote({ kind: 'area' })!, /confini/);
  for (const resource of ['surface', 'poi']) {
    assert.match(positionNote({ kind: 'address', provenance: [{ ...osm, resource }, boundary] })!, /ingresso/);
  }
  assert.equal(positionNote({ kind: 'address', provenance: [{ ...osm, resource: 'entrance' }, boundary] }), null);
  assert.equal(positionNote({ kind: 'place', provenance: [osm, boundary] }), null);
});

test('each contributing record is listed with the field it supplied, its licence and its date', () => {
  const lines = sourceLines({
    provenance: [
      { dataset: 'meta', license: 'CDLA-Permissive-2.0', property: '', update_time: '2026-09-14T00:00:00.000Z' },
      { dataset: 'Overture', license: 'CDLA-Permissive-2.0', property: '/properties/confidence', update_time: '2026-09-17T22:52:12Z' },
      { dataset: 'Foursquare', license: 'Apache-2.0', property: '/properties/phones/0', update_time: null },
    ],
    attributions: ['meta · CDLA-Permissive-2.0', 'Overture · CDLA-Permissive-2.0', 'Foursquare · Apache-2.0', 'Telefono corretto da sito ufficiale · https://example.it/ · 2026-10-11'],
  });
  assert.deepEqual(lines, [
    'meta · CDLA-Permissive-2.0 · aggiornato il 14/09/2026',
    'Overture (affidabilità) · CDLA-Permissive-2.0 · aggiornato il 17/09/2026',
    'Foursquare (telefono) · Apache-2.0 · data non indicata',
    'Telefono corretto da sito ufficiale · https://example.it/ · 2026-10-11',
  ]);
  assert.deepEqual(sourceLines({ attributions: ['© OpenStreetMap contributors · ODbL'] }), ['© OpenStreetMap contributors · ODbL']);
});

test('confidence is an existence estimate for Overture records only', () => {
  assert.equal(confidenceLabel({ confidence: 0.7602, source: 'Overture Places' }), 'Esistenza stimata da Overture: 76% (non indica se è aperto ora)');
  assert.equal(confidenceLabel({ confidence: 0.9, source: 'Photon / OpenStreetMap' }), null);
  assert.equal(confidenceLabel({ confidence: null, source: 'Overture Places' }), null);
});

test('a long place name can use the whole sheet and wrap away from the sticky controls', () => {
  for (const scale of [1.5, 2]) for (const back of [true, false]) {
    assert.equal(needsFullWidthName('Museo Nazionale del Cinema', 360, scale, back), true);
    assert.equal(needsFullWidthName('Museo nazionale del Risorgimento italiano', 360, scale, back), true);
    assert.equal(needsFullWidthName('Museo Nazionale della Montagna', 360, scale, back), true);
    assert.equal(needsFullWidthName('Eataly', 360, scale, back), false);
  }
  assert.equal(needsFullWidthName('Via Nizza 224', 360, 1, true), false);
  assert.equal(needsFullWidthName('Piola Da Cianci', 360, 1, true), false);
});
