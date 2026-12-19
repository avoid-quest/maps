import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { RoutePlan } from '../../../src/domain/types';
import { discardStoredPacks, readPack } from '../../../src/services/data-packs';
import { createDataUpdates, DATA_UPDATES_KEY } from '../../../src/services/data-updates';
import { overrideEndpoints, providerUrl } from '../../../src/services/endpoints';
import { fetchJSON, ServiceError } from '../../../src/services/network';
import { createParking } from '../../../src/services/parking';
import { parseRoadRoute, planRoutes } from '../../../src/services/routing';
import { gateData, watchData } from '../../../src/services/surveillance';
import type { SurveillancePackage } from '../../../src/services/surveillance-build';
import { searchPlaces } from '../../../src/services/search';
import { boardDepartures, fetchLineStops, fetchStopBoard, fetchStopList } from '../../../src/services/mato-transit';
import { stopByCode, stopsAround } from '../../../src/services/stop-list';
import type { StopListPackage } from '../../../src/services/stop-list-build';
import { createTransitousClient, transitousUserAgent } from '../../../src/services/transitous';
import { getRailPilotStation } from '../../../src/services/transitous-stations';
import { TEST_CAMERA, TEST_GATE, TEST_STOP } from './datasets';
import { startMockServer, type MockServer } from './mock';
import type { ScenarioRequest } from './scenarios';
import { advanceMonotonicClock } from './test-clock';
import { addDays, romeEpoch, romeParts } from './time';

/**
 * The app's real clients, pointed at the mock through the endpoint seam: proves the fixtures match
 * the parsers, and pins the user-visible outcome of each scenario.
 */
let mock: MockServer;
let restoreEndpoints: () => void;
before(async () => { mock = await startMockServer({ slowMs: 50, hangMs: 100 }); restoreEndpoints = overrideEndpoints(mock.url); });
after(async () => { restoreEndpoints(); await mock.close(); });

function scenario(request: ScenarioRequest) { mock.setScenario(request); advanceMonotonicClock(); }
const CASTELLO = { latitude: 45.0703, longitude: 7.6869 };
const FROM = { latitude: 45.0621, longitude: 7.6782 };
const TO = { latitude: 45.0712, longitude: 7.6857 };
const serviceError = (kind: ServiceError['kind'], message?: RegExp) => (error: unknown) =>
  error instanceof ServiceError && error.kind === kind && (!message || message.test(error.message));

test('Photon fixtures reach search results and merge with the same local OSM objects', async () => {
  scenario({ name: 'normal' });
  const address = await searchPlaces('Via Nizza 224', { center: CASTELLO });
  assert.equal(address.places[0]?.id, 'osm:N:4735799592');
  assert.equal(address.places[0]?.kind, 'address');
  assert.match(address.places[0]!.source, /OpenStreetMap locale \+ Photon \/ OpenStreetMap/);
  const [request] = mock.requests('photon');
  // Same path and query as production, under the provider prefix.
  assert.deepEqual([request?.path, request?.query], ['/api/', '?q=Via+Nizza+224&lat=45.07&lon=7.69&limit=12']);

  scenario({ name: 'normal' });
  const towns = await searchPlaces('San Mauro', { center: CASTELLO });
  const ids = towns.places.map(place => place.id);
  assert.ok(ids.indexOf('osm:N:63630397') >= 0 && ids.indexOf('osm:N:63630397') < ids.indexOf('osm:R:990000000006'), 'the nearby town ranks before its distant namesake');
  assert.equal(towns.places.find(place => place.id === 'osm:R:990000000006')?.address, '47030, Emilia-Romagna, Italia');

  scenario({ name: 'normal' });
  const street = await searchPlaces('Via Roma', { center: CASTELLO });
  assert.deepEqual([street.places[0]?.id, street.places[0]?.kind], ['osm:W:22907794', 'street']);
});

