#!/usr/bin/env bun
/**
 * Builds src/data/osm-surveillance.json, the copy of the surveillance extract bundled with the
 * app, from one Overpass JSON export retrieved with the QUERY in src/services/surveillance-build.ts.
 * Keep the raw export outside Git: `out meta` includes mapper names, which the builder never copies.
 * The phone refreshes its own copy with the same builder (src/services/data-updates.ts).
 *
 * Usage: bun scripts/osm-surveillance.ts <overpass.json> [retrievedAt YYYY-MM-DD] [--output <file>]
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from '../src/services/surveillance-build';

const args = process.argv.slice(2);
const flag = args.indexOf('--output');
const output = flag >= 0 ? args.splice(flag, 2)[1] : fileURLToPath(new URL('../src/data/osm-surveillance.json', import.meta.url));
const [input, retrievedAt = new Date().toISOString().slice(0, 10)] = args;
if (!input || !output) {
  console.error('usage: bun scripts/osm-surveillance.ts <overpass.json> [YYYY-MM-DD] [--output <file>]');
  process.exit(2);
}
const raw = readFileSync(input);
const result = build(JSON.parse(raw.toString('utf8')), retrievedAt, createHash('sha256').update(raw).digest('hex'));
writeFileSync(output, `${JSON.stringify(result)}\n`);
console.log(JSON.stringify(result.counts));
