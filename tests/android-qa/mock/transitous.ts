import { PATTERNS, routeById, STOPS, stopById } from './gtt-fixtures';
import { addDays, clock, compactDate, hash, isoUtc, romeParts, serviceDayLength, serviceDayStart } from './time';

/**
 * Transitous (MOTIS 2) answers in the shape of the recorded fixtures in tests/fixtures/transitous:
 * rail station boards (departures and arrivals) with tracks, one declared platform change and one
 * cancelled train in the next clock hour, the explicit GTT stop fallback, trip details, stop search
 * and map stops. Times are generated relative to the request time.
 */
interface Station { name: string; stopId: string; lat: number; lon: number; modes: string[] }
interface Service { key: string; mode: string; line: string; longName: string; routeType: number; to: Station; minutes: number; headway: number; phase: number; track: string }

const station = (name: string, stopId: string, lat: number, lon: number, modes = ['REGIONAL_RAIL', 'SUBURBAN']): Station => ({ name, stopId, lat, lon, modes });
const PORTA_NUOVA = station('TORINO PORTA NUOVA', 'it-trenitalia_00219', 45.060971, 7.677471, ['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL', 'REGIONAL_RAIL', 'SUBURBAN', 'BUS']);
const PORTA_SUSA = station('TORINO PORTA SUSA', 'it-trenitalia_00222', 45.074102, 7.667251, ['HIGHSPEED_RAIL', 'NIGHT_RAIL', 'REGIONAL_RAIL', 'SUBURBAN', 'BUS']);
const LINGOTTO = station('TORINO LINGOTTO', 'it-trenitalia_00452', 45.026604, 7.65747, ['HIGHSPEED_RAIL', 'LONG_DISTANCE', 'NIGHT_RAIL', 'REGIONAL_RAIL', 'SUBURBAN', 'BUS']);
const FAR = {
  milano: station('MILANO CENTRALE', 'it-trenitalia_01700', 45.486347, 9.204528),
  roma: station('ROMA TERMINI', 'it-trenitalia_08409', 41.900636, 12.501636),
  chivasso: station('CHIVASSO', 'it-trenitalia_00092', 45.191498, 7.887756),
  savona: station('SAVONA', 'it-trenitalia_04500', 44.308853, 8.480618),
  chieri: station('CHIERI', 'it-trenitalia_00085', 45.009415, 7.824305),
  susa: station('SUSA', 'it-trenitalia_00330', 45.137016, 7.048928),
  napoli: station('NAPOLI CENTRALE', 'it-trenitalia_09218', 40.852232, 14.27291),
  // Transitous publishes Ciriè as "Ciri"; the app corrects exactly this name.
  cirie: station('Ciri', 'it-trenitalia_00090', 45.230464, 7.601685),
  cuneo: station('CUNEO', 'it-trenitalia_00507', 44.381508, 7.539713),
  genova: station('GENOVA PIAZZA PRINCIPE', 'it-trenitalia_04700', 44.417389, 8.921583),
};
const service = (key: string, mode: string, line: string, longName: string, routeType: number, to: Station, minutes: number, headway: number, phase: number, track: string): Service =>
  ({ key, mode, line, longName, routeType, to, minutes, headway, phase, track });
