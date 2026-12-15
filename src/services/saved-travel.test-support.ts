import type { RouteLeg, Stop } from '../domain/types';
import { parseRoadRoute } from './routing';
import type { SavedJourneyInput } from './saved-travel';

export const fetchedAt = Date.parse('2026-10-11T12:00:00Z');
export const departureAt = Date.parse('2026-10-12T07:00:00Z');
export const from = { latitude: 45.07545, longitude: 7.63915 };
export const to = { latitude: 45.09606, longitude: 7.65752 };
export const stopA: Stop = { id: 'gtt:10', code: '10', name: 'RUBIANA', coordinate: from, lines: ['36', 'W01'] };
export const stopB: Stop = { id: 'gtt:100', code: '100', name: 'TOSCANA', coordinate: to, lines: ['2'] };
export function journey(id = 'selected-alternative'): SavedJourneyInput {
  const statuses = ['prediction', 'cancelled', 'unknown', 'scheduled'] as const;
  const legs: RouteLeg[] = statuses.map((timingStatus, index) => ({
    id: `leg-${index}`, mode: 'bus', line: '36', headsign: 'Direzione pubblica',
    from: stopA.name, to: stopB.name,
    fromStop: { id: 'mato:gtt:10', code: '10', name: stopA.name, coordinate: from, platformCode: '2' },
    toStop: { id: 'mato:gtt:100', code: '100', name: stopB.name, coordinate: to },
    tripId: `mato:trip-${index}`, serviceDate: '20261012',
    transitLeg: true, interlineWithPreviousLeg: false, timingStatus, realTime: timingStatus === 'prediction',
    durationSeconds: 600, distanceMeters: 1000, departureAt: departureAt + index * 600_000, arrivalAt: departureAt + (index + 1) * 600_000,
    geometry: [from, to], steps: [],
  }));
  return {
    query: { from, to, mode: 'transit', transitTime: { kind: 'now' } }, originLabel: 'Punto sulla mappa', destinationLabel: 'Fermata pubblica',
    plan: {
      id, mode: 'transit', distanceMeters: 4000, durationSeconds: 2400, departureAt, arrivalAt: departureAt + 2400_000,
      walkingDurationSeconds: 0, walkingDistanceMeters: 0, waitingDurationSeconds: 0, transferCount: 3,
      geometry: [from, to], legs, source: 'MATO / 5T', warnings: ['Corsa cancellata; verifica prima di viaggiare.'], fetchedAt,
    },
  };
}
export function routedRoad(size: number, mode: 'car' | 'bicycle' | 'walk' = 'car'): SavedJourneyInput {
  const coordinates = Array.from({ length: size }, (_, i): [number, number] =>
    [+(7.651234 + i * 0.000079).toFixed(6), +(45.065432 + i * 0.000012).toFixed(6)]);
  const plan = parseRoadRoute({ code: 'Ok', routes: [{
    duration: 1.75 * size, distance: 6.4 * size, geometry: { coordinates },
    legs: [{ steps: [{ name: 'Via Roma', distance: 10, maneuver: { type: 'turn', modifier: 'right', location: coordinates[1]! } }] }],
  }] }, mode, fetchedAt);
  return {
    query: { from: plan.geometry[0]!, to: plan.geometry.at(-1)!, mode, transitTime: { kind: 'now' } },
    originLabel: 'Partenza', destinationLabel: 'Arrivo', plan,
  };
}
