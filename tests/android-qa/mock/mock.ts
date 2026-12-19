import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { GraphQLError, type Field } from './graphql';
import { matoArea, parseMatoRequest, resolveMato } from './mato';
import { parseRoutePath, osrmRoute } from './osrm';
import { recordedRoute } from '../gps/recorded-routes';
import { accessControlFeed, overpassExport, parkingFeed } from './datasets';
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
  /** GraphQL variables of a MATO request (stop IDs, the rounded area centre), for request assertions. */
  variables?: Record<string, unknown>;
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
type Upstream = 'photon' | 'osrm' | 'mato' | 'transitous' | 'overpass' | 'torino5t';
const PROVIDER_PREFIX: Record<string, Upstream> = { photon: 'photon', fossgis: 'osrm', mato: 'mato', transitous: 'transitous', overpass: 'overpass', torino5t: 'torino5t' };

export async function startMockServer(options: MockOptions = {}): Promise<MockServer> {
  const now = options.now ?? Date.now;
  const defaults = { slowMs: options.slowMs ?? 8_000, hangMs: options.hangMs ?? 30_000 };
  let scenario = resolveScenario(options.scenario ?? {}, defaults);
  let log: RequestLogEntry[] = []; let sequence = 0;
  const unknownFields = new Set<string>();
  const sockets = new Set<Socket>(); const timers = new Set<ReturnType<typeof setTimeout>>();
  const sleep = (ms: number) => new Promise<void>(resolve => { const timer = setTimeout(() => { timers.delete(timer); resolve(); }, ms); timers.add(timer); });

  function state() {
    return { scenario: scenario.name, modes: scenario.modes, slowMs: scenario.slowMs, hangMs: scenario.hangMs, keepAliveMs: scenario.keepAliveMs, now: new Date(now()).toISOString(), requestCount: log.length, requests: log, unknownFields: [...unknownFields].sort() };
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
  /** Server-side idle close for kept-alive connections (`keepAliveMs`), restarted by each request. */
  const idle = new Map<Socket, ReturnType<typeof setTimeout>>();
  function holdIdle(socket: Socket) {
    clearTimeout(idle.get(socket));
    idle.delete(socket);
  }
  function closeWhenIdle(socket: Socket, ms: number) {
    holdIdle(socket);
    const timer = setTimeout(() => { idle.delete(socket); socket.destroy(); }, ms);
    idle.set(socket, timer);
  }
  function send(response: ServerResponse, reply: Reply) {
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body);
    const keepAliveMs = scenario.keepAliveMs;
    response.writeHead(reply.status, {
      'Content-Type': reply.type ?? (typeof reply.body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8'),
      'Cache-Control': 'no-store', 'X-Avoid-QA-Scenario': scenario.name,
      // Closing after each answer means no client ever reuses a socket the server has dropped.
      Connection: keepAliveMs > 0 ? 'keep-alive' : 'close', ...reply.headers,
    });
    const socket = response.socket;
    response.end(text, () => {
      if (!socket) return;
      if (keepAliveMs > 0) closeWhenIdle(socket, keepAliveMs);
      else socket.end();
    });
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
  async function answer(provider: Upstream, path: string, url: URL, request: IncomingMessage): Promise<{ reply: Reply; mode: string; operations?: string[]; variables?: Record<string, unknown> }> {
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
        const format = geometry === 'polyline6' || geometry === 'polyline' ? geometry : 'geojson';
        // GPS replays (tests/android-qa/gps) get the recorded public route their trace follows.
        return { reply: json(200, recordedRoute(route.profile, route.from, route.to, format) ?? osrmRoute(route.profile, route.from, route.to, format)), mode: modes.osrm };
      }
      case 'transitous': {
        const result = transitous(path, url.searchParams, now(), modes.transitous);
        return { reply: json(result.status, result.body), mode: modes.transitous };
      }
      case 'overpass': {
        if (path !== '/api/interpreter') return { reply: json(404, { message: 'Not found' }), mode: modes.datasets };
        if (request.method !== 'POST') return { reply: json(405, { message: 'POST the query as data=' }), mode: modes.datasets };
        // The query is fixed: answer it only when the app sends one, as the public instance would.
        if (!new URLSearchParams(await readBody(request)).get('data')?.includes('man_made')) return { reply: json(400, { message: 'Missing query' }), mode: modes.datasets };
        return { reply: json(200, overpassExport(now(), modes.datasets === 'partial')), mode: modes.datasets };
      }
      case 'torino5t': {
        if (path === '/get_pk') return { reply: { status: 200, body: parkingFeed(now()), type: 'application/xml' }, mode: modes.datasets };
        if (path !== '/get_access_control') return { reply: json(404, { message: 'Not found' }), mode: modes.datasets };
        return { reply: { status: 200, body: accessControlFeed(now(), modes.datasets === 'partial'), type: 'application/xml' }, mode: modes.datasets };
      }
      case 'mato': {
        if (path !== MATO_PATH) return { reply: json(404, { message: 'Not found' }), mode: 'normal' };
        if (request.method !== 'POST') return { reply: json(405, { errors: [{ message: 'POST a GraphQL query' }] }), mode: 'normal' };
        let fields: Field[]; let variables: Record<string, unknown> | undefined;
        try {
          const body = JSON.parse(await readBody(request)) as { variables?: unknown };
          if (body && typeof body.variables === 'object' && body.variables !== null) variables = body.variables as Record<string, unknown>;
          fields = parseMatoRequest(body);
        } catch (error) {
          return { reply: json(400, { errors: [{ message: error instanceof Error ? error.message : 'Invalid request' }] }), mode: 'normal' };
        }
        const area = matoArea(fields); const mode = modes[area];
        const operations = fields.map(field => field.name);
        if (mode === 'graphql-error') return { reply: json(200, { errors: [{ message: 'Simulated MATO failure (mock scenario)', locations: [{ line: 1, column: 9 }] }], data: null }), mode, operations, variables };
        try { return { reply: json(200, resolveMato(fields, { modes, now: now(), unknownFields })), mode, operations, variables }; } catch (error) {
          if (!(error instanceof GraphQLError)) throw error;
          return { reply: json(200, { errors: [{ message: error.message }], data: null }), mode, operations, variables };
        }
      }
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const started = Date.now();
    holdIdle(request.socket);
    const url = new URL(request.url ?? '/', `http://${HOST}`);
    if (url.pathname.startsWith('/__')) { send(response, await control(request, url)); return; }
    const [, prefix = '', ...rest] = url.pathname.split('/');
    const provider = PROVIDER_PREFIX[prefix];
    const path = `/${rest.join('/')}`;
    const entry = { method: request.method ?? 'GET', provider: provider ?? 'unknown', path, query: url.search };
    if (!provider) { send(response, json(404, { error: `Unknown provider prefix /${prefix}` })); record({ ...entry, mode: 'none', status: 404, durationMs: Date.now() - started }); return; }
    const { reply, mode, operations, variables } = await answer(provider, path, url, request);
    const finish = (status: number) => record({ ...entry, ...(operations ? { operations } : {}), ...(variables ? { variables } : {}), mode, status, durationMs: Date.now() - started });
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
      for (const timer of idle.values()) clearTimeout(timer);
      idle.clear();
      for (const socket of sockets) socket.destroy();
      server.close(() => resolve());
    }),
  };
}
