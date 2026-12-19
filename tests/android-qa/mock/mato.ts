import { stopList } from './datasets';
import { GraphQLError, parseQuery, project, type Field, type GraphValue } from './graphql';
import { PATTERNS, ROUTES, routeById, STOPS, stopById, type FixturePattern, type FixtureRoute, type FixtureStop } from './gtt-fixtures';
import type { Modes } from './scenarios';
import { addDays, compactDate, distanceMeters, encodePolyline, hash, romeEpoch, romeParts, serviceDayLength, serviceDayStart, type Coordinate } from './time';

/**
 * MATO (OpenTripPlanner, Digitransit GraphQL) answers for `plan`, `stop`, `stops`,
 * `routes`, `route` and `alerts`, shaped by the request's own selection set. Field names, enums and
 * units follow the OTP GTFS GraphQL schema: `Stoptime` times are seconds from `serviceDay` (epoch
 * seconds of noon minus 12 h), plan and leg times are epoch milliseconds, delays are seconds.
 */
interface MatoContext { modes: Modes; now: number; unknownFields: Set<string> }
type MatoArea = 'plan' | 'stops' | 'datasets';

const FEED = 'gtt';
const WALK_SPEED = 1.25;
const WALK_DETOUR = 1.25;
const BOARDING_SLACK_S = 60;
// Keep predictions below the shortest 5-departure window (8 min headway minus 2 min lookback = ~27.5 min),
// so a board cutoff never hides every SCHEDULED row on stop 472.
const REALTIME_HORIZON_MS = 20 * 60_000;
const gtfs = (id: string) => `${FEED}:${id}`;
// Live MATO (probed 2026-12-15) identifies a GTT stop by its public code (`gtt:472`), names it
// without the "Fermata 472 - " prefix, and publishes metro stations without a code.
const metro = (stop: FixtureStop) => stop.name.startsWith('METRO ');
const stopGtfs = (stop: FixtureStop) => gtfs(stop.code);
const stopCode = (stop: FixtureStop) => metro(stop) ? null : stop.code;
const stopName = (stop: FixtureStop) => stop.name.replace(/^Fermata \d+ - /, '');
const stopByGtfs = (id: unknown) => STOPS.find(stop => stopGtfs(stop) === id);
const b64 = (text: string) => Buffer.from(text).toString('base64');
const local = (id: unknown) => typeof id === 'string' && id.startsWith(`${FEED}:`) ? id.slice(FEED.length + 1) : undefined;
const walkSeconds = (a: Coordinate, b: Coordinate) => Math.max(1, Math.round(distanceMeters(a, b) * WALK_DETOUR / WALK_SPEED));
const at = (stop: FixtureStop): Coordinate => ({ latitude: stop.lat, longitude: stop.lon });

// ------------------------------------------------------------------------------------------------
// Timetable: every pattern runs all day at a fixed headway. As in GTFS, times count from the service
// day's noon minus 12 h, which keeps them unambiguous across daylight saving changes.

interface Trip { pattern: FixturePattern; route: FixtureRoute; serviceDate: string; start: number; id: string }
interface Visit { trip: Trip; position: number; stop: FixtureStop; scheduledAt: number }
interface Timing { state: 'SCHEDULED' | 'UPDATED' | 'CANCELED'; delay: number; realtime: boolean }
const dayStart = (date: string) => serviceDayStart(date) * 1000;