export const RAIL_STATIONS: readonly { station: Station; services: Service[] }[] = [
  { station: PORTA_NUOVA, services: [
    service('pn-rv', 'REGIONAL_RAIL', 'RV', 'Regionale Veloce', 102, FAR.milano, 110, 60, 5, '12'),
    service('pn-sfm', 'SUBURBAN', 'SFM', 'sfm', 109, FAR.chivasso, 30, 30, 12, '15'),
    service('pn-fr', 'HIGHSPEED_RAIL', 'FR', 'Frecciarossa', 101, FAR.roma, 290, 60, 50, '8'),
    service('pn-r', 'REGIONAL_RAIL', 'R', 'Regionale', 106, FAR.savona, 140, 60, 35, '17'),
  ] },
  { station: PORTA_SUSA, services: [
    service('ps-sfm1', 'SUBURBAN', 'SFM', 'sfm', 109, FAR.chieri, 32, 30, 3, '3'),
    service('ps-rv', 'REGIONAL_RAIL', 'RV', 'Regionale Veloce', 102, FAR.milano, 105, 60, 20, '1'),
    service('ps-fr', 'HIGHSPEED_RAIL', 'FR', 'Frecciarossa', 101, FAR.napoli, 330, 60, 45, '2'),
    service('ps-sfm3', 'SUBURBAN', 'SFM', 'sfm', 109, FAR.susa, 75, 60, 33, '4'),
  ] },
  { station: LINGOTTO, services: [
    service('li-sfm', 'SUBURBAN', 'SFM', 'sfm', 109, FAR.cirie, 50, 30, 8, '3'),
    service('li-r', 'REGIONAL_RAIL', 'R', 'Regionale', 106, FAR.cuneo, 85, 60, 27, '6'),
    service('li-rv', 'REGIONAL_RAIL', 'RV', 'Regionale Veloce', 102, FAR.genova, 115, 60, 41, '9'),
  ] },
];
const GTT_PREFIX = 'it-Piemonte-Gruppo-Torinese-Trasporti_';
const TRENITALIA_SOURCE = 'it_trenitalia.gtfs.zip/stop_times.txt:1:2';
const GTT_SOURCE = 'it_Piemonte-Gruppo-Torinese-Trasporti.gtfs.zip/stop_times.txt:1:2';

interface TripRecord { leg: Record<string, unknown> }
const trips = new Map<string, TripRecord>();
function remember(tripId: string, leg: Record<string, unknown>) {
  trips.delete(tripId); trips.set(tripId, { leg });
  while (trips.size > 500) trips.delete(trips.keys().next().value!);
}

const placeOf = (stop: Station) => ({ name: stop.name, stopId: stop.stopId, parentId: `${stop.stopId}:station`, lat: stop.lat, lon: stop.lon, tz: 'Europe/Rome', vertexType: 'TRANSIT', pickupType: 'NORMAL', dropoffType: 'NORMAL', cancelled: false, modes: stop.modes });

