import assert from 'node:assert/strict';
import { test } from 'node:test';
import { watchData } from './surveillance';
import { parseZoneHours, zoneChange, zoneSchedule, zoneState, zoneStatusLine } from './traffic-zones';

const turin = { access: 'permit', conditional: ['yes', 'Mo-Fr 00:00-07:30,10:30-24:00; Sa-Su,PH 00:00-24:00'] as [string, string] };
const evening = { access: 'yes', conditional: ['permit', 'Mo-Sa 19:30-01:30; Su 10:00-01:30; PH 10:00-01:30'] as [string, string] };
/** Europe/Rome is UTC+1 in winter and UTC+2 in summer. */
const rome = (date: string, time: string, summer = false) => new Date(`${date}T${time}:00${summer ? '+02:00' : '+01:00'}`);

test('a zone that lists its free hours needs a permit in the gaps, in Turin time', () => {
  // 2026-12-14 is a Monday.
  assert.equal(zoneState(turin, rome('2026-12-14', '07:29')), 'open');
  assert.equal(zoneState(turin, rome('2026-12-14', '07:30')), 'restricted');
  assert.equal(zoneState(turin, rome('2026-12-14', '10:29')), 'restricted');
  assert.equal(zoneState(turin, rome('2026-12-14', '10:30')), 'open');
  assert.equal(zoneState(turin, rome('2026-12-19', '09:00')), 'open', 'Saturday');
  assert.equal(zoneState(turin, rome('2026-07-15', '09:00', true)), 'restricted', 'summer time');
  // The device zone never matters: 08:00 UTC is 09:00 in Turin.
  assert.equal(zoneState(turin, new Date('2026-12-14T08:00:00Z')), 'restricted');
  assert.deepEqual(zoneSchedule(turin), { kind: 'hours', lines: ['lun–ven · 07:30–10:30', 'Festivi: accesso libero'] });
});

test('a named holiday follows the holiday rule and an unnamed one is unknown', () => {
  // 2026-12-08 is a Tuesday and a national holiday.
  assert.equal(zoneState(turin, rome('2026-12-08', '09:00')), 'open');
  const weekdaysOnly = { access: 'yes', conditional: ['permit', 'Mo-Fr 07:30-10:30'] as [string, string] };
  assert.equal(zoneState(weekdaysOnly, rome('2026-12-08', '09:00')), 'unknown');
  assert.equal(zoneState(weekdaysOnly, rome('2026-12-09', '09:00')), 'restricted');
  assert.equal(zoneStatusLine(weekdaysOnly, rome('2026-12-08', '09:00')), 'Stato non determinabile · controlla i cartelli');
  assert.deepEqual(zoneSchedule(weekdaysOnly), { kind: 'hours', lines: ['lun–ven · 07:30–10:30', 'Festivi: regola non indicata'] });
});

test('a restriction that runs past midnight covers the early hours of the next day', () => {
  // 2026-12-15 is a Tuesday: Monday's 19:30-01:30 still applies at 00:45.
  assert.equal(zoneState(evening, rome('2026-12-15', '00:45')), 'restricted');
  assert.equal(zoneState(evening, rome('2026-12-15', '01:30')), 'open');
  assert.equal(zoneState(evening, rome('2026-12-15', '19:30')), 'restricted');
  // Sunday starts at 10:00; Saturday's rule ends at 01:30 on Sunday.
  assert.equal(zoneState(evening, rome('2026-12-20', '09:59')), 'open');
  assert.equal(zoneState(evening, rome('2026-12-20', '10:00')), 'restricted');
  assert.deepEqual(zoneSchedule(evening).lines, ['lun–sab · 19:30–01:30 (giorno dopo)', 'dom · 10:00–01:30 (giorno dopo)', 'festivi · 10:00–01:30 (giorno dopo)']);
  // A holiday the rule does not name leaves doubt only while its night span could still be running.
  const nights = { access: 'yes', conditional: ['permit', 'Mo-Su 22:00-02:00'] as [string, string] };
  // 2026-12-08 is a holiday; the 9th is an ordinary Wednesday.
  assert.equal(zoneState(nights, rome('2026-12-09', '01:00')), 'unknown');
  assert.equal(zoneState(nights, rome('2026-12-09', '12:00')), 'open');
  assert.equal(zoneState(nights, rome('2026-12-09', '23:00')), 'restricted');
});

