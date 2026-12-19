import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { startMockServer, type MockServer } from './mock';
import { romeEpoch, romeParts, serviceDayLength, serviceDayStart } from './time';

/**
 * The mock itself: control endpoint, transport modes and the MATO stop/departure query shapes the
 * on-demand transit client will send (no app client uses them yet, so these pin the fixtures).
 */
let mock: MockServer;
before(async () => { mock = await startMockServer({ slowMs: 150, hangMs: 100 }); });
after(async () => { await mock.close(); });

const post = (path: string, body: unknown) => fetch(mock.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function mato(query: string, variables?: Record<string, unknown>) {
  const response = await post('/mato/routing/v1/routers/mat/index/graphql', { query, variables });
  const body = response.headers.get('content-type')?.startsWith('application/json') ? await response.json() : { text: await response.text() };
  return { status: response.status, body: body as { data?: Record<string, any> | null; errors?: { message: string }[] } };
}
const BOARD = `query Board($id: String!) { stop(id: $id) { gtfsId code name lat lon vehicleMode routes { shortName }
  stoptimesWithoutPatterns(numberOfDepartures: 12, omitNonPickups: true) {
    scheduledDeparture realtimeDeparture departureDelay realtime realtimeState serviceDay headsign trip { gtfsId route { shortName mode } } }
  alerts { alertHeaderText alertDescriptionText effectiveStartDate effectiveEndDate } } }`;
type Stoptime = { scheduledDeparture: number; realtimeDeparture: number; departureDelay: number; realtime: boolean; realtimeState: string; serviceDay: number; trip: { gtfsId: string; route: { shortName: string; mode: string } } };

test('the control endpoint selects scenarios, rejects unknown ones and logs requests', async () => {
  const catalogue = await (await fetch(`${mock.url}/__scenarios`)).json() as { presets: Record<string, unknown>; providers: Record<string, string[]> };
  for (const name of ['normal', 'photon-slow', 'osrm-no-route', 'plan-missed-connection', 'stops-cancelled', 'alerts-active', 'transitous-error', 'transit-disrupted']) assert.ok(name in catalogue.presets, name);
  assert.equal((await post('/__scenario', { name: 'nope' })).status, 400);
  assert.equal((await post('/__scenario', { name: 'normal', modes: { photon: 'sideways' } })).status, 400);
  const state = await (await post('/__scenario', { name: 'stops-delayed', modes: { alerts: 'active' } })).json() as { scenario: string; modes: Record<string, string> };
  assert.deepEqual([state.scenario, state.modes.stops, state.modes.alerts, state.modes.plan], ['stops-delayed', 'delayed', 'active', 'normal']);

  await post('/__reset', {});
  const slowStart = Date.now();
  await post('/__scenario', { name: 'photon-slow' });
  const photon = await fetch(`${mock.url}/photon/api/?q=museo+egizio&limit=5`);
  assert.ok(Date.now() - slowStart >= 150, 'slow answers wait slowMs');
  assert.equal(((await photon.json()) as { features: unknown[] }).features.length, 1);
  await post('/__scenario', { name: 'photon-hang' });
  await assert.rejects(fetch(`${mock.url}/photon/api/?q=x`), 'a hung request is dropped without an answer');
  const log = (await (await fetch(`${mock.url}/__state`)).json() as { requests: { provider: string; path: string; mode: string; status: number }[] }).requests;
  // A client may retry a dropped connection once; every attempt is logged.
  assert.deepEqual(log.slice(0, 2).map(entry => [entry.provider, entry.path, entry.mode, entry.status]), [
    ['photon', '/api/', 'slow', 200], ['photon', '/api/', 'hang', 0],
  ]);
  assert.ok(log.slice(2).every(entry => entry.mode === 'hang'));
});

test('MATO stop boards: departures relative to now, with SCHEDULED, UPDATED and CANCELED states', async () => {
  mock.setScenario({ name: 'normal' });
  const now = Date.now() / 1000;
  const { body } = await mato(BOARD, { id: 'gtt:472' });
  const stop = body.data!.stop;
  assert.deepEqual([stop.gtfsId, stop.code, stop.name, stop.vehicleMode], ['gtt:472', '472', 'CASTELLO', 'TRAM']);
  assert.deepEqual(stop.routes.map((route: { shortName: string }) => route.shortName), ['13', '15', '55', '56', 'STAR 2']);
  const times: Stoptime[] = stop.stoptimesWithoutPatterns;
  assert.equal(times.length, 12);
  assert.ok(times.every(time => time.serviceDay + time.realtimeDeparture >= now - 1 && time.realtimeDeparture - time.scheduledDeparture === time.departureDelay));
  assert.ok(times.every((time, index) => !index || time.serviceDay + time.realtimeDeparture >= times[index - 1]!.serviceDay + times[index - 1]!.realtimeDeparture));
  assert.ok(times.some(time => time.realtimeState === 'UPDATED' && time.realtime));
  // A few seconds of slack: the mock reads its clock after the test does.
  assert.ok(times.every(time => time.realtimeState !== 'UPDATED' || time.serviceDay + time.scheduledDeparture - now <= 30 * 60 + 5));
  assert.deepEqual(stop.alerts, []);

  mock.setScenario({ name: 'stops-delayed' });
  const delayed: Stoptime[] = (await mato(BOARD, { id: 'gtt:472' })).body.data!.stop.stoptimesWithoutPatterns;
  assert.ok(delayed.filter(time => time.realtime).every(time => time.departureDelay === 180) && delayed.some(time => time.realtime));
  mock.setScenario({ name: 'stops-early' });
  assert.ok(((await mato(BOARD, { id: 'gtt:472' })).body.data!.stop.stoptimesWithoutPatterns as Stoptime[]).filter(time => time.realtime).every(time => time.departureDelay === -60));

  // OTP's schema omits cancelled trips unless the client passes omitCanceled: false.
  mock.setScenario({ name: 'stops-cancelled' });
  const hidden: Stoptime[] = (await mato(BOARD, { id: 'gtt:472' })).body.data!.stop.stoptimesWithoutPatterns;
  assert.ok(hidden.every(time => time.realtimeState !== 'CANCELED'));
  const shown: Stoptime[] = (await mato(BOARD.replace('omitNonPickups: true', 'omitNonPickups: true, omitCanceled: false'), { id: 'gtt:472' })).body.data!.stop.stoptimesWithoutPatterns;
  const cancelled = shown.filter(time => time.realtimeState === 'CANCELED');
  assert.ok(cancelled.length >= 1 && cancelled.every(time => time.realtime && time.departureDelay === 0));

  mock.setScenario({ name: 'stops-no-realtime' });
  assert.ok(((await mato(BOARD, { id: 'gtt:472' })).body.data!.stop.stoptimesWithoutPatterns as Stoptime[]).every(time => time.realtimeState === 'SCHEDULED' && !time.realtime));
  mock.setScenario({ name: 'stops-empty' });
  assert.deepEqual((await mato(BOARD, { id: 'gtt:472' })).body.data!.stop.stoptimesWithoutPatterns, []);
  mock.setScenario({ name: 'stops-graphql-error' });
  const failed = await mato(BOARD, { id: 'gtt:472' });
  assert.deepEqual([failed.status, failed.body.data, failed.body.errors?.length], [200, null, 1]);
  mock.setScenario({ name: 'stops-error' });
  assert.equal((await mato(BOARD, { id: 'gtt:472' })).status, 500);

  // The metro has no GTT predictions; the journey planner's trips are the ones on the boards.
  mock.setScenario({ name: 'normal' });
  const metro: Stoptime[] = (await mato(BOARD, { id: 'gtt:8224' })).body.data!.stop.stoptimesWithoutPatterns;
  assert.ok(metro.length && metro.every(time => time.realtimeState === 'SCHEDULED' && time.trip.route.mode === 'SUBWAY'));
  const plan = await mato('{ plan(from: {lat: 45.0621, lon: 7.6782}, to: {lat: 45.0712, lon: 7.6857}, numItineraries: 1) { itineraries { legs { mode trip { gtfsId } } } } }');
  const tram = plan.body.data!.plan.itineraries[0].legs.find((leg: { mode: string }) => leg.mode === 'TRAM').trip.gtfsId;
  assert.ok(((await mato(BOARD, { id: 'gtt:253' })).body.data!.stop.stoptimesWithoutPatterns as Stoptime[]).some(time => time.trip.gtfsId === tram));
});

test('MATO stop search, the whole stop list, lines and alerts follow the requested selection', async () => {
  mock.setScenario({ name: 'alerts-active' });
  const listed = (await mato('{ stops { gtfsId code name lat lon vehicleMode routes { shortName mode } } }')).body.data!.stops as { gtfsId: string; routes: { shortName: string }[] }[];
  assert.ok(listed.length > 6000 && new Set(listed.map(stop => stop.gtfsId)).size === listed.length, 'every bundled stop once');
  assert.ok(listed.find(stop => stop.gtfsId === 'gtt:253')!.routes.some(route => route.shortName === '4'));
  assert.ok(listed.some(stop => stop.gtfsId === '4:999001'));
  assert.equal(mock.requests('mato').at(-1)?.mode, 'normal', 'the whole list follows the datasets mode');

  const search = await mato('{ byName: stops(name: "castello") { gtfsId code } byCode: stops(name: "472") { gtfsId } lines: routes(name: "13") { gtfsId shortName mode longName } }');
  assert.deepEqual(search.body.data, {
    byName: [], byCode: [{ gtfsId: 'gtt:472' }],
    lines: [{ gtfsId: 'gtt:13U', shortName: '13', mode: 'TRAM', longName: 'piazza Campanella - piazza Gran Madre' }],
  });

  const alerts = await mato(`{ own: stop(id: "gtt:472") { alerts { alertHeaderText effectiveStartDate effectiveEndDate } }
    all: stop(id: "gtt:472") { alerts(types: [STOP, ROUTES]) { alertHeaderText alertEffect route { shortName } } } }`);
  const own = alerts.body.data!.own.alerts as { alertHeaderText: string; effectiveStartDate: number; effectiveEndDate: number }[];
  assert.deepEqual(own.map(alert => alert.alertHeaderText), ['Avviso di prova: fermata 472 Castello spostata']);
  assert.ok(own[0]!.effectiveStartDate * 1000 <= Date.now() && own[0]!.effectiveEndDate * 1000 > Date.now());
  assert.deepEqual((alerts.body.data!.all.alerts as { route: { shortName: string } | null }[]).map(alert => alert.route?.shortName ?? 'stop'), ['stop', '13', '15']);

  const unknown = await mato('{ stop(id: "gtt:472") { gtfsId notAField } }');
  assert.deepEqual(unknown.body.data, { stop: { gtfsId: 'gtt:472', notAField: null } });
  assert.ok(((await (await fetch(`${mock.url}/__state`)).json()) as { unknownFields: string[] }).unknownFields.includes('stop.notAField'));
  assert.match((await mato('{ trip(id: "gtt:1") { gtfsId } }')).body.errors![0]!.message, /not served by the mock/);
  assert.equal((await mato('query { stop(id: "gtt:472") { ...Named } } fragment Named on Stop { gtfsId }')).body.errors?.length, 1);
});

test('Rome time helpers follow daylight saving changes and OTP service days', async () => {
  assert.equal(romeEpoch('2027-03-28', 3 * 3600), Date.parse('2027-03-28T01:00:00Z'));
  assert.equal(romeEpoch('2026-12-15', 8 * 3600), Date.parse('2026-12-15T07:00:00Z'));
  assert.deepEqual(romeParts(Date.parse('2027-07-01T22:30:00Z')), { date: '2027-07-02', seconds: 30 * 60 });
  // Noon minus twelve hours: 23:00 CET the evening before on the spring-forward day, not midnight.
  assert.equal(serviceDayStart('2027-03-28'), Date.parse('2027-03-27T22:00:00Z') / 1000);
  assert.equal(serviceDayStart('2026-12-15'), Date.parse('2026-12-14T23:00:00Z') / 1000);
  assert.deepEqual(['2027-03-27', '2027-10-30', '2026-12-15'].map(serviceDayLength), [23 * 3600, 25 * 3600, 24 * 3600]);

  // Around midnight before each change, service continues into the next service day.
  for (const iso of ['2027-03-27T21:48:15Z', '2027-10-30T21:48:15Z', '2027-10-31T00:30:00Z']) {
    const at = Date.parse(iso);
    const fixed = await startMockServer({ now: () => at });
    try {
      const response = await fetch(`${fixed.url}/mato/routing/v1/routers/mat/index/graphql`, { method: 'POST', body: JSON.stringify({
        query: '{ plan(from: {lat: 45.0621, lon: 7.6782}, to: {lat: 45.0712, lon: 7.6857}) { itineraries { startTime } } stop(id: "gtt:472") { stoptimesWithoutPatterns(numberOfDepartures: 3) { serviceDay realtimeDeparture } } }' }) });
      const { data } = await response.json() as { data: { plan: { itineraries: { startTime: number }[] }; stop: { stoptimesWithoutPatterns: { serviceDay: number; realtimeDeparture: number }[] } } };
      assert.equal(data.plan.itineraries.length, 2, iso);
      assert.ok(data.plan.itineraries.every(itinerary => itinerary.startTime >= at && itinerary.startTime < at + 30 * 60_000), iso);
      assert.ok(data.stop.stoptimesWithoutPatterns.every(time => (time.serviceDay + time.realtimeDeparture) * 1000 - at < 15 * 60_000), iso);
    } finally { await fixed.close(); }
  }
});

test('connections close after each answer unless a scenario keeps them alive', async () => {
  const { request } = await import('node:http');
  const get = (agent: import('node:http').Agent) => new Promise<{ connection?: string; socket: unknown }>((resolve, reject) => {
    const call = request(`${mock.url}/photon/api/?q=museo`, { agent }, response => {
      response.resume(); response.on('end', () => resolve({ connection: response.headers.connection, socket: call.socket }));
    });
    call.on('error', reject); call.end();
  });
  await fetch(`${mock.url}/__reset`, { method: 'POST' });
  const { Agent } = await import('node:http');
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  assert.equal((await get(agent)).connection, 'close');
  const state = await (await post('/__scenario', { name: 'stale-keepalive', keepAliveMs: 200 })).json() as { keepAliveMs: number };
  assert.equal(state.keepAliveMs, 200);
  const first = await get(agent);
  assert.equal(first.connection, 'keep-alive');
  const closed = new Promise<void>(resolve => (first.socket as import('node:net').Socket).once('close', () => resolve()));
  await closed;
  agent.destroy();
  assert.equal(((await (await post('/__scenario', { name: 'normal' })).json()) as { keepAliveMs: number }).keepAliveMs, 0);
});