function trip(pattern: FixturePattern, serviceDate: string, start: number): Trip {
  const route = routeById.get(pattern.route)!;
  const id = `${10_000_000 + hash(`${pattern.route}:${pattern.direction}:${serviceDate}:${start}`) % 89_999_999}${pattern.route.slice(-1)}`;
  return { pattern, route, serviceDate, start, id };
}
/** Trips of a pattern that visit `stopId` with a scheduled time inside [from, to]. */
function visits(pattern: FixturePattern, stopId: string, from: number, to: number): Visit[] {
  const position = pattern.stops.findIndex(([id]) => id === stopId);
  if (position < 0) return [];
  const offset = pattern.stops[position]![1]; const headway = pattern.headwayMinutes * 60;
  const result: Visit[] = [];
  // A service day can start the civil evening before its date (noon minus 12 h on a short day).
  for (let date = addDays(romeParts(from).date, -1); date <= addDays(romeParts(to).date, 1); date = addDays(date, 1)) {
    const base = dayStart(date); const length = serviceDayLength(date);
    const first = Math.max(0, Math.ceil(((from - base) / 1000 - offset - pattern.phaseMinutes * 60) / headway));
    for (let k = first; ; k++) {
      const start = pattern.phaseMinutes * 60 + k * headway;
      if (start >= length) break;
      const scheduledAt = base + (start + offset) * 1000;
      if (scheduledAt > to) break;
      if (scheduledAt >= from) result.push({ trip: trip(pattern, date, start), position, stop: stopById.get(stopId)!, scheduledAt });
    }
  }
  return result;
}
/** None in the few minutes a 23 h or 25 h service day leaves between its last trip and the next day's first. */
const nextVisit = (pattern: FixturePattern, stopId: string, notBefore: number): Visit | undefined => visits(pattern, stopId, notBefore, notBefore + pattern.headwayMinutes * 60_000 + 60_000)[0];
const visitOf = (trip: Trip, stopId: string): Visit => {
  const position = trip.pattern.stops.findIndex(([id]) => id === stopId);
  return { trip, position, stop: stopById.get(stopId)!, scheduledAt: dayStart(trip.serviceDate) + (trip.start + trip.pattern.stops[position]![1]) * 1000 };
};
const patternFor = (route: string, direction: 0 | 1) => PATTERNS.find(pattern => pattern.route === route && pattern.direction === direction)!;

/** Realtime as the `stops` mode reports it; GTT publishes no metro predictions, so M1 stays scheduled. */
function stopTiming(visit: Visit, modes: Modes, now: number, cancelledTripId?: string): Timing {
  const { trip } = visit;
  if (trip.route.mode === 'SUBWAY' || modes.stops === 'no-realtime') return { state: 'SCHEDULED', delay: 0, realtime: false };
  // The next trip to leave the pattern's first stop is cancelled for its whole run.
  if (modes.stops === 'cancelled') {
    const cancelled = cancelledTripId ?? nextVisit(trip.pattern, trip.pattern.stops[0]![0], now)?.trip.id;
    if (cancelled === trip.id) return { state: 'CANCELED', delay: 0, realtime: true };
  }
  if (visit.scheduledAt - now > REALTIME_HORIZON_MS) return { state: 'SCHEDULED', delay: 0, realtime: false };
  const delay = modes.stops === 'delayed' ? 180 : modes.stops === 'early' ? -60 : [0, 60, 120, -30][hash(trip.id) % 4]!;
  return { state: 'UPDATED', delay, realtime: true };
}

// ------------------------------------------------------------------------------------------------
// GraphQL objects. Relations are functions so cycles resolve only as deep as a query asks.

const AGENCY = { __typename: 'Agency', id: b64('Agency:gtt:U'), gtfsId: gtfs('U'), name: 'GTT Servizio Urbano', url: 'https://www.gtt.to.it', timezone: 'Europe/Rome' };
type Alert = { id: string; stop?: string; route?: string; header: string; description: string; effect: string; start: number; end: number };