/** Departures (or arrivals) of the services scheduled from `from` on, sorted, at most `count`. */
function railBoard(entry: (typeof RAIL_STATIONS)[number], now: number, count: number, arrivals: boolean) {
  const hourAhead = (Math.floor(now / 3_600_000) + 1) * 3_600_000;
  const events = entry.services.flatMap((item, serviceIndex) => {
    const result: { item: Service; scheduled: number; date: string; start: number; serviceIndex: number }[] = [];
    for (const date of [addDays(romeParts(now).date, -1), romeParts(now).date, addDays(romeParts(now).date, 1)]) {
      for (let start = item.phase * 60; start < serviceDayLength(date); start += item.headway * 60) {
        const scheduled = (serviceDayStart(date) + start) * 1000;
        // Clear of the client's two-minute past cutoff, so no row sits on that boundary.
        if (scheduled >= now - 60_000 && scheduled <= now + 6 * 3_600_000) result.push({ item, scheduled, date, start, serviceIndex });
      }
    }
    return result;
  }).sort((a, b) => a.scheduled - b.scheduled);
  // Exactly one cancelled train and one declared platform change: the first departures of the
  // first and second services in the next clock hour, stable for that hour.
  const firstFrom = (index: number) => events.find(event => event.serviceIndex === index && event.scheduled >= hourAhead);
  const cancelled = firstFrom(0); const moved = firstFrom(1);
  return events.slice(0, count).map(event => {
    const { item } = event;
    const tripId = `${compactDate(event.date)}_${clock(event.start)}_it-trenitalia_qa_${item.key}`;
    const isCancelled = event === cancelled;
    const realtime = !isCancelled && event.scheduled - now <= 90 * 60_000;
    const delay = isCancelled || !realtime ? 0 : [0, 120, 300, 60][hash(tripId) % 4]! * 1000;
    const reason = realtime ? 'PREDICTED' : 'NO_RT_DATA';
    const at = event.scheduled + delay;
    const platform = event === moved ? { scheduledTrack: item.track, track: String(Number(item.track) + 1) } : { track: item.track };
    const timeFields = arrivals
      ? { arrival: isoUtc(at), scheduledArrival: isoUtc(event.scheduled), arrivalTimestampReason: reason }
      : { departure: isoUtc(at), scheduledDeparture: isoUtc(event.scheduled), departureTimestampReason: reason };
    const record = {
      place: { ...placeOf(entry.station), ...timeFields, ...platform, cancelled: isCancelled },
      mode: item.mode, realTime: realtime || isCancelled, headsign: item.to.name,
      tripFrom: { ...placeOf(entry.station), departure: isoUtc(at), scheduledDeparture: isoUtc(event.scheduled), departureTimestampReason: reason },
      tripTo: { ...placeOf(item.to), arrival: isoUtc(at + item.minutes * 60_000), scheduledArrival: isoUtc(event.scheduled + item.minutes * 60_000), arrivalTimestampReason: reason },
      agencyId: 'TRENITALIA', agencyName: 'TRENITALIA', agencyUrl: 'http://www.trenitalia.com',
      routeId: `it-trenitalia_qa_${item.key}`, routeShortName: item.line, routeLongName: item.longName, routeType: item.routeType,
      tripId, tripShortName: String(20_000 + hash(tripId) % 9_000), displayName: `${item.line} ${20_000 + hash(tripId) % 9_000}`,
      directionId: '0', pickupDropoffType: 'NORMAL', cancelled: isCancelled, tripCancelled: isCancelled, source: TRENITALIA_SOURCE,
    };
    remember(tripId, {
      mode: item.mode, tripId, headsign: item.to.name, routeShortName: item.line, routeLongName: item.longName, tripShortName: record.tripShortName,
      displayName: record.displayName, agencyName: 'TRENITALIA', realTime: record.realTime, cancelled: isCancelled, source: TRENITALIA_SOURCE,
      duration: item.minutes * 60, startTime: isoUtc(at), endTime: isoUtc(at + item.minutes * 60_000),
      from: { ...record.tripFrom, ...platform }, to: { ...record.tripTo }, intermediateStops: [],
    });
    return record;
  });
}

/** The explicit GTT stop fallback board: the MATO fixture lines at that pole. */
function gttBoard(stopId: string, now: number, count: number) {
  const stop = stopById.get(stopId)!;
  const place = { name: stop.name, stopId: GTT_PREFIX + stop.id, stopCode: stop.code, lat: stop.lat, lon: stop.lon, tz: 'Europe/Rome', vertexType: 'TRANSIT', pickupType: 'NORMAL', dropoffType: 'NORMAL', cancelled: false, modes: ['TRAM', 'BUS'] };
  const rows = PATTERNS.flatMap(pattern => {
    const offset = pattern.stops.find(([id]) => id === stopId)?.[1];
    if (offset === undefined) return [];
    const route = routeById.get(pattern.route)!;
    const result = [];
    for (const date of [addDays(romeParts(now).date, -1), romeParts(now).date, addDays(romeParts(now).date, 1)]) {
      for (let start = pattern.phaseMinutes * 60; start < serviceDayLength(date); start += pattern.headwayMinutes * 60) {
        const scheduled = (serviceDayStart(date) + start + offset) * 1000;
        if (scheduled < now - 60_000 || scheduled > now + 3 * 3_600_000) continue;
        const tripId = `${compactDate(date)}_qa_gtt_${pattern.route}_${pattern.direction}_${start}`;
        const realtime = route.mode !== 'SUBWAY' && scheduled - now <= 30 * 60_000;
        const at = scheduled + (realtime ? [0, 60, 120, -30][hash(tripId) % 4]! * 1000 : 0);
        const reason = realtime ? 'PREDICTED' : 'NO_RT_DATA';
        result.push({
          place: { ...place, arrival: isoUtc(at), departure: isoUtc(at), scheduledArrival: isoUtc(scheduled), scheduledDeparture: isoUtc(scheduled), arrivalTimestampReason: reason, departureTimestampReason: reason },
          mode: route.mode, realTime: realtime, headsign: pattern.headsign, agencyId: 'U', agencyName: 'GTT Servizio Urbano', agencyUrl: 'https://www.gtt.to.it',
          routeId: `${GTT_PREFIX}${route.id}`, routeShortName: route.shortName, routeLongName: route.longName, routeType: route.type,
          tripId, tripShortName: '', displayName: route.shortName, directionId: String(pattern.direction), pickupDropoffType: 'NORMAL',
          cancelled: false, tripCancelled: false, source: GTT_SOURCE, sortAt: at,
        });
      }
    }
    return result;
  }).sort((a, b) => a.sortAt - b.sortAt).slice(0, count).map(({ sortAt: _sortAt, ...row }) => row);
  return { place, stopTimes: rows, previousPageCursor: 'EARLIER|0', nextPageCursor: 'LATER|0' };
}

