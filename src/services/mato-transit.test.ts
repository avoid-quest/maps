import test from 'node:test';
import assert from 'node:assert/strict';
import areaCastello from '../../tests/fixtures/mato/area-castello.json';
import areaPortaNuova from '../../tests/fixtures/mato/area-porta-nuova.json';
import board472 from '../../tests/fixtures/mato/board-472.json';
import board8225 from '../../tests/fixtures/mato/board-8225.json';
import route4 from '../../tests/fixtures/mato/route-4U.json';
import routes4 from '../../tests/fixtures/mato/routes-4.json';
import nameError from '../../tests/fixtures/mato/stops-by-name-error.json';
import {
  areaKey, boardDepartures, fetchAreaStops, fetchStopBoard, parseAreaStops, parseLineMatches, parseLineStops,
  parseStopBoard, roundedArea, serviceDate,
} from './mato-transit';
import { matoGraphqlUrl } from './endpoints';
import { ServiceError } from './network';

const FETCHED = 1_797_294_224_000;
const clone = <T>(value: T): T => structuredClone(value);
const at = (hour: number, minute: number) => Date.parse(`2026-12-15T${String(hour - 1).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
type Stoptime = (typeof board472.data.stop.stoptimesForPatterns)[number]['stoptimes'][number];
/** Recorded at night: realtime cases are derived from copies of recorded rows. */
function boardWith(change: (rows: Stoptime[]) => void) {
  const data = clone(board472);
  change(data.data.stop.stoptimesForPatterns.find(item => item.pattern.code === 'gtt:13U:0:01')!.stoptimes);
  return parseStopBoard(data.data as never, FETCHED);
}

test('nearby stops are MATO stops nearest by walk, with public codes, sorted lines and the leading mode', () => {
  const stops = parseAreaStops(areaCastello.data as never);
  assert.equal(stops.length, 24);
  assert.deepEqual(stops.slice(0, 3).map(stop => [stop.id, stop.code, stop.name, stop.distanceMeters]),
    [['gtt:471', '471', 'CASTELLO', 193], ['gtt:472', '472', 'CASTELLO', 217], ['gtt:409', '409', 'CASTELLO CAP', 252]]);
  const castello = stops[1]!;
  assert.deepEqual(castello.lines.slice(0, 7), ['13', '13+', '15', '55', '56', '3990', 'N04']);
  assert.equal(castello.mode, 'tram', 'trams outrank buses at a shared stop');
  assert.equal(stops.find(stop => stop.id === '4:45138')?.code, '45138', 'other operators in MATO are listed too');
});

test('a stop listed twice keeps its shorter walk; rail and code-less stops stay with Transitous', () => {
  const stops = parseAreaStops(areaPortaNuova.data as never);
  assert.deepEqual(stops.filter(stop => stop.id === 'gtt:39').map(stop => stop.distanceMeters), [70]);
  assert.ok(!stops.some(stop => stop.id.startsWith('2:')));
  assert.ok(stops.some(stop => stop.id === '3:000253'));
  assert.equal(stops.find(stop => stop.id === 'gtt:3492')?.mode, 'tram');
  assert.throws(() => parseAreaStops({ stopsByRadius: { edges: 'x' } }), ServiceError);
});

test('a recorded board has timetable rows in Europe/Rome service days, operators and route colours', () => {
  const board = parseStopBoard(board472.data as never, FETCHED);
  assert.deepEqual([board.stop.id, board.stop.code, board.stop.name], ['gtt:472', '472', 'CASTELLO']);
  assert.equal(board.departures.length, 27);
  assert.ok(board.departures.every(row => row.state === 'scheduled' && row.expectedAt === row.scheduledAt && row.serviceDate === '20261215'));
  const first = board.departures[0]!;
  assert.deepEqual([first.line, first.headsign, first.scheduledAt, first.tripId, first.mode, first.operator, first.color],
    ['13', 'PARELLA, PIAZZA CAMPANELLA', at(4, 33), 'gtt:28557387U', 'tram', 'GTT Servizio Urbano', 'CC9900']);
  assert.equal(new Set(board.departures.map(row => row.id)).size, 27);
  assert.equal(serviceDate(1_797_289_200), '20261215');
  assert.deepEqual(board.alerts, []);
});

test('rows past the earliest last departure of a complete pattern are withheld, per view', () => {
  const board = parseStopBoard(board472.data as never, FETCHED);
  const all = boardDepartures(board);
  assert.equal(all.at(-1)!.scheduledAt, at(6, 23), 'line 15 to Borgata Lesna returned its full 5 by 06:23');
  assert.equal(all.length, 15);
  assert.ok(!all.some(row => row.line === '56' || row.line === 'VEX'), 'later lines are not shown after a gap');
  assert.deepEqual(boardDepartures(board, '56').map(row => row.scheduledAt), [at(20, 49), at(21, 23)], 'an incomplete pattern has no cutoff');
  assert.equal(boardDepartures(board, 'VEX').length, 5);
  const fifteen = boardDepartures(board, '15');
  assert.equal(fifteen.length, 8);
  assert.ok(fifteen.every(row => row.line === '15' && row.scheduledAt <= at(6, 23)));
});

test('only an explicit prediction becomes one; cancellations keep their timetable time; malformed rows are dropped', () => {
  const board = boardWith(rows => {
    Object.assign(rows[0]!, { realtime: true, realtimeState: 'UPDATED', realtimeDeparture: rows[0]!.scheduledDeparture + 180 });
    Object.assign(rows[1]!, { realtime: true, realtimeState: 'SCHEDULED', realtimeDeparture: rows[1]!.scheduledDeparture + 600 });
    Object.assign(rows[2]!, { realtime: true, realtimeState: 'CANCELED' });
    Object.assign(rows[3]!, { realtime: false, realtimeState: 'UPDATED', realtimeDeparture: rows[3]!.scheduledDeparture + 600 });
    Object.assign(rows[4]!, { serviceDay: '1797289200' });
  });
  const thirteen = board.departures.filter(row => row.line === '13');
  assert.equal(thirteen.length, 4);
  assert.deepEqual(thirteen.map(row => row.state), ['predicted', 'scheduled', 'cancelled', 'scheduled']);
  assert.equal(thirteen[0]!.expectedAt - thirteen[0]!.scheduledAt, 180_000);
  assert.ok(thirteen.slice(1).every(row => row.expectedAt === row.scheduledAt), 'a contradictory flag shows the timetable time');
});

test('an unreadable line never hides the other lines, and the board says its data are incomplete', () => {
  const board = boardWith(rows => { for (const row of rows) Object.assign(row, { trip: { gtfsId: 'not a trip id' } }); });
  assert.equal(board.departures.some(row => row.line === '13'), false);
  assert.equal(board.incomplete, true);
  const shown = boardDepartures(board);
  assert.ok(shown.length >= 10, 'the other lines keep their window');
  assert.ok(shown.some(row => row.line === '15') && shown.some(row => row.line === '55'));
  assert.equal(parseStopBoard(board472.data as never, FETCHED).incomplete, false);
  const partly = boardWith(rows => { Object.assign(rows[2]!, { serviceDay: null }); });
  assert.equal(partly.incomplete, true, 'one dropped row is reported too');
  assert.equal(partly.departures.filter(row => row.line === '13').length, 4);
});

test('a trip that visits the stop twice keeps both visits', () => {
  const data = clone(board472);
  const rows = data.data.stop.stoptimesForPatterns.find(item => item.pattern.code === 'gtt:13U:0:01')!.stoptimes;
  Object.assign(rows[1]!, { trip: { gtfsId: rows[0]!.trip.gtfsId } });
  Object.assign(rows[0]!, { stopSequence: 4 }); Object.assign(rows[1]!, { stopSequence: 31 });
  const board = parseStopBoard(data.data as never, FETCHED);
  const visits = board.departures.filter(row => row.tripId === rows[0]!.trip.gtfsId);
  assert.equal(visits.length, 2);
  assert.notEqual(visits[0]!.id, visits[1]!.id);
});

test('stop and route alerts are merged once, with expired notices dropped', () => {
  const data = clone(board472);
  const alert = (id: string, extra = {}) => ({ id, alertHeaderText: `Avviso ${id}`, alertDescriptionText: 'Deviazione', alertUrl: 'www.gtt.to.it/avvisi', effectiveStartDate: null, effectiveEndDate: null, ...extra });
  Object.assign(data.data.stop, { alerts: [alert('shared')] });
  data.data.stop.routes.find(route => route.shortName === '13')!.alerts = [alert('shared'), alert('line'), alert('old', { effectiveEndDate: 1_700_000_000 })] as never;
  const { alerts } = parseStopBoard(data.data as never, FETCHED);
  assert.deepEqual(alerts.map(item => [item.id, item.target?.scope, item.target?.lines]), [['shared', 'stop', ['13']], ['line', 'route', ['13']]]);
  assert.equal(alerts[0]!.url, 'www.gtt.to.it/avvisi');
  assert.equal(alerts[0]!.source, 'MATO / 5T');
});

test('a metro station without a public code keeps the GTT number from its ID', () => {
  const board = parseStopBoard(board8225.data as never, FETCHED);
  assert.deepEqual([board.stop.code, board.stop.mode, board.stop.lines], ['8225', 'metro', ['M1']]);
  assert.deepEqual([...new Set(board.departures.map(row => row.headsign))].sort(), ['METRO BENGASI', 'METRO FERMI']);
  assert.throws(() => parseStopBoard({ stop: null }, FETCHED), (error: unknown) => error instanceof ServiceError && error.message === 'Fermata non trovata su MATO.');
});

test('a line is chosen by its exact public name, with each stop’s published directions', () => {
  assert.deepEqual(parseLineMatches(routes4.data as never, '4'), [{ id: 'gtt:4U', name: '4', mode: 'tram' }]);
  assert.deepEqual(parseLineMatches(routes4.data as never, '45/').map(item => item.id), ['gtt:45BU']);
  const line = parseLineStops(route4.data as never);
  assert.deepEqual([line.id, line.name, line.mode], ['gtt:4U', '4', 'tram']);
  assert.equal(new Set(line.stops.map(item => item.stop.id)).size, line.stops.length);
  const lepanto = line.stops.find(item => item.directions.some(direction => direction.headsign === 'LEPANTO'))!;
  assert.deepEqual(lepanto.stop.lines, ['4']);
  assert.ok(line.stops.some(item => item.directions.length === 2), 'shared stops serve both directions');
});

test('a rounded centre is about 100 m, the only position MATO receives', () => {
  assert.deepEqual(roundedArea({ latitude: 45.070349, longitude: 7.685612 }), { latitude: 45.07, longitude: 7.686 });
  assert.equal(areaKey({ latitude: 45.0704, longitude: 7.6851 }), '45.070,7.685');
});

function mockFetch(answer: (body: { query: string; variables: Record<string, unknown> }) => unknown) {
  const calls: { url: string; body: { query: string; variables: Record<string, unknown> }; signal: AbortSignal }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push({ url, body, signal: init.signal! });
    await new Promise(resolve => setTimeout(resolve, 5));
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return new Response(JSON.stringify(answer(body)), { status: 200 });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('requests carry only a rounded centre or a stop ID, share one flight per key and honour each caller’s cancel', async () => {
  const mock = mockFetch(body => body.query.includes('stopsByRadius') ? areaCastello : board472);
  try {
    const before = Math.floor(Date.now() / 1000);
    const [first, second] = await Promise.all([fetchStopBoard('gtt:472'), fetchStopBoard('gtt:472')]);
    assert.equal(mock.calls.length, 1, 'one request for both callers');
    assert.equal(first, second);
    assert.equal(mock.calls[0]!.url, matoGraphqlUrl());
    assert.equal(mock.calls[0]!.url, 'https://mapi.5t.torino.it/routing/v1/routers/mat/index/graphql');
    assert.deepEqual(Object.keys(mock.calls[0]!.body.variables).sort(), ['id', 'start']);
    assert.equal(mock.calls[0]!.body.variables.id, 'gtt:472');
    assert.ok(Math.abs(Number(mock.calls[0]!.body.variables.start) - (before - 120)) <= 2, 'a just-departed vehicle is still requested');
    await fetchAreaStops({ latitude: 45.0709873, longitude: 7.6858421 });
    assert.deepEqual(mock.calls[1]!.body.variables, { lat: 45.071, lon: 7.686 });
    const leaving = new AbortController();
    const staying = fetchStopBoard('gtt:471');
    const cancelled = fetchStopBoard('gtt:471', leaving.signal);
    leaving.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    assert.equal((await staying).stop.id, 'gtt:472', 'the other caller still receives the answer');
    assert.equal(mock.calls.at(-1)!.signal.aborted, false);
    const sent = mock.calls.length;
    const alone = new AbortController();
    const pending = fetchStopBoard('gtt:470', alone.signal);
    await new Promise(resolve => setTimeout(resolve, 50));
    alone.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await new Promise(resolve => setTimeout(resolve, 500));
    assert.equal(mock.calls.length, sent, 'the last caller leaving withdraws the queued request');
    await assert.rejects(fetchStopBoard('gtt:472&x'), { kind: 'invalid' });
  } finally { mock.restore(); }
});

test('GraphQL errors are a provider failure, never an empty answer', async () => {
  const mock = mockFetch(() => nameError);
  try {
    await assert.rejects(fetchAreaStops({ latitude: 45.1, longitude: 7.7 }), (error: unknown) => error instanceof ServiceError && error.kind === 'unavailable');
  } finally { mock.restore(); }
});
