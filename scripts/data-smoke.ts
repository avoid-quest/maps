/** Opt-in live smoke test. Sends the documented public Docks Dora/Porta Susa coordinates. */
import { searchPlaces } from '../src/services/search';
import { planRoute } from '../src/services/routing';
import { fetchStopBoard } from '../src/services/mato-transit';
import { stopsAround } from '../src/services/stop-list';
import { TURIN_CENTER } from '../src/services/geo';
async function main() {
  const search = await searchPlaces('Docks Dora', { center: TURIN_CENTER });
  console.log('Search', { count: search.places.length, sources: [...new Set(search.places.map(p => p.source))], warnings: search.warnings });
  for (const mode of ['walk', 'bicycle', 'car', 'transit'] as const) {
    try {
      const to = mode === 'transit' ? { latitude: 45.0729, longitude: 7.6664 } : { latitude: 45.090592, longitude: 7.684977 };
      const route = await planRoute({ from: TURIN_CENTER, to, mode });
      console.log('Route', { mode, distance: route.distanceMeters, duration: route.durationSeconds, points: route.geometry.length, legs: route.legs.map(l => ({ mode: l.mode, line: l.line, live: l.realTime })) });
    } catch (error) { console.log('Route error', mode, String(error)); process.exitCode = 1; }
  }
  const stops = stopsAround(TURIN_CENTER, 1500, 3);
  for (const stop of stops) {
    const board = await fetchStopBoard(stop.id);
    console.log('Board', { stop: stop.name, code: stop.code, rows: board.departures.length, states: board.departures.map(row => row.state), alerts: board.alerts.length });
  }
}
void main().catch(error => { console.error(String(error)); process.exitCode = 1; });