test('Photon failures keep local results and say that online search is unavailable', async () => {
  for (const mode of ['error', 'malformed', 'rate-limit'] as const) {
    scenario({ name: `photon-${mode}` });
    const result = await searchPlaces('Museo Egizio', { center: CASTELLO });
    assert.deepEqual(result.warnings, ['Ricerca online non disponibile. Solo risultati locali.'], mode);
    assert.equal(result.places[0]?.name, 'Museo Egizio');
    assert.doesNotMatch(result.source, /Photon/);
  }
  scenario({ name: 'photon-empty' });
  const empty = await searchPlaces('Museo Egizio', { center: CASTELLO });
  assert.deepEqual(empty.warnings, []);
  assert.doesNotMatch(empty.source, /Photon/);
  scenario({ name: 'photon-slow' });
  assert.match((await searchPlaces('Museo Egizio', { center: CASTELLO })).source, /Photon/);
});

test('OSRM fixtures give walk, bike and car previews with Italian maneuvers', async () => {
  const durations: number[] = [];
  for (const [mode, profile] of [['walk', 'routed-foot'], ['bicycle', 'routed-bike'], ['car', 'routed-car']] as const) {
    scenario({ name: 'normal' });
    const [plan] = await planRoutes({ from: FROM, to: TO, mode });
    assert.deepEqual(plan!.legs[0]!.steps.map(step => step.instruction), ['Parti su Via di prova Est', 'Svolta a sinistra su Corso di prova Nord', 'Arrivo a destinazione']);
    assert.equal(plan!.source, 'FOSSGIS / OpenStreetMap');
    assert.ok(plan!.geometry.length > 10 && Math.abs(plan!.distanceMeters - 1601) < 5);
    durations.push(plan!.durationSeconds);
    const request = mock.requests('osrm').at(-1)!;
    assert.deepEqual([request.path, request.query], [`/${profile}/route/v1/driving/7.6782,45.0621;7.6857,45.0712`, '?steps=true&overview=full&geometries=geojson&alternatives=false']);
  }
  assert.ok(durations[0]! > durations[1]! && durations[1]! > durations[2]!, 'walking is slowest, driving fastest');

  // The Android module requests polyline6 (RoadRequestCoordinator.kt); it decodes to the same route.
  type Step = { geometry: unknown; intersections: unknown; duration: unknown; maneuver: { bearing_before: unknown; bearing_after: unknown } };
  const native = await fetchJSON<{ code: string; routes: { legs: { steps: Step[] }[] }[] }>(
    providerUrl('fossgis', '/routed-foot/route/v1/driving/7.6782,45.0621;7.6857,45.0712?steps=true&overview=full&geometries=polyline6&alternatives=false'), {}, 'fossgis');
  const geojson = await fetchJSON<Parameters<typeof parseRoadRoute>[0]>(providerUrl('fossgis', '/routed-foot/route/v1/driving/7.6782,45.0621;7.6857,45.0712?geometries=geojson'), {}, 'fossgis');
  const decoded = parseRoadRoute(native as unknown as Parameters<typeof parseRoadRoute>[0], 'walk').geometry; const expected = parseRoadRoute(geojson, 'walk').geometry;
  assert.equal(decoded.length, expected.length);
  assert.ok(decoded.every((point, index) => Math.abs(point.latitude - expected[index]!.latitude) < 1e-6 && Math.abs(point.longitude - expected[index]!.longitude) < 1e-6));
  // Fields Ferrostar's OSRM parser requires on every step.
  for (const step of native.routes[0]!.legs[0]!.steps) {
    assert.ok(typeof step.geometry === 'string' && step.geometry.length > 0 && Array.isArray(step.intersections) && typeof step.duration === 'number');
    assert.ok(Number.isInteger(step.maneuver.bearing_before) && Number.isInteger(step.maneuver.bearing_after));
  }
});