test('Easter Sunday and, from 2026, 4 October are holidays, and partial holiday hours are stated', () => {
  // 2027-10-04 is a Monday: the holiday rule applies, not Monday's.
  assert.equal(zoneState(evening, rome('2027-10-04', '12:00', true)), 'restricted');
  assert.equal(zoneState(evening, rome('2025-10-06', '12:00', true)), 'open', 'an ordinary Monday');
  // 2026-04-05 is Easter Sunday: a Sunday rule alone does not settle it.
  assert.equal(zoneState({ access: 'yes', conditional: ['permit', 'Su 10:00-18:00'] }, rome('2026-04-05', '12:00', true)), 'unknown');
  assert.equal(zoneState({ access: 'yes', conditional: ['permit', 'Su 10:00-18:00'] }, rome('2026-04-12', '12:00', true)), 'restricted');
  assert.deepEqual(zoneSchedule({ access: 'permit', conditional: ['yes', 'Mo-Su 00:00-07:30; PH 00:00-10:00'] }).lines,
    ['lun–dom · 07:30–24:00', 'Festivi: accesso libero solo 00:00–10:00']);
});

test('the next change keeps its wall-clock time across a clock change', () => {
  // Clocks go forward on 2026-03-29 at 02:00 and back on 2026-10-25 at 03:00, both Sundays.
  assert.equal(zoneStatusLine(evening, rome('2026-03-28', '23:00')), 'Permesso richiesto ora · fino alle 01:30');
  assert.equal(zoneStatusLine(evening, rome('2026-03-29', '01:45')), 'Accesso libero ora · permesso dalle 10:00');
  assert.equal(zoneStatusLine(evening, rome('2026-10-25', '01:45', true)), 'Accesso libero ora · permesso dalle 10:00');
});

test('the status line names the next change only when the rule yields one', () => {
  assert.equal(zoneStatusLine(turin, rome('2026-12-14', '08:00')), 'Permesso richiesto ora · fino alle 10:30');
  assert.equal(zoneStatusLine(turin, rome('2026-12-14', '12:00')), 'Accesso libero ora · permesso dalle 07:30');
  assert.equal(zoneChange(turin, rome('2026-12-18', '12:00')), null, 'from Friday noon the next change is Monday');
  assert.equal(zoneStatusLine(turin, rome('2026-12-19', '04:11')), 'Accesso libero ora', 'Saturday: Monday 07:30 is not “dalle 07:30”');
  assert.equal(zoneStatusLine(turin, rome('2026-12-20', '20:00')), 'Accesso libero ora · permesso dalle 07:30', 'Sunday evening: tomorrow morning');
  assert.equal(zoneStatusLine({ access: 'permit', conditional: null }), 'Permesso richiesto ora');
  assert.equal(zoneStatusLine({ access: 'yes', conditional: null }), 'Accesso libero ora');
});

test('rules the app cannot read in full give no state', () => {
  for (const hours of ['Mo-Fr 07:30-10:30; Dec 25 off', 'sunrise-sunset', 'Mo-Fr 07:30-10:30 "solo residenti"', 'Mo-Fr', '']) {
    assert.equal(parseZoneHours(hours), null, hours);
    assert.equal(zoneState({ access: 'yes', conditional: ['permit', hours] }), 'unknown', hours);
  }
  assert.equal(zoneState({ access: null, conditional: null }), 'unknown');
  assert.equal(zoneState({ access: 'customers', conditional: null }), 'unknown');
  assert.equal(zoneState({ access: 'permit', conditional: ['permit', 'Mo-Fr 07:30-10:30'] }, rome('2026-12-14', '08:00')), 'restricted');
  assert.equal(zoneSchedule({ access: 'permit', conditional: ['permit', 'Mo-Fr 07:30-10:30'] }).kind, 'unreadable');
  assert.equal(zoneSchedule({ access: 'permit', conditional: null }).kind, 'always');
  assert.equal(zoneSchedule({ access: 'yes', conditional: null }).kind, 'none');
});

test('every bundled zone has a closed outline and a rule the app reads or declares unreadable', () => {
  const { zones } = watchData();
  assert.ok(zones.length >= 4);
  const centrale = zones.find(zone => zone.name === 'ZTL Centrale' && zone.city === 'Torino');
  assert.ok(centrale);
  assert.deepEqual(zoneSchedule(centrale).lines, ['lun–ven · 07:30–10:30', 'Festivi: accesso libero']);
  for (const zone of zones) {
    assert.ok(zone.outer.length > 0, zone.id);
    for (const ring of [...zone.outer, ...zone.inner]) assert.deepEqual(ring[0], ring.at(-1), zone.id);
    assert.ok(['hours', 'always', 'none', 'unreadable'].includes(zoneSchedule(zone).kind));
  }
});
