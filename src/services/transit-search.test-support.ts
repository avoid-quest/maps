import areaCastello from '../../tests/fixtures/mato/area-castello.json';
import areaPortaNuova from '../../tests/fixtures/mato/area-porta-nuova.json';
import route4 from '../../tests/fixtures/mato/route-4U.json';
import type { Coordinate, Stop } from '../domain/types';
import { parseAreaStops, parseLineStops, type LineStops } from './mato-transit';
import { parseTransitQuery, resolveTransitSearch, transitLookups, type TransitSearch } from './transit-search';

/** Recorded MATO answers around Piazza Castello and Porta Nuova, standing in for live lookups. */
export const fixtureStops: Stop[] = [...parseAreaStops(areaCastello.data as never), ...parseAreaStops(areaPortaNuova.data as never)]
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

/** What the search hook would show once MATO had answered from these recordings. */
export function fixtureSearch(query: string, center: Coordinate = centre): TransitSearch {
  const intent = parseTransitQuery(query);
  const wanted = transitLookups(intent);
  const code = wanted.code === undefined ? undefined
    : wanted.code === '4' ? stop4 : fixtureStops.find(stop => stop.id === `gtt:${wanted.code}`) ?? null;
  const line = wanted.line === undefined ? undefined : wanted.line === '4' ? line4 : wanted.line.toUpperCase() === 'M1' ? lineM1 : null;
  return resolveTransitSearch(intent, { code, line, area: wanted.area ? fixtureStops : [] }, center);
}
