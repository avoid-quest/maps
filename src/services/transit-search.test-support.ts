import areaCastello from '../../tests/fixtures/mato/area-castello.json';
import areaPortaNuova from '../../tests/fixtures/mato/area-porta-nuova.json';
import route4 from '../../tests/fixtures/mato/route-4U.json';
import type { Coordinate, Stop } from '../domain/types';
import { parseLineStops, parseStop, type LineStops } from './mato-transit';
import { parseTransitQuery, resolveTransitSearch, transitLookups, type TransitSearch } from './transit-search';

/** The listable stops of a recorded MATO answer around a point, nearest by walk first, each once. */
export function recordedStops(area: { data: { stopsByRadius: { edges: { node: { distance: number; stop: unknown } }[] } } }): Stop[] {
  const nearest = new Map<string, Stop & { distanceMeters: number }>();
  for (const { node } of area.data.stopsByRadius.edges) {
    const stop = parseStop(node.stop);
    if (!stop || !stop.code || !stop.lines.length || stop.mode === 'rail') continue;
    const known = nearest.get(stop.id);
    if (!known || node.distance < known.distanceMeters) nearest.set(stop.id, { ...stop, distanceMeters: node.distance });
  }
  return [...nearest.values()].sort((a, b) => a.distanceMeters - b.distanceMeters);
}
/** Recorded MATO stops around Piazza Castello and Porta Nuova, standing in for the list on the device. */
export const fixtureStops: Stop[] = [...recordedStops(areaCastello), ...recordedStops(areaPortaNuova)]
  .filter((stop, index, all) => all.findIndex(other => other.id === stop.id) === index);
export const line4: LineStops = parseLineStops(route4.data as never);
/** A synthetic stop 4, as GTT publishes one, for the line/code ambiguity. */
export const stop4: Stop = { id: 'gtt:4', code: '4', name: 'BRUNELLESCHI', coordinate: { latitude: 45.0731, longitude: 7.6312 }, lines: ['36'], mode: 'bus' };
const metroStation = (code: string, name: string, latitude: number, longitude: number): Stop =>
  ({ id: `gtt:${code}`, code, name: `METRO ${name}`, coordinate: { latitude, longitude }, lines: ['M1'], mode: 'metro' });
/** A shortened M1 with its published directions, for metro searches. */
export const lineM1: LineStops = {
  id: 'gtt:METROU', name: 'M1', mode: 'metro', stops: [
    metroStation('8221', 'PORTA SUSA', 45.07258, 7.66555), metroStation('8224', 'PORTA NUOVA', 45.06138, 7.67877),
    metroStation('8225', 'MARCONI', 45.05713, 7.67693), metroStation('8220', 'XVIII DICEMBRE', 45.07548, 7.67182),
  ].map(stop => ({ stop, directions: [{ direction: 0, headsign: 'METRO FERMI' }, { direction: 1, headsign: 'METRO BENGASI' }] })),
};
export const centre: Coordinate = { latitude: 45.0703, longitude: 7.6869 };

/** What the search hook would show from these recordings. */
export function fixtureSearch(query: string, center: Coordinate = centre): TransitSearch {
  const intent = parseTransitQuery(query);
  const wanted = transitLookups(intent);
  const code = wanted.code === undefined ? undefined
    : wanted.code === '4' ? stop4 : fixtureStops.find(stop => stop.id === `gtt:${wanted.code}`) ?? null;
  const line = wanted.line === undefined ? undefined : wanted.line === '4' ? line4 : wanted.line.toUpperCase() === 'M1' ? lineM1 : null;
  // Metro stations are in the list on the device like any stop.
  const listed = [...fixtureStops, ...lineM1.stops.map(item => item.stop).filter(stop => !fixtureStops.some(other => other.id === stop.id))];
  return resolveTransitSearch(intent, { code, line, area: wanted.area ? listed : [] }, center);
}
