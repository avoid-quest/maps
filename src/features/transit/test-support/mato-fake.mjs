/** A small MATO GraphQL stand-in for mounted transit tests: answers by query name, records every request. */
export const SERVICE_DAY = Date.parse('2026-11-08T23:00:00Z') / 1000;

/** One stop's board in MATO's shape. `departures` take epoch ms; each line and headsign is one pattern. */
export function boardAnswer({ id, code, name, lat = 45.07, lon = 7.68, routes, departures = [], alerts = [], routeAlerts = {}, unreadable = false }) {
  const patterns = new Map();
  for (const item of departures) {
    const key = `${item.line}:${item.headsign}`;
    if (!patterns.has(key)) patterns.set(key, { pattern: { code: `gtt:${item.line}U:0:${patterns.size}`, route: { shortName: item.line, mode: routes[item.line] ?? 'BUS' } }, stoptimes: [] });
    const seconds = Math.round(item.at / 1000) - SERVICE_DAY;
    patterns.get(key).stoptimes.push({
      scheduledDeparture: item.scheduled !== undefined ? Math.round(item.scheduled / 1000) - SERVICE_DAY : seconds, realtimeDeparture: seconds,
      realtime: !!item.realtime, realtimeState: item.state ?? (item.realtime ? 'UPDATED' : 'SCHEDULED'),
      serviceDay: SERVICE_DAY, headsign: item.headsign, trip: { gtfsId: item.trip ?? `gtt:${item.line}-${item.at}U` },
    });
  }
  return { data: { stop: {
    gtfsId: id, code, name, lat, lon, vehicleMode: 'BUS', alerts,
    routes: Object.entries(routes).map(([shortName, mode]) => ({ shortName, mode, color: null, textColor: null, agency: { name: 'GTT Servizio Urbano' }, alerts: routeAlerts[shortName] ?? [] })),
    stoptimesForPatterns: [...patterns.values(), ...(unreadable
      ? [{ pattern: { code: 'gtt:99U:0:9', route: { shortName: '99', mode: 'BUS' } }, stoptimes: [{ serviceDay: 'unreadable', trip: {} }] }] : [])],
  } } };
}

/**
 * Replace fetch. `answer(name, variables)` returns a JSON body, an Error to fail the request, or
 * undefined to leave it pending until `release` is called.
 */
export function installMato(answer) {
  const requests = [];
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
    const body = JSON.parse(options.body);
    const name = /^query (\w+)/.exec(body.query)?.[1];
    const request = { url: String(url), name, variables: body.variables, signal: options.signal,
      release: value => value instanceof Error ? reject(value) : resolve(new Response(JSON.stringify(value))) };
    options.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    requests.push(request);
    const value = answer(name, body.variables);
    if (value !== undefined) request.release(value);
  });
  return requests;
}

/** Let React effects, the MATO queue spacing and debounce timers run. */
export const settle = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));