test('GPS replay routes: the recorded public route between a trace\'s endpoints, in both geometry formats', async () => {
  scenario({ name: 'normal' });
  const origin = { latitude: 45.05641, longitude: 7.683598 };
  for (const [mode, destination, steps] of [['car', { latitude: 45.0757, longitude: 7.6697 }, 14], ['bicycle', { latitude: 45.0648, longitude: 7.695 }, 7]] as const) {
    const [plan] = await planRoutes({ from: origin, to: destination, mode });
    assert.equal(plan!.legs[0]!.steps.length, steps, mode);
    assert.ok(plan!.distanceMeters > 1500, 'a real street route, not the synthetic L');
    const path = `/${mode === 'car' ? 'routed-car' : 'routed-bike'}/route/v1/driving/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}`;
    type Step = { geometry: unknown; intersections: unknown; maneuver: { bearing_before: unknown; bearing_after: unknown } };
    const native = await fetchJSON<{ routes: { legs: { steps: Step[] }[] }[] }>(providerUrl('fossgis', `${path}?steps=true&overview=full&geometries=polyline6&alternatives=false`), {}, 'fossgis');
    const decoded = parseRoadRoute(native as unknown as Parameters<typeof parseRoadRoute>[0], mode).geometry;
    assert.equal(decoded.length, plan!.geometry.length);
    for (const step of native.routes[0]!.legs[0]!.steps) {
      assert.ok(typeof step.geometry === 'string' && Array.isArray(step.intersections));
      assert.ok(Number.isInteger(step.maneuver.bearing_before) && Number.isInteger(step.maneuver.bearing_after));
    }
  }
  // Elsewhere, such as a reroute, the synthetic route answers.
  const [other] = await planRoutes({ from: FROM, to: TO, mode: 'car' });
  assert.equal(other!.legs[0]!.steps.length, 3);
});

test('OSRM failures become the app’s retryable route errors', async () => {
  const cases = [['no-route', 'unavailable', /HTTP 400/], ['error', 'unavailable', /HTTP 500/], ['malformed', 'invalid', /non validi/],
    ['rate-limit', 'rate-limit', /limitato/], ['hang', 'network', /Connessione/]] as const;
  for (const [mode, kind, message] of cases) {
    scenario({ name: `osrm-${mode}` });
    await assert.rejects(planRoutes({ from: FROM, to: TO, mode: 'walk' }), serviceError(kind, message), mode);
  }
});

test('MATO plan fixtures give a direct and a one-transfer journey on GTT lines', async () => {
  scenario({ name: 'normal' });
  const started = Date.now();
  const [direct, transfer] = await planRoutes({ from: FROM, to: TO, mode: 'transit' });
  assert.deepEqual(mock.requests('mato').at(-1)?.operations, ['plan']);
  const transit = (plan: RoutePlan) => plan.legs.filter(leg => leg.transitLeg);
  assert.deepEqual([direct!.transferCount, transit(direct!).map(leg => [leg.line, leg.mode, leg.timingStatus])], [0, [['4', 'tram', 'prediction']]]);
  assert.deepEqual([transit(direct!)[0]!.fromStop?.id, transit(direct!)[0]!.toStop?.id, transit(direct!)[0]!.headsign], ['mato:gtt:253', 'mato:gtt:247', 'FALCHERA']);
  assert.equal(transit(direct!)[0]!.departureAt! - transit(direct!)[0]!.scheduledDepartureAt!, 60_000);
  assert.deepEqual([transfer!.transferCount, transit(transfer!).map(leg => [leg.line, leg.timingStatus])], [1, [['M1', 'scheduled'], ['13', 'prediction']]]);
  assert.deepEqual(transit(transfer!)[1]!.intermediateStops?.map(stop => stop.name), ['SICCARDI', 'BERTOLA']);
  assert.ok(transfer!.warnings.includes('Alcune tratte usano orari programmati, senza previsione in tempo reale. Verifica le partenze prima di viaggiare.'));
  for (const plan of [direct!, transfer!]) assert.ok(plan.departureAt! >= started - 1_000 && plan.departureAt! < started + 30 * 60_000, 'journeys start from the current time');

  scenario({ name: 'plan-delayed' });
  for (const leg of (await planRoutes({ from: FROM, to: TO, mode: 'transit' })).flatMap(plan => plan.legs).filter(leg => leg.line && leg.line !== 'M1')) {
    assert.equal(leg.departureAt! - leg.scheduledDepartureAt!, 180_000);
  }
  scenario({ name: 'plan-cancelled' });
  const [cancelled] = await planRoutes({ from: FROM, to: TO, mode: 'transit' });
  assert.equal(transit(cancelled!)[0]!.timingStatus, 'cancelled');
  assert.ok(cancelled!.warnings.includes('Il viaggio include una corsa cancellata. Scegli un’altra alternativa o aggiorna il percorso.'));
  scenario({ name: 'plan-missed-connection' });
  const missed = await planRoutes({ from: FROM, to: TO, mode: 'transit' });
  assert.deepEqual(missed.map(plan => plan.transferCount), [0], 'the unreachable connection is discarded');
  assert.ok(missed[0]!.warnings.includes('Alcune alternative contenevano dati non validi e non sono disponibili.'));

  const tomorrow = addDays(romeParts(Date.now()).date, 1);
  scenario({ name: 'normal' });
  const arriving = await planRoutes({ from: FROM, to: TO, mode: 'transit', transitTime: { kind: 'arrive-by', date: tomorrow, time: '10:00' } });
  const deadline = romeEpoch(tomorrow, 10 * 3600);
  for (const plan of arriving) assert.ok(plan.arrivalAt! <= deadline && plan.arrivalAt! > deadline - 15 * 60_000, 'arrive-by journeys end just before the requested time');
});

