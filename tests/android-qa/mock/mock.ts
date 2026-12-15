import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { GraphQLError, type Field } from './graphql';
import { matoArea, parseMatoRequest, resolveMato } from './mato';
import { parseRoutePath, osrmRoute } from './osrm';
import { photonSearch } from './photon';
import { NORMAL, PRESETS, PROVIDER_MODES, resolveScenario, type Modes, type Scenario, type ScenarioRequest } from './scenarios';
import { transitous } from './transitous';

/**
 * Deterministic stand-ins for the app's online providers, served under `/<provider>/<original path>`
 * exactly as a QA build requests them (src/services/endpoints.ts). Loopback only: an Android
 * emulator reaches it as 10.0.2.2. Control: GET /__state, GET /__scenarios, GET /__requests,
 * POST /__scenario {"name", "modes"?, "slowMs"?, "hangMs"?}, POST /__reset.
 */
export const HOST = '127.0.0.1';
const MATO_PATH = '/routing/v1/routers/mat/index/graphql';
const LOG_LIMIT = 500;
const BODY_LIMIT = 1_000_000;

export interface MockOptions { port?: number; now?: () => number; scenario?: ScenarioRequest; slowMs?: number; hangMs?: number }
export interface RequestLogEntry {
  seq: number; at: string; method: string; provider: string; path: string; query: string;
  /** GraphQL root fields for MATO requests, e.g. ["plan"] or ["stop"]. */
  operations?: string[];
  mode: string; status: number; durationMs: number;
}
export interface MockServer {
  url: string; port: number;
  scenario(): Scenario;
  setScenario(request: ScenarioRequest): Scenario;
  requests(provider?: string): RequestLogEntry[];
  reset(): void;
  close(): Promise<void>;
}

type Reply = { status: number; body: unknown; type?: string; headers?: Record<string, string> };
const json = (status: number, body: unknown): Reply => ({ status, body });
type Upstream = 'photon' | 'osrm' | 'mato' | 'transitous' | 'gtt';
const PROVIDER_PREFIX: Record<string, Upstream> = { photon: 'photon', fossgis: 'osrm', mato: 'mato', transitous: 'transitous', gtt: 'gtt' };