export type TransitousAnswer = { status: number; body: unknown };
const NOT_FOUND: TransitousAnswer = { status: 404, body: { error: 'no radius: stop_found=false, center_parsed=false' } };
const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const allStops = () => [
  ...RAIL_STATIONS.map(({ station: item }) => ({ type: 'STOP', name: item.name, id: item.stopId, stopId: item.stopId, lat: item.lat, lon: item.lon, country: 'IT', tz: 'Europe/Rome', modes: item.modes, areas: [] })),
  ...STOPS.map(stop => ({ type: 'STOP', name: stop.name, id: GTT_PREFIX + stop.id, stopId: GTT_PREFIX + stop.id, stopCode: stop.code, lat: stop.lat, lon: stop.lon, country: 'IT', tz: 'Europe/Rome', modes: ['TRAM', 'BUS'], areas: [] })),
];

export function transitous(path: string, query: URLSearchParams, now: number, mode: string): TransitousAnswer {
  if (path === '/api/v6/stoptimes') {
    const stopId = query.get('stopId') ?? '';
    const count = Math.min(Math.max(Number(query.get('n') ?? '10') || 10, 1), 50);
    const rail = RAIL_STATIONS.find(entry => entry.station.stopId === stopId);
    const gtt = stopId.startsWith(GTT_PREFIX) && stopById.has(stopId.slice(GTT_PREFIX.length)) ? stopId.slice(GTT_PREFIX.length) : undefined;
    if (mode === 'not-found' || (!rail && !gtt)) return NOT_FOUND;
    const board = rail
      ? { place: placeOf(rail.station), stopTimes: railBoard(rail, now, count, query.get('arriveBy') === 'true'), previousPageCursor: 'EARLIER|0', nextPageCursor: 'LATER|0' }
      : gttBoard(gtt!, now, count);
    return { status: 200, body: mode === 'empty' ? { ...board, stopTimes: [] } : board };
  }
  if (path === '/api/v6/trip') {
    const tripId = query.get('tripId') ?? '';
    const record = mode === 'not-found' ? undefined : trips.get(tripId);
    if (!record) return { status: 404, body: { error: 'trip not found' } };
    return { status: 200, body: { duration: record.leg.duration, startTime: record.leg.startTime, endTime: record.leg.endTime, transfers: 0, legs: [record.leg] } };
  }
  if (path === '/api/v1/geocode') {
    const text = normalize(query.get('text') ?? '').trim();
    return { status: 200, body: mode === 'empty' || !text ? [] : allStops().filter(stop => normalize(stop.name).includes(text)).slice(0, Number(query.get('numResults') ?? '8') || 8) };
  }
  if (path === '/api/v6/map/stops') {
    const [minLat, minLon] = (query.get('min') ?? '').split(',').map(Number); const [maxLat, maxLon] = (query.get('max') ?? '').split(',').map(Number);
    if (![minLat, minLon, maxLat, maxLon].every(value => Number.isFinite(value))) return { status: 400, body: { error: 'bad bounding box' } };
    return { status: 200, body: mode === 'empty' ? [] : allStops().filter(stop => stop.lat >= minLat! && stop.lat <= maxLat! && stop.lon >= minLon! && stop.lon <= maxLon!) };
  }
  return { status: 404, body: { error: 'unknown endpoint' } };
}