test('MATO stop fixtures reach boards with predictions and cancellations, and lines', async () => {
  scenario({ name: 'normal' });
  const board = await fetchStopBoard('gtt:472');
  assert.deepEqual([board.stop.code, board.stop.name], ['472', 'CASTELLO']);
  assert.ok(boardDepartures(board).length > 0);
  assert.ok(board.departures.some(row => row.state === 'predicted') && board.departures.every(row => row.serviceDate.length === 8));
  scenario({ name: 'stops-cancelled' });
  assert.ok((await fetchStopBoard('gtt:471')).departures.some(row => row.state === 'cancelled'), 'the board asks for cancelled trips');
  scenario({ name: 'stops-no-realtime' });
  assert.ok((await fetchStopBoard('gtt:253')).departures.every(row => row.state === 'scheduled'));
  scenario({ name: 'normal' });
  const line = await fetchLineStops('13');
  assert.deepEqual([line?.id, line?.mode], ['gtt:13U', 'tram']);
  assert.ok(line!.stops.some(item => item.stop.id === 'gtt:471'));
});

test('stop gtt:472 keeps predicted, scheduled and cancelled rows across a full headway cycle', async () => {
  const base = Date.parse('2026-12-19T10:00:00Z');
  let clock = base;
  const realNow = Date.now;
  const timed = await startMockServer({ now: () => clock, slowMs: 10, hangMs: 50 });
  const restore = overrideEndpoints(timed.url);
  Date.now = () => clock;
  try {
    timed.setScenario({ name: 'stops-cancelled', modes: { alerts: 'active' } });
    // Every 30 s over 20 min covers every line's headway at stop 472 (8, 9, 10, 12, 15 min) and the 2 min lookback.
    for (let seconds = 0; seconds < 20 * 60; seconds += 30) {
      clock = base + seconds * 1000;
      advanceMonotonicClock();
      const rows = boardDepartures(await fetchStopBoard('gtt:472'));
      const label = new Date(clock).toISOString();
      assert.ok(rows.some(row => row.state === 'predicted'), `missing predicted row at ${label}`);
      assert.ok(rows.some(row => row.state === 'scheduled'), `missing scheduled row at ${label}`);
      assert.ok(rows.some(row => row.state === 'cancelled'), `missing cancelled row at ${label}`);
    }
  } finally {
    Date.now = realNow;
    restore();
    await timed.close();
  }
});

