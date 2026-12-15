/**
 * Writes a reproducible GNSS trace for the emulator player:
 *   bun tests/android-qa/gps/generate.ts car 1 > /tmp/car-1.json
 * Arguments: mode (car | bicycle | walk), seed (integer, default 1).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateTrace, type RouteFixture, type TraceMode } from './trace';

const [mode = 'car', seed = '1'] = process.argv.slice(2);
if (!['car', 'bicycle', 'walk'].includes(mode) || !/^\d+$/.test(seed)) {
  console.error('usage: generate.ts car|bicycle|walk [seed]');
  process.exit(2);
}
const fixture = JSON.parse(readFileSync(join(import.meta.dirname, 'routes', `${mode}.json`), 'utf8')) as RouteFixture;
process.stdout.write(JSON.stringify(generateTrace(fixture, Number(seed))) + '\n');
console.error(`${mode} seed ${seed}: route ${Math.round(fixture.routes[0]!.distance)} m`);
void (mode as TraceMode);
