import { diagnostics, type DiagnosticProvider, type DiagnosticInput } from './diagnostics';
import { decodeUtf8 } from './utf8';

export const USER_AGENT = 'AvoidMaps/0.1 (https://github.com/avoid-quest/maps)';
/** The request never reached the provider (as opposed to a timeout or a provider error). */
export const OFFLINE_MESSAGE = 'Connessione non disponibile. Controlla la rete e riprova.';
export const isOffline = (error: unknown) => error instanceof ServiceError && error.message === OFFLINE_MESSAGE;
export class ServiceError extends Error {
  /** `status` is the HTTP status when the provider answered with an error response. */
  constructor(message: string, public readonly kind: 'network' | 'unavailable' | 'rate-limit' | 'invalid' = 'network', public readonly status?: number) { super(message); this.name = 'ServiceError'; }
}
/** Parse provider data; record an allowlisted service failure and rethrow if parsing fails. */
export function parseServiceData<T>(provider: DiagnosticProvider, parse: () => T): T {
  try { return parse(); } catch (error) {
    diagnostics.record({ type: 'service', state: error instanceof ServiceError ? error.kind : 'invalid', provider });
    throw error;
  }
}
export function checkAbort(signal?: AbortSignal) { if (signal?.aborted) { const error = new Error('Request cancelled'); error.name = 'AbortError'; throw error; } }
export function wait(ms: number, signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(Object.assign(new Error('Request cancelled'), { name: 'AbortError' })); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, Math.max(0, ms));
    signal?.addEventListener('abort', abort, { once: true });
  });
}
type QueueOptions = {
  now?: () => number;
  wait?: typeof wait;
  /** A typing interaction can ask the user to retry instead of queuing an obsolete query. */
  rejectDuringBackoff?: boolean;
};
/** Serialize provider requests and impose start-to-start spacing, including failures. */
export function requestQueue(intervalMs: number, { now = () => performance.now(), wait: delay = wait, rejectDuringBackoff }: QueueOptions = {}) {
  let tail: Promise<unknown> = Promise.resolve(); let nextAt = 0; let blockedUntil = 0;
  return <T>(request: () => Promise<T>, signal?: AbortSignal): Promise<T> => {
    const task = tail.catch(() => undefined).then(async () => {
      checkAbort(signal);
      if (rejectDuringBackoff) {
        const remaining = Math.ceil((blockedUntil - now()) / 1000);
        if (remaining > 0) throw new ServiceError(`Limite di richieste raggiunto. Riprova tra ${remaining} s.`, 'rate-limit', 429);
      }
      // Timers can wake early. Monotonic deadlines also survive wall-clock corrections.
      const deadline = Math.max(nextAt, blockedUntil);
      for (let remaining = deadline - now(); remaining > 0; remaining = deadline - now()) {
        await delay(remaining, signal);
        checkAbort(signal);
      }
      nextAt = now() + intervalMs;
      try { return await request(); } catch (error) {
        if (error instanceof ServiceError && error.kind === 'rate-limit') blockedUntil = now() + 60_000;
        throw error;
      }
    });
    tail = task; return task;
  };
}
/** Generous per-provider body caps enforced before parsing: stop list ~3.8 MB, Overpass ~0.5 MB, 5T feeds a few KB. */
export const MAX_RESPONSE_BYTES: Record<DiagnosticProvider, number> = {
  photon: 512 * 1024,
  fossgis: 2 * 1024 * 1024,
  mato: 2 * 1024 * 1024,
  'mato-stops': 1 * 1024 * 1024,
  'mato-stop-list': 16 * 1024 * 1024,
  transitous: 1 * 1024 * 1024,
  overpass: 4 * 1024 * 1024,
  other: 256 * 1024,
};

const responseTooLarge = () => new ServiceError('Il servizio ha restituito una risposta troppo grande.', 'invalid');