test('MATO plan failures become the app’s journey errors', async () => {
  const cases = [['empty', 'unavailable', /Nessun viaggio trovato/], ['error', 'unavailable', /HTTP 500/], ['graphql-error', 'unavailable', /MATO non riesce/],
    ['malformed', 'invalid', /non validi/]] as const;
  for (const [mode, kind, message] of cases) {
    scenario({ name: `plan-${mode}` });
    await assert.rejects(planRoutes({ from: FROM, to: TO, mode: 'transit' }), serviceError(kind, message), mode);
  }
});

test('Transitous fixtures give rail boards with tracks, a platform change and one cancellation', async () => {
  scenario({ name: 'normal' });
  const client = createTransitousClient({ userAgent: transitousUserAgent('0.0.0-qa'), queue: request => request() });
  const station = getRailPilotStation('torino-porta-susa')!;
  const board = await client.getRailStationBoard(station);
  assert.equal(board.rows.length, 12);
  assert.ok(board.rows.every(row => row.platform?.current && row.event === 'departure' && row.provider === 'transitous'));
  assert.equal(board.rows.filter(row => row.realtimeState === 'cancelled' && row.tripCancelled).length, 1);
  assert.equal(board.rows.filter(row => row.platform?.changed).length, 1);
  assert.ok(board.rows.some(row => row.realtimeState === 'declared-realtime-no-source-time') && board.rows.some(row => row.realtimeState === 'scheduled'));
  assert.ok(board.attributions.includes('BusOne (https://busone.app) and Trenitalia'));
  const details = await client.getTripDetails(board.rows[0]!.tripRef!);
  assert.deepEqual(details.stops.map(stop => stop.name), ['TORINO PORTA SUSA', board.rows[0]!.headsign]);

  const arrivals = await client.getRailStationBoard(station, { event: 'arrival' });
  assert.ok(arrivals.rows.length && arrivals.rows.every(row => row.event === 'arrival'));
  const lingotto = await client.getRailStationBoard(getRailPilotStation('torino-lingotto')!);
  assert.ok(lingotto.rows.some(row => row.headsign === 'Ciriè' && row.headsignAsSupplied === 'Ciri'), 'the published "Ciri" spelling is corrected');

  assert.ok((await client.searchStops('Lingotto')).some(match => match.stopId === 'it-trenitalia_00452'));

  scenario({ name: 'transitous-empty' }); client.clearCache();
  assert.deepEqual((await client.getRailStationBoard(station)).warnings, ['Transitous non ha restituito corse per questa fermata. Non significa che non ci siano corse.']);
  scenario({ name: 'transitous-not-found' }); client.clearCache();
  await assert.rejects(client.getRailStationBoard(station), serviceError('unavailable', /Stazione non trovata su Transitous/));
  scenario({ name: 'transitous-error' }); client.clearCache();
  await assert.rejects(client.getRailStationBoard(station), serviceError('unavailable', /HTTP 500/));
});

/** JSON paths and value types, arrays merged across their items: `stop.routes[].mode: string`. */
function shape(value: unknown, path = '', into = new Map<string, Set<string>>()): Map<string, Set<string>> {
  const add = (type: string) => { if (!into.has(path)) into.set(path, new Set()); into.get(path)!.add(type); };
  if (Array.isArray(value)) { add('array'); for (const item of value) shape(item, path + '[]', into); }
  else if (value && typeof value === 'object') { add('object'); for (const [key, item] of Object.entries(value)) shape(item, path ? `${path}.${key}` : key, into); }
  else add(value === null ? 'null' : typeof value);
  return into;
}

