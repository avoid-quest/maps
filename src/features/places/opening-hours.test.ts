import test from 'node:test';
import assert from 'node:assert/strict';
import { openingHours, openStatus } from './opening-hours';

test('absent hours convey no schedule or current status', () => {
  for (const value of [undefined, null, '', ' \t ']) assert.equal(openingHours(value), null);
});

test('weekly hours preserve every day, split shift and stated closing day', () => {
  assert.deepEqual(openingHours('Mo, We-Fr 9:00-13:00, 14:30-18:00; Tu off; Sa 09:00-12:30; Su closed'), {
    lines: ['Lun, mer–ven · 09:00–13:00, 14:30–18:00', 'Martedì · chiuso', 'Sabato · 09:00–12:30', 'Domenica · chiuso'],
    raw: false,
  });
  assert.deepEqual(openingHours('We-Mo 10:00-18:00; Tu off'), {
    lines: ['Mer–lun · 10:00–18:00', 'Martedì · chiuso'], raw: false,
  });
  assert.deepEqual(openingHours('Mo-Fr 08:30-16:55'), { lines: ['Lun–ven · 08:30–16:55'], raw: false });
});

test('daily and overnight schedules distinguish midnight from the following morning', () => {
  assert.deepEqual(openingHours('24/7'), { lines: ['Tutti i giorni · 24 ore su 24'], raw: false });
  assert.deepEqual(openingHours('06:00-24:00'), { lines: ['Tutti i giorni · 06:00–24:00'], raw: false });
  assert.deepEqual(openingHours('Mo-Su 12:00-01:00'), { lines: ['Tutti i giorni · 12:00–01:00 (giorno dopo)'], raw: false });
  assert.deepEqual(openingHours('Fr,Sa 12:00-15:00,19:30-2:00'), {
    lines: ['Ven, sab · 12:00–15:00, 19:30–02:00 (giorno dopo)'], raw: false,
  });
  assert.deepEqual(openingHours('Su 17:30-00:00'), { lines: ['Domenica · 17:30–24:00'], raw: false });
});

test('exceptions, rule overrides and unsupported syntax keep the complete upstream schedule', () => {
  for (const text of [
    'Tu-Su 09:00-18:30; Dec 25 off; Mo 09:00-14:00', 'Mo-Sa 10:00-17:30; PH off', 'Mo,PH 08:00-18:00',
    'Mo-Fr 12:00-14:00, 19:00-22:00; Sa-Su "su prenotazione"', 'Su[1] 09:00-19:00', '  Fr 20:00+  ',
    '24/7 closed', '24/7; PH off', '24/7 || "su richiesta"', 'sunrise-sunset', 'Sep-Jun: Mo-Sa 09:30-14:00',
    'Mo-Su 08:00-20:00; Tu off', 'Mo-Th 12:00-18:00; Th-Fr 10:00-13:00', 'Fr 18:00-02:00; Sa off',
    'Mo-Sa 15:30-19:30, Tu-Sa 09:30-12:30', 'Tu 10:00-14:00; 18:00-22:00',
  ]) assert.deepEqual(openingHours(text), { lines: [text], raw: true }, text);
});

test('malformed clocks, selectors and overlapping intervals are never silently repaired', () => {
  for (const text of [
    'Mo 09:00-12:00;', 'Mo, 09:00-19:00', 'Mo,-Sa 13:15-20:30', 'Tu-Tu 09:00-19:00', 'Th,Th 09:00-19:00',
    'Mo 24:00-07:00', 'Mo 02:20-24:01', '00:00-00:00', 'Sa 12:60-17:00', 'Fr 20:00-20:00', 'constructor off',
    'Mo-Sa 08:00-15:00,14:30-17:00', 'Mo 21:00-02:00,01:30-04:00', 'Mo-Fr 10:00-13:00,',
  ]) assert.deepEqual(openingHours(text), { lines: [text], raw: true }, text);
});

test('the current status comes only from a simple schedule, in Turin time, never on a holiday', () => {
  // Tuesday 15 December 2026, 10:30 and 13:30 in Rome (UTC+1).
  const morning = new Date('2026-12-15T09:30:00Z'), lunch = new Date('2026-12-15T12:30:00Z');
  const shop = 'Mo-Fr 09:00-12:30,15:30-19:30; Sa 09:00-12:30';
  assert.equal(openStatus(shop, morning), 'Aperto · chiude alle 12:30');
  assert.equal(openStatus(shop, lunch), 'Chiuso · apre alle 15:30');
  assert.equal(openStatus('Tu off; We-Mo 10:00-18:00', morning), 'Chiuso oggi');
  assert.equal(openStatus('Mo-Su 07:00-09:00', morning), 'Chiuso ora');
  assert.equal(openStatus('Mo-Su 18:00-02:00', new Date('2026-12-16T00:30:00Z')), 'Aperto · chiude alle 02:00', 'after midnight');
  assert.equal(openStatus('24/7', morning), 'Aperto 24 ore su 24');
  for (const value of [undefined, '', 'Mo-Fr 09:00-18:00; PH off', 'Mo-Fr 09:00-18:00 "su appuntamento"']) {
    assert.equal(openStatus(value, morning), null, String(value));
  }
  // Christmas, Easter Monday 2027 (29 March) and San Giovanni in Turin.
  for (const day of ['2026-12-25T10:00:00Z', '2027-03-29T10:00:00Z', '2027-06-24T10:00:00Z']) {
    assert.equal(openStatus('Mo-Su 08:00-20:00', new Date(day)), null, day);
  }
  assert.equal(openStatus('Mo-Su 08:00-20:00', new Date('2027-03-30T10:00:00Z')), 'Aperto · chiude alle 20:00');
});
