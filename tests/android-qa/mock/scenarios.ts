/**
 * Per-provider behaviour. Transport modes (slow, hang, error, rate-limit, malformed) shape the
 * HTTP exchange; the other modes change the data in an otherwise valid answer.
 */
export const PROVIDER_MODES = {
  /** Photon place search. */
  photon: ['normal', 'empty', 'slow', 'hang', 'error', 'rate-limit', 'malformed'],
  /** FOSSGIS OSRM road routes (JavaScript preview on web/tests, native module on Android). */
  osrm: ['normal', 'no-route', 'slow', 'hang', 'error', 'rate-limit', 'malformed'],
  /** MATO GraphQL `plan`. */
  plan: ['normal', 'delayed', 'cancelled', 'missed-connection', 'empty', 'slow', 'hang', 'error', 'graphql-error', 'malformed'],
  /** MATO GraphQL stops, departures, stop and line search (`stop`, `stops`, `stopsByRadius`, `routes`, `route`). */
  stops: ['normal', 'delayed', 'early', 'cancelled', 'no-realtime', 'empty', 'slow', 'hang', 'error', 'graphql-error', 'malformed'],
  /** MATO service alerts (`Stop.alerts`, `Route.alerts`, root `alerts`). */
  alerts: ['none', 'active'],
  /** Transitous rail station boards and the GTT stop fallback. */
  transitous: ['normal', 'empty', 'slow', 'hang', 'error', 'rate-limit', 'not-found', 'malformed'],
  /** Retired GTT GTFS-realtime feeds: always 503, so current boards show their timetable fallback. */
  gtt: ['unavailable'],
} as const;
export type Provider = keyof typeof PROVIDER_MODES;
export type Modes = { [P in Provider]: (typeof PROVIDER_MODES)[P][number] };

export const NORMAL: Modes = { photon: 'normal', osrm: 'normal', plan: 'normal', stops: 'normal', alerts: 'none', transitous: 'normal', gtt: 'unavailable' };

/** Hand-written combinations; every `<provider>-<mode>` pair is also a preset. */
const COMBINED: Record<string, Partial<Modes>> = {
  normal: {},
  'transit-disrupted': { plan: 'cancelled', stops: 'cancelled', alerts: 'active' },
  'slow-network': { photon: 'slow', osrm: 'slow', plan: 'slow', stops: 'slow', transitous: 'slow' },
  'providers-down': { photon: 'error', osrm: 'error', plan: 'error', stops: 'error', transitous: 'error' },
};
export const PRESETS: Record<string, Partial<Modes>> = {
  ...Object.fromEntries((Object.keys(PROVIDER_MODES) as Provider[]).flatMap(provider =>
    PROVIDER_MODES[provider].filter(mode => mode !== NORMAL[provider]).map(mode => [`${provider}-${mode}`, { [provider]: mode }]))),
  ...COMBINED,
};

export interface Scenario { name: string; modes: Modes; slowMs: number; hangMs: number }
export interface ScenarioRequest { name?: unknown; modes?: unknown; slowMs?: unknown; hangMs?: unknown }

/** A preset by name, optionally refined per provider. Unknown names or modes are rejected, never ignored. */
export function resolveScenario(request: ScenarioRequest, defaults: { slowMs: number; hangMs: number }): Scenario {
  const name = typeof request.name === 'string' ? request.name : 'normal';
  const preset = PRESETS[name];
  if (!preset) throw new Error(`Unknown scenario "${name}". GET /__scenarios lists them.`);
  const modes: Modes = { ...NORMAL, ...preset };
  if (request.modes !== undefined) {
    if (!request.modes || typeof request.modes !== 'object') throw new Error('modes must be an object of provider → mode.');
    for (const [provider, mode] of Object.entries(request.modes)) {
      const allowed = PROVIDER_MODES[provider as Provider] as readonly string[] | undefined;
      if (!allowed) throw new Error(`Unknown provider "${provider}".`);
      if (typeof mode !== 'string' || !allowed.includes(mode)) throw new Error(`Provider "${provider}" has no mode "${String(mode)}".`);
      (modes as Record<string, string>)[provider] = mode;
    }
  }
  const duration = (value: unknown, fallback: number) => {
    if (value === undefined) return fallback;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 120_000) throw new Error('slowMs and hangMs must be integers from 0 to 120000.');
    return value;
  };
  return { name, modes, slowMs: duration(request.slowMs, defaults.slowMs), hangMs: duration(request.hangMs, defaults.hangMs) };
}