// Every field path of a recorded live answer exists in the mock's answer to the same app query, with the same
// JSON types (null aside). The app may ask for fields a recording predates, so extra mock paths are allowed.
test('the mock answers the app’s MATO stop queries in the shapes recorded from the live server', async () => {
  const { readFileSync } = await import('node:fs');
  const recorded = (name: string) => JSON.parse(readFileSync(new URL(`../../fixtures/mato/${name}.json`, import.meta.url), 'utf8')) as { data: unknown };
  const answers: { query: string; data: unknown }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await realFetch(input, init);
    if (String(input).includes('/mato/')) answers.push({ query: String(init?.body ?? ''), data: (await response.clone().json() as { data: unknown }).data });
    return response;
  }) as typeof fetch;
  try {
    scenario({ name: 'normal' });
    await fetchStopList(new AbortController().signal);
    await fetchStopBoard('gtt:472');
    await fetchLineStops('4');
  } finally { globalThis.fetch = realFetch; }
  const answer = (operation: string) => answers.find(item => item.query.includes(operation))!.data;
  // The whole list has the stops of a recorded area answer, without the walk to each.
  const listed = { stops: (recorded('area-castello').data as { stopsByRadius: { edges: { node: { stop: unknown } }[] } }).stopsByRadius.edges.map(edge => edge.node.stop) };
  const cases: [string, unknown, unknown][] = [['stop list', listed, answer('{ stops {')], ['board-472', recorded('board-472').data, answer('stoptimesForPatterns')],
    ['routes-4', recorded('routes-4').data, answer('routes(name')], ['route-4U', recorded('route-4U').data, answer('route(id')]];
  for (const [file, recording, served] of cases) {
    const live = shape(recording); const mocked = shape(served);
    for (const [path, types] of live) {
      assert.ok(mocked.has(path), `${file}: the mock omits ${path}`);
      const liveTypes = [...types].filter(type => type !== 'null'); const mockTypes = [...mocked.get(path)!].filter(type => type !== 'null');
      if (liveTypes.length && mockTypes.length) assert.deepEqual(mockTypes.sort(), liveTypes.sort(), `${file}: ${path} types`);
    }
  }
});

test('the parking feed gives free spaces, no count where the source has none, and a failure keeps the last numbers', async () => {
  scenario({ name: 'normal' });
  let clock = Date.now();
  const store = createParking(() => clock);
  await store.refresh();
  const request = mock.requests('torino5t').at(-1)!;
  assert.deepEqual([request.method, request.path, request.query], ['GET', '/get_pk', '']);
  assert.deepEqual(store.getSnapshot().data!.lots.map(lot => [lot.name, lot.free, lot.total]), [['Bodoni', 12, 460], ['Bolzano', 480, 858], ['Racconigi', null, 100]]);
  assert.ok(clock - store.getSnapshot().data!.measuredAt! < 300_000);
  scenario({ name: 'datasets-error' });
  clock += 61_000;
  await store.refresh();
  assert.deepEqual([store.getSnapshot().error, store.getSnapshot().data!.lots.length], ['failed', 3]);
});