function alertsFor(context: MatoContext): Alert[] {
  if (context.modes.alerts !== 'active') return [];
  // Hour-aligned periods keep an alert's identity and text stable across polls.
  const hour = Math.floor(context.now / 3_600_000) * 3_600_000;
  return [
    { id: 'qa-stop-3019', stop: '3019', header: 'Avviso di prova: fermata 472 Castello spostata',
      description: 'Testo di prova del server simulato. La fermata è indicata come spostata di 50 metri.', effect: 'STOP_MOVED', start: hour - 3_600_000, end: hour + 6 * 3_600_000 },
    { id: 'qa-line-13', route: '13U', header: 'Avviso di prova: linea 13 deviata',
      description: 'Testo di prova del server simulato. La linea 13 è indicata come deviata nel centro.', effect: 'DETOUR', start: hour - 1_800_000, end: hour + 24 * 3_600_000 },
    { id: 'qa-line-15-tomorrow', route: '15U', header: 'Avviso di prova: linea 15 ridotta domani',
      description: 'Testo di prova del server simulato, valido solo da domani.', effect: 'REDUCED_SERVICE', start: hour + 24 * 3_600_000, end: hour + 48 * 3_600_000 },
  ];
}
function alertObject(alert: Alert, context: MatoContext) {
  const route = alert.route ? routeById.get(alert.route) : undefined; const stop = alert.stop ? stopById.get(alert.stop) : undefined;
  return {
    __typename: 'Alert', id: b64(`Alert:${alert.id}`), alertHash: hash(alert.id), feed: FEED,
    alertHeaderText: alert.header, alertDescriptionText: alert.description, alertUrl: 'https://www.gtt.to.it',
    alertHeaderTextTranslations: [{ text: alert.header, language: 'it' }], alertDescriptionTextTranslations: [{ text: alert.description, language: 'it' }],
    alertEffect: alert.effect, alertCause: 'CONSTRUCTION', alertSeverityLevel: 'WARNING',
    effectiveStartDate: alert.start / 1000, effectiveEndDate: alert.end / 1000,
    route: () => route ? routeObject(route, context) : null, stop: () => stop ? stopObject(stop, context) : null,
    entities: () => [...(route ? [routeObject(route, context)] : []), ...(stop ? [stopObject(stop, context)] : [])],
  };
}
function routeObject(route: FixtureRoute, context: MatoContext) {
  return {
    __typename: 'Route', id: b64(`Route:${gtfs(route.id)}`), gtfsId: gtfs(route.id), shortName: route.shortName, longName: route.longName,
    mode: route.mode, type: route.type, desc: null, url: null, color: null, textColor: null, bikesAllowed: 'NO_INFORMATION', agency: AGENCY,
    patterns: () => PATTERNS.filter(pattern => pattern.route === route.id).map(pattern => patternObject(pattern, context)),
    stops: () => STOPS.filter(stop => PATTERNS.some(pattern => pattern.route === route.id && pattern.stops.some(([id]) => id === stop.id))).map(stop => stopObject(stop, context)),
    alerts: () => alertsFor(context).filter(alert => alert.route === route.id).map(alert => alertObject(alert, context)),
  };
}
function patternObject(pattern: FixturePattern, context: MatoContext) {
  const code = gtfs(`${pattern.route}:${pattern.direction}:01`);
  return {
    __typename: 'Pattern', id: b64(`Pattern:${code}`), code, name: `${routeById.get(pattern.route)!.shortName} to ${pattern.headsign}`,
    headsign: pattern.headsign, directionId: pattern.direction,
    route: () => routeObject(routeById.get(pattern.route)!, context),
    stops: () => pattern.stops.map(([id]) => stopObject(stopById.get(id)!, context)),
  };
}
function tripObject(trip: Trip, context: MatoContext) {
  return {
    __typename: 'Trip', id: b64(`Trip:${gtfs(trip.id)}`), gtfsId: gtfs(trip.id), tripHeadsign: trip.pattern.headsign, tripShortName: null,
    directionId: String(trip.pattern.direction), routeShortName: trip.route.shortName, serviceId: gtfs(`QA${trip.serviceDate.replaceAll('-', '')}`),
    route: () => routeObject(trip.route, context), pattern: () => patternObject(trip.pattern, context),
  };
}
function stoptimeObject(visit: Visit, timing: Timing, context: MatoContext) {
  const scheduled = visit.trip.start + visit.trip.pattern.stops[visit.position]![1];
  const realtimeAt = scheduled + timing.delay;
  return {
    __typename: 'Stoptime', scheduledArrival: scheduled, realtimeArrival: realtimeAt, arrivalDelay: timing.delay,
    scheduledDeparture: scheduled, realtimeDeparture: realtimeAt, departureDelay: timing.delay,
    timepoint: true, realtime: timing.realtime, realtimeState: timing.state, pickupType: 'SCHEDULED', dropoffType: 'SCHEDULED',
    serviceDay: serviceDayStart(visit.trip.serviceDate), headsign: visit.trip.pattern.headsign, stopHeadsign: visit.trip.pattern.headsign, stopPosition: visit.position + 1, stopSequence: visit.position + 1,
    stop: () => stopObject(visit.stop, context), trip: () => tripObject(visit.trip, context),
  };
}
const asNumber = (value: GraphValue | undefined, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback;
function stoptimes(stop: FixtureStop, args: Record<string, GraphValue>, context: MatoContext, only?: FixturePattern) {
  if (context.modes.stops === 'empty') return [];
  const start = asNumber(args.startTime, 0) > 0 ? asNumber(args.startTime, 0) * 1000 : context.now;
  const range = asNumber(args.timeRange, 86_400) * 1000; const count = asNumber(args.numberOfDepartures, 5);
  // OTP's schema default omits cancelled trips; clients pass omitCanceled: false to see them.
  const omitCanceled = args.omitCanceled !== false;
  // Delayed vehicles still due count as upcoming: look back far enough for the largest delay.
  return (only ? [only] : PATTERNS).flatMap(pattern => {
    const cancelled = context.modes.stops === 'cancelled' && routeById.get(pattern.route)?.mode !== 'SUBWAY'
      ? nextVisit(pattern, pattern.stops[0]![0], context.now)?.trip.id : undefined;
    return visits(pattern, stop.id, start - 5 * 60_000, start + range)
      .map(visit => ({ visit, timing: stopTiming(visit, context.modes, context.now, cancelled) }));
  })
    .filter(({ visit, timing }) => visit.scheduledAt + timing.delay * 1000 >= start && !(omitCanceled && timing.state === 'CANCELED'))
    .sort((a, b) => a.visit.scheduledAt + a.timing.delay * 1000 - (b.visit.scheduledAt + b.timing.delay * 1000))
    .slice(0, Math.max(0, count))
    .map(({ visit, timing }) => stoptimeObject(visit, timing, context));
}
function stopObject(stop: FixtureStop, context: MatoContext) {
  const patterns = PATTERNS.filter(pattern => pattern.stops.some(([id]) => id === stop.id));
  const routes = [...new Set(patterns.map(pattern => pattern.route))].map(id => routeById.get(id)!);
  const vehicleMode = routes.some(route => route.mode === 'SUBWAY') ? 'SUBWAY' : routes.some(route => route.mode === 'TRAM') ? 'TRAM' : 'BUS';
  return {
    __typename: 'Stop', id: b64(`Stop:${stopGtfs(stop)}`), gtfsId: stopGtfs(stop), code: stopCode(stop), name: stopName(stop), lat: stop.lat, lon: stop.lon,
    desc: null, zoneId: 'U', platformCode: null, locationType: 'STOP', parentStation: null, wheelchairBoarding: 'NO_INFORMATION',
    vehicleMode, vehicleType: vehicleMode === 'SUBWAY' ? 1 : vehicleMode === 'TRAM' ? 0 : 3,
    routes: () => routes.map(route => routeObject(route, context)),
    patterns: () => patterns.map(pattern => patternObject(pattern, context)),
    stoptimesWithoutPatterns: (args: Record<string, GraphValue>) => stoptimes(stop, args, context),
    // As OTP: the next departures of each pattern (line and direction) through this stop.
    stoptimesForPatterns: (args: Record<string, GraphValue>) => patterns.flatMap(pattern => {
      const times = stoptimes(stop, args, context, pattern);
      return times.length ? [{ pattern: patternObject(pattern, context), stoptimes: times }] : [];
    }),
    // OTP returns alerts on the stop itself by default; types adds ROUTES (and PATTERNS/TRIPS) alerts.
    alerts: (args: Record<string, GraphValue>) => {
      const types = Array.isArray(args.types) ? args.types : ['STOP'];
      const routeIds = new Set(routes.map(route => route.id));
      return alertsFor(context).filter(alert => (alert.stop === stop.id && types.includes('STOP'))
        || (alert.route && routeIds.has(alert.route) && types.some(type => type === 'ROUTES' || type === 'PATTERNS' || type === 'TRIPS')))
        .map(alert => alertObject(alert, context));
    },
  };
}

// ------------------------------------------------------------------------------------------------
// plan: a direct tram and an M1 + tram itinerary between Porta Nuova and Piazza Castello.

type Leg = Record<string, unknown> & { startTime: number; endTime: number; duration: number; distance: number; mode: string };
type Place = { name: string; lat: number; lon: number };
const place = (name: string, point: Coordinate) => ({ name, lat: point.latitude, lon: point.longitude, vertexType: 'NORMAL', stop: null });
const stopPlace = (stop: FixtureStop) => ({
  name: stopName(stop), lat: stop.lat, lon: stop.lon, vertexType: 'TRANSIT',
  stop: { gtfsId: stopGtfs(stop), name: stopName(stop), code: stopCode(stop), platformCode: null, lat: stop.lat, lon: stop.lon },
});
function walkLeg(from: Place, to: Place, start: number): Leg {
  const a = { latitude: from.lat, longitude: from.lon }; const b = { latitude: to.lat, longitude: to.lon };
  const duration = walkSeconds(a, b);
  return {
    mode: 'WALK', transitLeg: false, realTime: false, realtimeState: null, interlineWithPreviousLeg: false, serviceDate: null,
    duration, distance: Math.round(distanceMeters(a, b) * WALK_DETOUR * 10) / 10, startTime: start, endTime: start + duration * 1000,
    departureDelay: 0, arrivalDelay: 0, route: null, trip: null, from, to, intermediatePlaces: [],
    legGeometry: { points: encodePolyline([a, b], 5), length: 2 },
  };
}
function transitLeg(board: Visit, alight: Visit, timing: { state: Timing['state']; departureDelay: number; arrivalDelay: number }): Leg {
  const { trip } = board; const realtime = timing.state !== 'SCHEDULED';
  const startTime = board.scheduledAt + timing.departureDelay * 1000; const endTime = alight.scheduledAt + timing.arrivalDelay * 1000;
  const path = trip.pattern.stops.slice(board.position, alight.position + 1).map(([id]) => stopById.get(id)!);
  return {
    mode: trip.route.mode, transitLeg: true, realTime: realtime, realtimeState: timing.state, interlineWithPreviousLeg: false,
    serviceDate: compactDate(trip.serviceDate), duration: (endTime - startTime) / 1000,
    distance: Math.round(path.slice(1).reduce((sum, stop, index) => sum + distanceMeters(at(path[index]!), at(stop)), 0) * 10) / 10,
    startTime, endTime, departureDelay: timing.departureDelay, arrivalDelay: timing.arrivalDelay,
    route: { gtfsId: gtfs(trip.route.id), shortName: trip.route.shortName, longName: trip.route.longName, mode: trip.route.mode, type: trip.route.type, agency: AGENCY },
    trip: { gtfsId: gtfs(trip.id), tripHeadsign: trip.pattern.headsign, directionId: String(trip.pattern.direction) },
    agency: AGENCY, from: { ...stopPlace(board.stop), departureTime: startTime }, to: { ...stopPlace(alight.stop), arrivalTime: endTime },
    intermediatePlaces: path.slice(1, -1).map(stop => {
      const time = visitOf(trip, stop.id).scheduledAt + timing.arrivalDelay * 1000;
      return { ...stopPlace(stop), arrivalTime: time, departureTime: time };
    }),
    legGeometry: { points: encodePolyline(path.map(at), 5), length: path.length },
  };
}
function itinerary(legs: Leg[]) {
  const walks = legs.filter(leg => leg.mode === 'WALK');
  const startTime = legs[0]!.startTime; const endTime = legs.at(-1)!.endTime;
  return {
    duration: (endTime - startTime) / 1000, startTime, endTime, generalizedCost: Math.round((endTime - startTime) / 1000),
    walkTime: walks.reduce((sum, leg) => sum + leg.duration, 0), walkDistance: Math.round(walks.reduce((sum, leg) => sum + leg.distance, 0) * 10) / 10,
    waitingTime: legs.slice(1).reduce((sum, leg, index) => sum + (leg.startTime - legs[index]!.endTime) / 1000, 0), legs,
  };
}

type Mode = Modes['plan'];
/** Tram 4: Porta Nuova (253) → Bertola (247). */
function direct(from: Coordinate, to: Coordinate, departAt: number, mode: Mode) {
  const origin = place('Origin', from); const destination = place('Destination', to);
  const board = stopById.get('1687')!;
  const toStop = walkSeconds(from, at(board));
  const visit = nextVisit(patternFor('4U', 0), board.id, departAt + (toStop + BOARDING_SLACK_S) * 1000)!;
  const alight = visitOf(visit.trip, '1626');
  const delay = mode === 'delayed' ? 180 : 60;
  const ride = transitLeg(visit, alight, mode === 'cancelled' ? { state: 'CANCELED', departureDelay: 0, arrivalDelay: 0 } : { state: 'UPDATED', departureDelay: delay, arrivalDelay: delay });
  const first = walkLeg(origin, stopPlace(board), ride.startTime - (toStop + BOARDING_SLACK_S) * 1000);
  return itinerary([first, ride, walkLeg(stopPlace(alight.stop), destination, ride.endTime)]);
}
/** M1: Porta Nuova → XVIII Dicembre, walk to the tram stop, tram 13: XVIII Dicembre (27) → Castello (471). */
function transfer(from: Coordinate, to: Coordinate, departAt: number, mode: Mode) {
  const origin = place('Origin', from); const destination = place('Destination', to);
  const metroStop = stopById.get('3634')!; const tramStop = stopById.get('1870')!;
  const toStop = walkSeconds(from, at(metroStop));
  const metro = nextVisit(patternFor('METROU', 0), metroStop.id, departAt + (toStop + BOARDING_SLACK_S) * 1000)!;
  const metroOff = visitOf(metro.trip, '3630');
  const change = walkSeconds(at(metroOff.stop), at(tramStop));
  // The connection is chosen from the timetable; a missed connection then delays only the metro.
  const tram = nextVisit(patternFor('13U', 1), tramStop.id, metroOff.scheduledAt + (change + BOARDING_SLACK_S) * 1000)!;
  const tramOff = visitOf(tram.trip, '3018');
  // Missed connection: the metro reaches the change two minutes after the tram has left.
  const late = mode === 'missed-connection' ? (tram.scheduledAt - metroOff.scheduledAt) / 1000 + 120 : 0;
  const metroLeg = transitLeg(metro, metroOff, late ? { state: 'UPDATED', departureDelay: late, arrivalDelay: late } : { state: 'SCHEDULED', departureDelay: 0, arrivalDelay: 0 });
  const tramDelay = mode === 'delayed' ? 180 : 0;
  const tramLeg = transitLeg(tram, tramOff, { state: 'UPDATED', departureDelay: tramDelay, arrivalDelay: tramDelay });
  const first = walkLeg(origin, stopPlace(metroStop), metroLeg.startTime - (toStop + BOARDING_SLACK_S) * 1000);
  return itinerary([first, metroLeg, walkLeg(stopPlace(metroOff.stop), stopPlace(tramStop), metroLeg.endTime), tramLeg, walkLeg(stopPlace(tramOff.stop), destination, tramLeg.endTime)]);
}

function coordinate(value: GraphValue | undefined): Coordinate {
  const record = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, GraphValue>;
  const latitude = record.lat; const longitude = record.lon;
  if (typeof latitude !== 'number' || typeof longitude !== 'number' || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) throw new GraphQLError('plan needs from and to with lat and lon');
  return { latitude, longitude };
}
function plan(args: Record<string, GraphValue>, context: MatoContext) {
  const mode = context.modes.plan;
  if (mode === 'empty') return { itineraries: [] };
  const from = coordinate(args.from); const to = coordinate(args.to);
  const today = romeParts(context.now);
  const date = typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : today.date;
  const time = typeof args.time === 'string' && /^\d{2}:\d{2}(:\d{2})?$/.test(args.time) ? args.time.split(':').map(Number) : undefined;
  const requested = time ? romeEpoch(date, time[0]! * 3600 + time[1]! * 60 + (time[2] ?? 0)) : context.now;
  const builders = [direct, transfer];
  const itineraries = builders.map(build => {
    if (args.arriveBy !== true) return build(from, to, requested, mode);
    // Latest departure whose arrival is not after the requested time.
    let best = build(from, to, requested - 3 * 3_600_000, mode);
    for (let departAt = requested - 3 * 3_600_000; departAt <= requested; departAt += 60_000) {
      const candidate = build(from, to, departAt, mode);
      if (candidate.endTime <= requested) best = candidate;
    }
    return best;
  });
  return { itineraries: itineraries.slice(0, Math.max(0, asNumber(args.numItineraries, 3))) };
}

// ------------------------------------------------------------------------------------------------
// Root queries.

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const ROOTS: Record<string, (args: Record<string, GraphValue>, context: MatoContext) => unknown> = {
  plan,
  stop: (args, context) => { const stop = stopByGtfs(args.id); return stop ? stopObject(stop, context) : null; },
  /**
   * As live MATO: `name` matches only an exact public code (names find nothing); `ids` selects GTFS
   * IDs. With no selection it is the whole list the app refreshes weekly, rebuilt from the bundled
   * one and governed by the `datasets` mode.
   */
  stops: (args, context) => {
    const ids = Array.isArray(args.ids) ? new Set(args.ids) : undefined;
    const name = typeof args.name === 'string' ? args.name.trim() : undefined;
    if (!ids && name === undefined) return stopList(context.modes.datasets === 'partial');
    return STOPS.filter(stop => (!ids || ids.has(stopGtfs(stop))) && (name === undefined || stopCode(stop) === name)).map(stop => stopObject(stop, context));
  },
  /** As live MATO: a case-insensitive prefix of the short name ("4" also returns 40–49 and 4N). */
  routes: (args, context) => {
    const ids = Array.isArray(args.ids) ? new Set(args.ids.map(local)) : undefined;
    const name = typeof args.name === 'string' ? normalize(args.name) : undefined;
    return ROUTES.filter(route => (!ids || ids.has(route.id)) && (!name || normalize(route.shortName).startsWith(name))).map(route => routeObject(route, context));
  },
  route: (args, context) => { const route = routeById.get(local(args.id) ?? ''); return route ? routeObject(route, context) : null; },
  alerts: (_args, context) => alertsFor(context).map(alert => alertObject(alert, context)),
};

/** Which scenario mode governs a request: `plan` when it plans a journey, `datasets` for the whole stop list, otherwise `stops`. */
export function matoArea(fields: readonly Field[]): MatoArea {
  if (fields.length === 1 && fields[0]!.name === 'stops' && !Object.keys(fields[0]!.args).length) return 'datasets';
  return fields.some(field => field.name === 'plan') ? 'plan' : 'stops';
}
export function parseMatoRequest(body: unknown): Field[] {
  if (!body || typeof body !== 'object' || typeof (body as { query?: unknown }).query !== 'string') throw new GraphQLError('Expected a JSON body with a query string');
  const { query, variables } = body as { query: string; variables?: unknown };
  return parseQuery(query, variables && typeof variables === 'object' ? variables as Record<string, unknown> : {});
}
export function resolveMato(fields: readonly Field[], context: MatoContext): { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  for (const field of fields) {
    const root = ROOTS[field.name];
    if (!root) throw new GraphQLError(`Field '${field.name}' in type 'QueryType' is undefined (not served by the mock)`);
    data[field.alias ?? field.name] = project(root(field.args, context), field.selections, context.unknownFields, `${field.name}.`);
  }
  return { data };
}