async function readBoundedBody(response: Response, maxBytes: number, controller: AbortController): Promise<ArrayBuffer> {
  const declared = response.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared.trim());
    if (Number.isFinite(length) && length > maxBytes) {
      controller.abort();
      void response.body?.cancel().catch(() => undefined);
      throw responseTooLarge();
    }
  }
  const reader = response.body?.getReader?.();
  if (!reader) {
    const body = await response.arrayBuffer();
    if (body.byteLength > maxBytes) throw responseTooLarge();
    return body;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      controller.abort();
      void reader.cancel().catch(() => undefined);
      throw responseTooLarge();
    }
    chunks.push(value);
  }
  reader.releaseLock();
  if (!chunks.length) return new ArrayBuffer(0);
  if (chunks.length === 1 && chunks[0]!.buffer instanceof ArrayBuffer
    && chunks[0]!.byteOffset === 0 && chunks[0]!.byteLength === chunks[0]!.buffer.byteLength) {
    return chunks[0]!.buffer;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength; }
  return merged.buffer;
}

/** Resolve only after the complete body arrives, so the request deadline covers JSON and protobuf alike. */
export async function fetchResponse(url: string, options: RequestInit = {}, provider: DiagnosticProvider = 'other'): Promise<Response> {
  checkAbort(options.signal ?? undefined);
  const started = Date.now();
  let httpStatus: number | undefined;
  let state: Extract<DiagnosticInput, { type: 'request' }>['state'] = 'ok';
  const controller = new AbortController(); let timedOut = false;
  let rejectAbort!: (error: Error) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
  const cancel = () => {
    controller.abort();
    // Some fetch implementations do not reject a pending body read when aborted.
    rejectAbort(Object.assign(new Error('Request cancelled'), { name: 'AbortError' }));
  };
  options.signal?.addEventListener('abort', cancel, { once: true });
  // Interactive name lookups have immediate local results and a stop board refreshes on its own.
  // Leave time for a slow mobile link without holding them to a route planning deadline.
  // The weekly extract is one large answer from a shared public server that may queue the query first;
  // the weekly stop list is a few megabytes on what may be a slow mobile link.
  const timer = setTimeout(() => { timedOut = true; cancel(); }, provider === 'photon' ? 6_000 : provider === 'mato-stops' ? 10_000 : provider === 'overpass' ? 95_000 : provider === 'mato-stop-list' ? 60_000 : 18_000);
  try {
    return await Promise.race([aborted, (async () => {
      // No provider needs cookies: 'omit' makes React Native use OkHttp's NO_COOKIES jar (never sent or stored).
      const response = await fetch(url, { ...options, credentials: 'omit', signal: controller.signal, headers: { 'User-Agent': USER_AGENT, ...options.headers } });
      httpStatus = response.status;
      if (response.status === 429) throw new ServiceError('Il servizio ha limitato le richieste. Riprova tra un minuto.', 'rate-limit', 429);
      if (!response.ok) throw new ServiceError(`Servizio temporaneamente non disponibile (HTTP ${response.status}).`, 'unavailable', response.status);
      const body = response.status === 204 || response.status === 205
        ? null : await readBoundedBody(response, MAX_RESPONSE_BYTES[provider], controller);
      return new Response(body, {
        status: response.status, statusText: response.statusText, headers: response.headers,
      });
    })()]);
  } catch (error) {
    if (options.signal?.aborted) { state = 'cancelled'; checkAbort(options.signal); }
    if (error instanceof ServiceError) { state = error.kind; throw error; }
    state = timedOut ? 'timeout' : 'network';
    throw new ServiceError(timedOut ? 'Il servizio non ha risposto in tempo. Riprova.' : OFFLINE_MESSAGE);
  } finally {
    clearTimeout(timer); options.signal?.removeEventListener('abort', cancel);
    diagnostics.record({ type: 'request', state, provider, durationMs: Date.now() - started, httpStatus });
  }
}
export async function fetchJSON<T>(url: string, options?: RequestInit, provider: DiagnosticProvider = 'other'): Promise<T> {
  const response = await fetchResponse(url, options, provider);
  // Decode UTF-8 explicitly: React Native's Response.json() reads buffered bodies as Latin-1.
  try { return JSON.parse(decodeUtf8(await response.arrayBuffer())) as T; } catch {
    diagnostics.record({ type: 'service', state: 'invalid', provider });
    throw new ServiceError('Il servizio ha restituito dati non validi.', 'invalid');
  }
}