test('a data refresh replaces the bundled copies only with whole answers, through the same builder', async () => {
  const memory = new Map<string, string>();
  const storage = { async getItem(key: string) { return memory.get(key) ?? null; }, async setItem(key: string, value: string) { memory.set(key, value); } };
  const bundled = readPack<SurveillancePackage>('osm-surveillance');
  const seedDay = bundled.retrievedAt;
  // Long after the bundled copies were retrieved, so all are due.
  let clock = Date.parse(seedDay) + 30 * 86_400_000;
  const updates = createDataUpdates(() => clock);
  await updates.initialize(storage, 'test');
  const before = { cameras: watchData().cameras.length, gates: gateData().gates.length };
  const seedStops = readPack<StopListPackage>('transit-stops');
  const listedStops = () => readPack<StopListPackage>('transit-stops').stops.length;

  // A server error, a fraction of the data with a 200 and a cut-off body all keep the copies in use.
  // (An answer that is not the feed at all counts as answered-but-refused for the XML source.)
  const refused = async (name: string, extract: string, feed: string, stops: string) => {
    scenario({ name });
    assert.deepEqual(await updates.refresh({ manual: true }), { 'osm-surveillance': extract, 'ztl-gates': feed, 'transit-stops': stops }, name);
    assert.deepEqual({ cameras: watchData().cameras.length, gates: gateData().gates.length }, before, name);
    assert.equal(watchData().retrievedAt, seedDay, name);
    assert.equal(readPack<StopListPackage>('transit-stops'), seedStops, name);
  };
  await refused('datasets-error', 'failed', 'failed', 'failed');
  // After a source did not answer, the app waits a day before trying again on its own; a manual refresh does not wait.
  const idle = { 'osm-surveillance': 'skipped', 'ztl-gates': 'skipped', 'transit-stops': 'skipped' };
  assert.deepEqual(await updates.refresh(), idle);
  // Leaving the app cancels a refresh, asked for or not. That is not a failed attempt: the next visit tries again.
  clock += 2 * 86_400_000;
  scenario({ name: 'normal' });
  for (const manual of [false, true]) {
    const left = updates.refresh({ manual });
    assert.ok(updates.getSnapshot().updating, 'a cancelled request did not count as an attempt');
    updates.cancel();
    assert.deepEqual(await left, idle);
  }
  // Switching automatic updates off stops the run under way, and no later source is asked.
  const sent = mock.requests().length;
  const run = updates.refresh();
  assert.ok(updates.getSnapshot().updating);
  await updates.setAutomatic(false);
  assert.deepEqual(await run, idle);
  assert.ok(!mock.requests().slice(sent).some(entry => entry.provider === 'torino5t'));
  assert.deepEqual({ cameras: watchData().cameras.length, gates: gateData().gates.length }, before);

  await updates.setAutomatic(true);

  // An answer the checks refuse would be refused again tomorrow: the app asks again in a week, not daily.
  await refused('datasets-partial', 'kept', 'kept', 'kept');
  await refused('datasets-malformed', 'failed', 'kept', 'failed');
  clock += 2 * 86_400_000;
  assert.deepEqual(await updates.refresh(), idle);
  clock += 6 * 86_400_000;
  scenario({ name: 'normal' });

  // A tap is a choice: the switch, turned off meanwhile, does not stop a refresh the user asked for.
  const revision = updates.getSnapshot().revision;
  const asked = updates.refresh({ manual: true });
  await updates.setAutomatic(false);
  const refreshed = { 'osm-surveillance': 'updated', 'ztl-gates': 'updated', 'transit-stops': 'updated' };
  assert.deepEqual(await asked, refreshed);
  await updates.setAutomatic(true);
  assert.notEqual(updates.getSnapshot().revision, revision, 'views built from the old copy rebuild');
  const requests = mock.requests().slice(-3);
  assert.deepEqual(requests.map(entry => [entry.provider, entry.method, entry.path, entry.query]), [['overpass', 'POST', '/api/interpreter', ''], ['torino5t', 'GET', '/get_access_control', ''],
    ['mato', 'POST', '/routing/v1/routers/mat/index/graphql', '']]);
  assert.deepEqual([requests[2]!.operations, requests[2]!.variables ?? {}], [['stops'], {}], 'the stop list is asked for whole, naming no place');
  // The bundled list already includes every non-rail operator in MATO; a refresh adds the marked test stop at once.
  assert.ok(seedStops.stops.some(row => row[0].startsWith('gtt:')) && seedStops.stops.some(row => !row[0].startsWith('gtt:')) && stopByCode('472'));
  assert.equal(listedStops(), seedStops.stops.length + 1);
  assert.deepEqual(stopsAround({ latitude: TEST_STOP.lat, longitude: TEST_STOP.lon }, 50).map(stop => [stop.id, stop.name, stop.lines]), [[TEST_STOP.gtfsId, TEST_STOP.name, ['QA1']]]);
  assert.notEqual(readPack<StopListPackage>('transit-stops').retrievedAt, seedStops.retrievedAt);
  const data = watchData();
  assert.equal(data.cameras.length, before.cameras + 1);
  assert.equal(data.cameras.find(camera => camera.id === TEST_CAMERA.id)?.name, TEST_CAMERA.name);
  assert.deepEqual([data.enforcement.length, data.zones.length, data.sites.length], [bundled.enforcement.length, bundled.zones.length, bundled.sites!.length]);
  assert.deepEqual(data.zones.map(zone => [zone.name, zone.city, zone.conditional]), bundled.zones.map(zone => [zone.name, zone.city, zone.conditional]));
  assert.notEqual(data.retrievedAt, seedDay);
  assert.ok(gateData().gates.some(gate => gate.name === TEST_GATE.name));
  assert.equal(gateData().gates.length, before.gates + 1);
  assert.equal(gateData().generatedAt, new Date().toISOString().slice(0, 10), 'the date the source states, not the download');
  assert.equal(readPack<SurveillancePackage>('osm-surveillance').inputSha256, undefined);

  // Fresh copies are not fetched again until they are a week old, and never with the switch off.
  const count = mock.requests().length;
  assert.deepEqual(await updates.refresh(), idle);
  clock += 8 * 86_400_000;
  assert.ok(await updates.setAutomatic(false));
  assert.deepEqual(await updates.refresh(), idle);
  assert.equal(mock.requests().length, count, 'no automatic request for fresh copies or while the switch is off');
  assert.ok(await updates.setAutomatic(true));
  assert.deepEqual(await updates.refresh(), refreshed, 'a week later the copies are refreshed again');
  assert.ok(await updates.setAutomatic(false));
  assert.equal(JSON.parse(memory.get(DATA_UPDATES_KEY)!).automatic, false);
  // A newer app brings its own bundled copies and starts from them.
  const upgraded = createDataUpdates(() => clock);
  await upgraded.initialize(storage, 'newer');
  assert.equal(watchData().cameras.length, before.cameras);
  assert.equal(listedStops(), seedStops.stops.length);
  assert.equal(upgraded.getSnapshot().automatic, false, 'the choice survives the update');
  // An unreadable choice stays off through a manual refresh: only the switch turns automatic requests back on.
  memory.set(DATA_UPDATES_KEY, '{');
  const unreadable = createDataUpdates(() => clock);
  await unreadable.initialize(storage, 'newer');
  assert.equal(unreadable.getSnapshot().automatic, false);
  await unreadable.refresh({ manual: true });
  assert.deepEqual([JSON.parse(memory.get(DATA_UPDATES_KEY)!).automatic, JSON.parse(memory.get(DATA_UPDATES_KEY)!).app], [false, 'newer']);
  discardStoredPacks(['osm-surveillance', 'ztl-gates', 'transit-stops']);
});

