import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';
import licenses from '../data/licenses.json';
import { gateData, gateFreshness, watchData, watchFeature, watchPlace, zoneGates } from './surveillance';
import { xmlAttributes } from './xml';
import { acceptableFeed, parseAccessControl, type ZtlFeedPackage } from './ztl-feed';

const bundled = JSON.parse(readFileSync(new URL('../data/ztl-gates.json', import.meta.url), 'utf8')) as ZtlFeedPackage;
const feed = (gates: string, attributes = 'generation_time="2024-04-01T10:00:01Z" start_time="2022-01-01T00:00:00Z" end_time="2024-12-31T00:00:00Z"') =>
  `<?xml version="1.0" encoding="UTF-8"?> <access_control_info xmlns="https://simone.5t.torino.it/ns/access_control.xsd" ${attributes} > <ztl id="1" name="ZTL Centrale"> <polyline> <point lat="45.06872" lng="7.66865"/> </polyline> <gates> ${gates} </gates> <access_policy> <time_policy> <day_of_week/> <weekday start_time="07:30:00" end_time="10:30:00"/> <day_before_holiday/> <holiday/> </time_policy> </access_policy> </ztl> </access_control_info>`;

test('the bundled gate file names its source, licence and the dates the source declares', () => {
  assert.deepEqual([bundled.schemaVersion, bundled.license, bundled.generatedAt, bundled.validUntil], [1, 'IODL-2.0', '2024-04-01', '2024-12-31']);
  assert.match(bundled.attribution, /Città di Torino \/ 5T/);
  assert.deepEqual(bundled.zones.map(zone => [zone.id, zone.name, zone.weekday, zone.gates.length]), [['1', 'ZTL Centrale', ['07:30', '10:30'], 30]]);
  const notice = licenses.find(item => item.id === 'Avoid Maps data changes')!.text;
  for (const value of ['ztl-gates.json', 'IODL 2.0', 'opendata.5t.torino.it']) assert.ok(notice.includes(value), value);
  assert.ok(licenses.some(item => item.id === 'IODL-2.0' && item.text.includes('Italian Open Data License')));
  // The mapped Turin zone and the municipality's feed describe the same zone.
  const zone = watchData().zones.find(item => item.name === 'ZTL Centrale' && item.city === 'Torino')!;
  assert.equal(zoneGates(zone).length, 30);
  assert.deepEqual(zoneGates({ name: 'ZTL Centrale', city: 'Moncalieri' }), [], 'a namesake in another town has no published gates');
  assert.equal(gateFreshness(), 'Fonte: Città di Torino / 5T, open data (IODL 2.0). File prodotto il 01/04/2024, con validità dichiarata fino al 31/12/2024: può non essere aggiornato. Valgono i cartelli.');
  const gate = gateData().gates.find(item => item.name === 'Carlo Alberto')!;
  const place = watchPlace({ kind: 'gate', gate });
  assert.deepEqual([place.id, place.name, place.category, place.source], ['watch:gate:1/37', 'Varco ZTL Centrale · Carlo Alberto', 'ztl_gate', 'Città di Torino / 5T']);
  assert.deepEqual(watchFeature(place.id), { kind: 'gate', gate });
});

test('the reader keeps gates inside the map area and the hours the source states', () => {
  const parsed = parseAccessControl(feed([
    '<gate id="37" name="Carlo Alberto" type="" lat="45.062024" lng="7.681702" heading="25"/>',
    '<gate id="38" name="S.Ottavio &amp; C." type="" lat="45.069068" lng="7.694834" heading=""/>',
    '<gate id="38" name="Doppione" type="" lat="45.069068" lng="7.694834" heading="10"/>',
    '<gate id="40" name="Altrove" type="" lat="41.9" lng="12.5" heading="10"/>',
    '<gate id="41" name="" type="" lat="45.07" lng="7.68" heading="10"/>',
    '<gate id="42" name="Senza posizione" type="" heading="10"/>',
  ].join(' ')), '2026-12-19');
  assert.deepEqual(parsed.zones, [{ id: '1', name: 'ZTL Centrale', weekday: ['07:30', '10:30'], gates: [
    ['37', 'Carlo Alberto', 7681702, 45062024, 25], ['38', 'S.Ottavio & C.', 7694834, 45069068, null],
  ] }]);
  assert.deepEqual([parsed.generatedAt, parsed.validUntil, parsed.retrievedAt], ['2024-04-01', '2024-12-31', '2026-12-19']);
  const undated = parseAccessControl(feed('<gate id="1" name="Uno" lat="45.07" lng="7.68" heading="400"/>', ''), '2026-12-19');
  assert.deepEqual([undated.generatedAt, undated.validUntil, undated.zones[0]!.gates[0]![4]], [null, null, null]);
});

test('anything that is not the feed is refused whole, and a thinner feed does not replace a fuller one', () => {
  for (const text of ['', '{"truncated": [', '<html><body>503</body></html>', feed(''), feed('<gate id="1" name="Uno" lat="x" lng="y"/>'), 'x'.repeat(300_000)]) {
    assert.throws(() => parseAccessControl(text, '2026-12-19'), /Unreadable/, text.slice(0, 30));
  }
  // Overlong tags are rejected/skipped quickly without handing them to the attribute reader.
  const started = performance.now();
  assert.throws(() => parseAccessControl(`<access_control_info ${'A'.repeat(200_000)}>`, '2026-12-19'), /Unreadable/);
  const withOverlongGate = parseAccessControl(feed([
    `<gate ${'A'.repeat(100_000)} id="37" name="Troppo lungo" lat="45.062024" lng="7.681702" heading="25"/>`,
    '<gate id="38" name="Valido" lat="45.069068" lng="7.694834" heading="10"/>',
  ].join(' ')), '2026-12-19');
  assert.deepEqual(withOverlongGate.zones[0]!.gates.map(gate => gate[1]), ['Valido']);
  assert.ok(performance.now() - started < 500, 'no slow scan of a garbled tag');
  assert.equal(Object.getPrototypeOf(xmlAttributes('id="1" __proto__="x"')), null);
  assert.deepEqual(Object.keys(xmlAttributes(`id="1" ${'a'.repeat(1001)}`)), []);
  const same = parseAccessControl(feed(bundled.zones[0]!.gates.map(([id, name, x, y, heading]) => `<gate id="${id}" name="${name}" lat="${y / 1e6}" lng="${x / 1e6}" heading="${heading}"/>`).join(' ')), '2026-12-20');
  assert.deepEqual(same.zones, bundled.zones, 'the committed copy is what the reader makes of the feed');
  assert.ok(acceptableFeed(same, bundled));
  assert.ok(!acceptableFeed({ ...same, zones: [{ ...same.zones[0]!, gates: same.zones[0]!.gates.slice(0, 5) }] }, bundled));
  assert.ok(!acceptableFeed({ ...same, zones: [] }, bundled));
  assert.ok(!acceptableFeed({ ...same, zones: [{ ...same.zones[0]!, id: '9', name: 'Altra zona' }] }, bundled), 'another zone is not the same file');
  assert.ok(!acceptableFeed({ ...same, generatedAt: '2023-01-01' }, bundled), 'an older file is a step back');
  assert.ok(!acceptableFeed({ ...same, generatedAt: null }, bundled));
  assert.ok(acceptableFeed({ ...same, generatedAt: '2027-01-01' }, bundled));
});
