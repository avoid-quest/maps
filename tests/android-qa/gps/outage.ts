/**
 * A GPS outage that starts while the car waits at one stop and ends while it waits at the next:
 *   bun tests/android-qa/gps/outage.ts car 1 > /tmp/car-outage.json
 * Clean fixes (the trace's ground truth, 4 m accuracy) until three seconds into a stop, then 40 s
 * without fixes while the car drives on, then fixes again two seconds into the next stop, standing
 * still, and the rest of the drive. Guidance must recover on the route within a few fixes.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateTrace, type RouteFixture, type Trace } from './trace';

export const OUTAGE_SECONDS = 40;

export function stationaryOutage(trace: Trace): Trace {
  const clean = trace.fixes.map(fix => ({ ...fix, latitude: fix.truth.latitude, longitude: fix.truth.longitude,
    speed: fix.truth.speed, course: fix.truth.course, accuracy: 4, tags: undefined }));
  const stops: { from: number; to: number; along: number }[] = [];
  for (const fix of clean) {
    const last = stops.at(-1);
    if (fix.truth.speed !== 0) continue;
    if (last && fix.t - last.to <= 1) last.to = fix.t;
    else stops.push({ from: fix.t, to: fix.t, along: fix.truth.along });
  }
  // Two stops at least 100 m apart that the car can link within the outage.
  const pair = stops.slice(1).findIndex((stop, k) => {
    const first = stops[k]!;
    return first.from > 0 && stop.along - first.along > 100 && stop.from - (first.from + 3) <= OUTAGE_SECONDS + 10 && stop.to - stop.from >= 6;
  });
  if (pair < 0) throw new Error('No pair of stops for a stationary outage in this trace');
  const first = stops[pair]!; const second = stops[pair + 1]!;
  const lost = first.from + 3;
  const resumed = second.from + 2;
  const shift = resumed - (lost + OUTAGE_SECONDS);
  const fixes = [
    ...clean.filter(fix => fix.t <= lost),
    ...clean.filter(fix => fix.t >= resumed).map(fix => ({ ...fix, t: fix.t - shift })),
  ];
  return { ...trace, fixes, gaps: [{ from: lost + 1, to: lost + OUTAGE_SECONDS, kind: 'tunnel' }] };
}

if (import.meta.main) {
  const [mode = 'car', seed = '1'] = process.argv.slice(2);
  const fixture = JSON.parse(readFileSync(join(import.meta.dirname, 'routes', `${mode}.json`), 'utf8')) as RouteFixture;
  process.stdout.write(JSON.stringify(stationaryOutage(generateTrace(fixture, Number(seed), { tunnel: false, dropouts: false }))) + '\n');
}
