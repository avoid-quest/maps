#!/usr/bin/env bun
/**
 * Builds src/data/ztl-gates.json, the bundled copy of Turin's open access-control feed
 * (https://opendata.5t.torino.it/get_access_control, IODL 2.0), from a saved download.
 * The phone refreshes its own copy with the same reader (src/services/data-updates.ts).
 *
 * Usage: bun scripts/ztl-feed.ts <access_control.xml> [retrievedAt YYYY-MM-DD] [--output <file>]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseAccessControl } from '../src/services/ztl-feed';

const args = process.argv.slice(2);
const flag = args.indexOf('--output');
const output = flag >= 0 ? args.splice(flag, 2)[1] : fileURLToPath(new URL('../src/data/ztl-gates.json', import.meta.url));
const [input, retrievedAt = new Date().toISOString().slice(0, 10)] = args;
if (!input || !output) {
  console.error('usage: bun scripts/ztl-feed.ts <access_control.xml> [YYYY-MM-DD] [--output <file>]');
  process.exit(2);
}
const result = parseAccessControl(readFileSync(input, 'utf8'), retrievedAt);
writeFileSync(output, `${JSON.stringify(result)}\n`);
console.log(JSON.stringify({ zones: result.zones.length, gates: result.zones.reduce((sum, zone) => sum + zone.gates.length, 0), generatedAt: result.generatedAt, validUntil: result.validUntil }));