test('leaving the app while the fetched stop list is being read stops the read and keeps the list in use', async () => {
  const memory = new Map<string, string>();
  const storage = { async getItem(key: string) { return memory.get(key) ?? null; }, async setItem(key: string, value: string) { memory.set(key, value); } };
  const clock = Date.parse(readPack<StopListPackage>('transit-stops').retrievedAt) + 30 * 86_400_000;
  const updates = createDataUpdates(() => clock);
  await updates.initialize(storage, 'test');
  const seedStops = readPack<StopListPackage>('transit-stops');
  scenario({ name: 'normal' });
  const sent = mock.requests().length;
  // The list is read a few hundred stops at a time, with a pause after each slice: the app is left at the third.
  let pauses = 0;
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = ((run: () => void, ms?: number) => {
    if (!ms && mock.requests().slice(sent).some(entry => entry.operations?.includes('stops')) && ++pauses === 3) updates.cancel();
    return timer(run, ms);
  }) as typeof setTimeout;
  try {
    assert.deepEqual(await updates.refresh({ manual: true }), { 'osm-surveillance': 'updated', 'ztl-gates': 'updated', 'transit-stops': 'skipped' });
  } finally { globalThis.setTimeout = timer; }
  assert.equal(pauses, 3, 'no slice was read after the app was left');
  assert.equal(readPack<StopListPackage>('transit-stops'), seedStops);
  // Not an answer and not a failed attempt: the next visit asks again.
  const stored = JSON.parse(memory.get(DATA_UPDATES_KEY)!);
  assert.deepEqual([stored.checkedAt['transit-stops'], stored.attemptedAt['transit-stops'], stored.checkedAt['ztl-gates']], [undefined, undefined, clock]);
  discardStoredPacks(['osm-surveillance', 'ztl-gates', 'transit-stops']);
});
