#!/usr/bin/env bun
/**
 * Builds src/data/transit-stops.json, the bundled copy of MATO's stop list, from a saved answer to
 * the whole-list request (docs/research/online-services.md gives the command). Only GTT's feed is
 * bundled, under GTT's licence; the phone refreshes its own copy with the same reader and keeps
 * every operator MATO lists (src/services/data-updates.ts).
 *
 * Usage: bun scripts/transit-stops.ts <stops.json> [retrievedAt YYYY-MM-DD] [--output <file>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildStopList } from '../src/services/stop-list-build';

const args = process.argv.slice(2);
const flag = args.indexOf('--output');
const output = flag >= 0 ? args.splice(flag, 2)[1] : fileURLToPath(new URL('../src/data/transit-stops.json', import.meta.url));
const [input, retrievedAt = new Date().toISOString().slice(0, 10)] = args;
if (!input || !output) {
  console.error('usage: bun scripts/transit-stops.ts <stops.json> [YYYY-MM-DD] [--output <file>]');
  process.exit(2);
}
const result = buildStopList((JSON.parse(readFileSync(input, 'utf8')) as { data?: unknown }).data, retrievedAt, ['gtt']);
writeFileSync(output, `${JSON.stringify(result)}\n`);
console.log(JSON.stringify({ stops: result.stops.length, retrievedAt: result.retrievedAt }));