export async function startMockServer(options: MockOptions = {}): Promise<MockServer> {
  const now = options.now ?? Date.now;
  const defaults = { slowMs: options.slowMs ?? 8_000, hangMs: options.hangMs ?? 30_000 };
  let scenario = resolveScenario(options.scenario ?? {}, defaults);
  let log: RequestLogEntry[] = []; let sequence = 0;
  const unknownFields = new Set<string>();
  const sockets = new Set<Socket>(); const timers = new Set<ReturnType<typeof setTimeout>>();
  const sleep = (ms: number) => new Promise<void>(resolve => { const timer = setTimeout(() => { timers.delete(timer); resolve(); }, ms); timers.add(timer); });

  function state() {
    return { scenario: scenario.name, modes: scenario.modes, slowMs: scenario.slowMs, hangMs: scenario.hangMs, now: new Date(now()).toISOString(), requestCount: log.length, requests: log, unknownFields: [...unknownFields].sort() };
  }
  function record(entry: Omit<RequestLogEntry, 'seq' | 'at'>) {
    log.push({ seq: ++sequence, at: new Date(now()).toISOString(), ...entry });
    if (log.length > LOG_LIMIT) log = log.slice(-LOG_LIMIT);
  }
  async function readBody(request: IncomingMessage): Promise<string> {
    let size = 0; const chunks: Buffer[] = [];
    for await (const chunk of request) {
      size += (chunk as Buffer).length;
      if (size > BODY_LIMIT) throw new Error('Request body too large');
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  function send(response: ServerResponse, reply: Reply) {
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
    response.writeHead(reply.status, {
      'Content-Type': reply.type ?? (typeof reply.body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8'),
      'Cache-Control': 'no-store', 'X-Avoid-QA-Scenario': scenario.name, ...reply.headers,
    });
    response.end(text);
  }

  async function control(request: IncomingMessage, url: URL): Promise<Reply> {
    const route = `${request.method} ${url.pathname}`;
    if (route === 'GET /__health') return json(200, { ok: true });
    if (route === 'GET /__state') return json(200, state());
    if (route === 'GET /__scenarios') return json(200, { providers: PROVIDER_MODES, defaults: NORMAL, presets: PRESETS });
    if (route === 'GET /__requests') {
      const provider = url.searchParams.get('provider');
      return json(200, provider ? log.filter(entry => entry.provider === provider) : log);
    }
    if (route === 'POST /__reset') { scenario = resolveScenario({}, defaults); log = []; unknownFields.clear(); return json(200, state()); }
    if (route === 'POST /__scenario') {
      try {
        const body = JSON.parse(await readBody(request) || '{}') as ScenarioRequest;
        scenario = resolveScenario(body, defaults);
        return json(200, state());
      } catch (error) { return json(400, { error: error instanceof Error ? error.message : String(error) }); }
    }
    return json(404, { error: `Unknown control route ${route}` });
  }

  /** The provider's answer before transport modes; `operations` names MATO root fields. */
  async function answer(provider: Upstream, path: string, url: URL, request: IncomingMessage): Promise<{ reply: Reply; mode: string; operations?: string[] }> {
    const modes: Modes = scenario.modes;
    switch (provider) {
      case 'photon': {
        if (path !== '/api' && path !== '/api/') return { reply: json(404, { message: 'Not found' }), mode: modes.photon };
        const limit = Number(url.searchParams.get('limit') ?? '15') || 15;
        const result = photonSearch(url.searchParams.get('q') ?? '', limit);
        return { reply: json(200, modes.photon === 'empty' ? { ...result, features: [] } : result), mode: modes.photon };
      }
      case 'osrm': {
        const route = parseRoutePath(path);
        if (!route) return { reply: json(400, { code: 'InvalidUrl', message: 'URL string malformed close to position 1: "/"' }), mode: modes.osrm };
        // OSRM's HTTP server answers error codes such as NoRoute with 400.
        if (modes.osrm === 'no-route') return { reply: json(400, { code: 'NoRoute', message: 'Impossible route between points', routes: [] }), mode: modes.osrm };
        const geometry = url.searchParams.get('geometries');
        return { reply: json(200, osrmRoute(route.profile, route.from, route.to, geometry === 'polyline6' || geometry === 'polyline' ? geometry : 'geojson')), mode: modes.osrm };
      }
      case 'transitous': {
        const result = transitous(path, url.searchParams, now(), modes.transitous);
        return { reply: json(result.status, result.body), mode: modes.transitous };
      }
      case 'gtt':
        return { reply: { status: 503, body: 'GTT realtime is not served by the QA mock; boards fall back to their timetable.' }, mode: modes.gtt };
      case 'mato': {
        if (path !== MATO_PATH) return { reply: json(404, { message: 'Not found' }), mode: 'normal' };
        if (request.method !== 'POST') return { reply: json(405, { errors: [{ message: 'POST a GraphQL query' }] }), mode: 'normal' };
        let fields: Field[];
        try { fields = parseMatoRequest(JSON.parse(await readBody(request))); } catch (error) {
          return { reply: json(400, { errors: [{ message: error instanceof Error ? error.message : 'Invalid request' }] }), mode: 'normal' };
        }
        const area = matoArea(fields); const mode = modes[area];
        const operations = fields.map(field => field.name);
        if (mode === 'graphql-error') return { reply: json(200, { errors: [{ message: 'Simulated MATO failure (mock scenario)', locations: [{ line: 1, column: 9 }] }], data: null }), mode, operations };
        try { return { reply: json(200, resolveMato(fields, { modes, now: now(), unknownFields })), mode, operations }; } catch (error) {
          if (!(error instanceof GraphQLError)) throw error;
          return { reply: json(200, { errors: [{ message: error.message }], data: null }), mode, operations };
        }
      }
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const started = Date.now();
    const url = new URL(request.url ?? '/', `http://${HOST}`);
    if (url.pathname.startsWith('/__')) { send(response, await control(request, url)); return; }
    const [, prefix = '', ...rest] = url.pathname.split('/');
    const provider = PROVIDER_PREFIX[prefix];
    const path = `/${rest.join('/')}`;
    const entry = { method: request.method ?? 'GET', provider: provider ?? 'unknown', path, query: url.search };
    if (!provider) { send(response, json(404, { error: `Unknown provider prefix /${prefix}` })); record({ ...entry, mode: 'none', status: 404, durationMs: Date.now() - started }); return; }
    const { reply, mode, operations } = await answer(provider, path, url, request);
    const finish = (status: number) => record({ ...entry, ...(operations ? { operations } : {}), mode, status, durationMs: Date.now() - started });
    switch (mode) {
      case 'hang':
        // Hold the connection past the app's request deadline, then drop it without an answer.
        // Destroy the socket itself: ending the response would send an empty 200.
        finish(0); await sleep(scenario.hangMs); request.socket.destroy(); return;
      case 'error':
        finish(500); send(response, { status: 500, body: 'Internal Server Error (mock scenario)' }); return;
      case 'rate-limit':
        finish(429); send(response, { status: 429, body: 'Too Many Requests (mock scenario)', headers: { 'Retry-After': '60' } }); return;
      case 'malformed':
        finish(200); send(response, { status: 200, body: '{"truncated": [', type: 'application/json; charset=utf-8' }); return;
      case 'slow':
        await sleep(scenario.slowMs); break;
    }
    finish(reply.status); send(response, reply);
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(error => {
      if (!response.headersSent) send(response, json(500, { error: error instanceof Error ? error.message : String(error) }));
      else response.destroy();
    });
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port ?? 0, HOST, () => resolve()); });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://${HOST}:${port}`, port,
    scenario: () => scenario,
    setScenario: request => (scenario = resolveScenario(request, defaults)),
    requests: provider => provider ? log.filter(entry => entry.provider === provider) : [...log],
    reset: () => { scenario = resolveScenario({}, defaults); log = []; unknownFields.clear(); },
    close: () => new Promise<void>(resolve => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
