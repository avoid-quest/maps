/**
 * QA provider mock. Usage: bun tests/android-qa/mock/server.ts [--port 8787] [--scenario normal] [--slow-ms 8000] [--hang-ms 30000]
 * Listens on 127.0.0.1 only; an Android emulator reaches it as http://10.0.2.2:<port>.
 */
import { parseArgs } from 'node:util';
import { startMockServer } from './mock';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '8787' },
    scenario: { type: 'string', default: 'normal' },
    'slow-ms': { type: 'string' },
    'hang-ms': { type: 'string' },
  },
  strict: true,
});
const integer = (name: string, value: string | undefined) => {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new Error(`--${name} must be a non-negative integer`);
  return Number(value);
};
const port = integer('port', values.port)!;
if (port > 65_535) throw new Error('--port must be at most 65535');

const server = await startMockServer({ port, scenario: { name: values.scenario }, slowMs: integer('slow-ms', values['slow-ms']), hangMs: integer('hang-ms', values['hang-ms']) });
console.log(`QA provider mock on ${server.url} (scenario "${server.scenario().name}"); emulator base http://10.0.2.2:${server.port}`);
console.log(`Switch scenario: curl -X POST ${server.url}/__scenario -d '{"name":"stops-delayed"}'`);
const stop = () => { void server.close().then(() => process.exit(0)); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
