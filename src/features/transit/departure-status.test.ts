import test from 'node:test';
import assert from 'node:assert/strict';
import board472 from '../../../tests/fixtures/mato/board-472.json';
import { parseStopBoard, type Departure } from '../../services/mato-transit';
import {
  boardStale, boardStatus, departedRow, departureDay, departureGroups, departureView, DUE_GRACE_MS, LABELS, STALE_AFTER_MS, visibleDepartures,
} from './departure-status';

const NOW = Date.parse('2026-12-15T09:00:00Z');
const base: Departure = {
  id: 'trip:1', tripId: 'gtt:1U', serviceDate: '20261215', line: '15', mode: 'tram', headsign: 'BRISSOGNE', pattern: 'gtt:15U:0:03',
  scheduledAt: NOW + 5 * 60_000, expectedAt: NOW + 5 * 60_000, state: 'scheduled', operator: 'GTT Servizio Urbano',
};
const predicted: Departure = { ...base, state: 'predicted', expectedAt: NOW + 8 * 60_000 };

test('a MATO prediction counts down without claiming confirmed live data; the timetable never counts down', () => {
  const view = departureView(predicted, NOW, false);
  assert.deepEqual([view.time, view.countdown, view.label, view.tone], ['8 min', 8, 'Previsione MATO', 'prediction']);
  assert.match(view.detail!, /^ritardo 3 min · programmato \d\d:\d\d$/);
  assert.equal(departureView({ ...predicted, expectedAt: predicted.scheduledAt + 20_000 }, NOW, false).detail, 'in orario');
  assert.match(departureView({ ...predicted, expectedAt: NOW + 2 * 60_000 }, NOW, false).detail!, /^anticipo 3 min/);
  const scheduled = departureView(base, NOW, false);
  assert.deepEqual([scheduled.countdown, scheduled.label, scheduled.tone], [undefined, 'Programmato', 'scheduled']);
  assert.match(scheduled.time, /^\d\d:\d\d$/);
  assert.match(departureView({ ...predicted, expectedAt: NOW + 90 * 60_000 }, NOW, false).time, /^\d\d:\d\d$/, 'beyond the hour a clock time');
});

test('a due vehicle stays 60 s as “Atteso ora”; a timetable time leaves as it passes', () => {
  const due = { ...predicted, expectedAt: NOW - 30_000 };
  assert.equal(departureView(due, NOW, false).time, 'Atteso ora');
  assert.equal(departedRow(due, NOW), false);
  assert.equal(departedRow(due, NOW - 30_000 + DUE_GRACE_MS + 1), true);
  assert.equal(departedRow({ ...base, scheduledAt: NOW - 1 }, NOW), true);
  assert.equal(departedRow({ ...base, state: 'cancelled', scheduledAt: NOW - 1 }, NOW), true);
});

test('a stale board stops counting down and marks old predictions approximate', () => {
  const board = { fetchedAt: NOW - STALE_AFTER_MS - 1 };
  assert.equal(boardStale(board, NOW), true);
  assert.equal(boardStale({ fetchedAt: NOW - STALE_AFTER_MS }, NOW), false);
  assert.equal(boardStale({ fetchedAt: NOW + 120_000 }, NOW), true, 'a clock moved backwards is not current data');
  const view = departureView(predicted, NOW, true);
  assert.deepEqual([view.countdown, view.label, view.tone], [undefined, LABELS.stalePrediction, 'stale']);
  assert.match(view.time, /^~\d\d:\d\d$/);
  assert.match(departureView({ ...predicted, expectedAt: NOW - 10_000 }, NOW, true).time, /^~/, 'never “Atteso ora” from old data');
});

test('a cancelled trip says so and keeps its timetable time', () => {
  const view = departureView({ ...base, state: 'cancelled' }, NOW, false);
  assert.deepEqual([view.time, view.label, view.tone], ['—', 'Corsa cancellata', 'cancelled']);
  assert.match(view.detail!, /^Programmato \d\d:\d\d$/);
});

test('board status states the fetch time, staleness, missing connection and timetable-only rows', () => {
  const fetchedAt = Date.parse('2026-12-15T08:59:00Z');
  assert.deepEqual(boardStatus({ fetchedAt }, [predicted], NOW), { text: 'Aggiornato alle 09:59', caution: false });
  assert.deepEqual(boardStatus({ fetchedAt }, [base], NOW), { text: 'Aggiornato alle 09:59 · solo orari programmati', caution: false });
  assert.deepEqual(boardStatus({ fetchedAt: NOW - 10 * 60_000 }, [predicted], NOW), { text: 'Aggiornato alle 09:50 · da aggiornare', caution: true });
  assert.equal(boardStatus({ fetchedAt }, [predicted], NOW, 'offline').text, 'Dati delle 09:59 · senza connessione');
  assert.equal(boardStatus({ fetchedAt }, [], NOW, 'failed').text, 'Dati delle 09:59 · aggiornamento non riuscito');
  assert.match(boardStatus({ fetchedAt: Date.parse('2026-12-14T22:30:00Z') }, [], Date.parse('2026-12-14T23:30:00Z'), 'offline').text,
    /^Dati del 14 dic 2026 alle 23:30/, 'Europe/Rome is already the next day');
});

test('adjacent timetable rows of one line and direction share a row; predictions and cancellations never do', () => {
  const at = (minutes: number, extra: Partial<Departure> = {}): Departure =>
    ({ ...base, id: String(minutes), scheduledAt: NOW + minutes * 60_000, expectedAt: NOW + minutes * 60_000, ...extra });
  const groups = departureGroups([at(1), at(5), at(9), at(12), at(13, { state: 'predicted' }), at(14), at(15, { headsign: 'ALTRO' })]);
  assert.deepEqual(groups.map(group => group.times?.length ?? 0), [3, 1, 0, 1, 1]);
  assert.deepEqual(departureGroups([at(1), at(1.5)]).map(group => group.times?.length), [1, 1], 'times less than a minute apart stay separate');
  const midnight = Date.parse('2026-12-15T22:59:00Z') - NOW;
  assert.equal(departureGroups([at(midnight / 60_000), at(midnight / 60_000 + 2)]).length, 2, 'never across midnight in Rome');
});

test('recorded rows stay visible until their time and respect the per-pattern completeness cutoff', () => {
  const board = parseStopBoard(board472.data as never, Date.parse('2026-12-15T00:23:44Z'));
  const early = Date.parse('2026-12-15T03:00:00Z');
  assert.equal(visibleDepartures(board, early).length, 15);
  assert.equal(visibleDepartures(board, Date.parse('2026-12-15T04:00:00Z')).length, 10, 'passed timetable rows are dropped between refreshes');
  assert.ok(visibleDepartures(board, early, '13').every(row => row.line === '13'));
});

test('a stop can show tomorrow’s first service with its day', () => {
  assert.equal(departureDay(NOW + 3600_000, NOW), undefined);
  assert.equal(departureDay(Date.parse('2026-12-15T23:30:00Z'), NOW), 'Domani');
  assert.equal(departureDay(Date.parse('2026-12-17T08:00:00Z'), NOW), '17/12');
});
