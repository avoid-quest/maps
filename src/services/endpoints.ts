import { buildQaEndpoint } from './endpoint-config';

/**
 * Origins of the online providers the app queries. Release builds use exactly these. A QA build
 * (AVOID_MAPS_QA_ENDPOINT at build time, see tests/android-qa) replaces each origin with
 * `<base>/<provider>` and keeps every request path, so a local mock serves the same URLs.
 * Map tiles stay on OpenFreeMap. The Android road-routing module reads the same base from its
 * manifest and appends `/fossgis` (RoadRequestCoordinator.kt).
 */
export const PROVIDER_ORIGINS = {
  photon: 'https://photon.komoot.io',
  fossgis: 'https://routing.openstreetmap.de',
  mato: 'https://mapi.5t.torino.it',
  transitous: 'https://api.transitous.org',
  /**
   * Whole-region data refreshes (src/services/data-updates.ts): one fixed request, the same for every user.
   * A public Overpass instance for Europe that is free for apps identifying themselves; the main
   * instance (overpass-api.de) asks apps that only read OpenStreetMap data not to use it.
   */
  overpass: 'https://ovp.dresel.systems',
  torino5t: 'https://opendata.5t.torino.it',
} as const;
export type EndpointProvider = keyof typeof PROVIDER_ORIGINS;
export type Endpoints = Record<EndpointProvider, string>;

/** MATO's Digitransit GraphQL endpoint: journeys, stops, departures, lines and alerts. */
export const MATO_GRAPHQL_PATH = '/routing/v1/routers/mat/index/graphql';

const ORIGIN = /^https?:\/\/[^/?#\s@]+$/;
/** The production origins, or every provider under one QA origin such as `http://10.0.2.2:8787`. */
export function resolveEndpoints(qaBase?: string): Endpoints {
  if (qaBase === undefined) return { ...PROVIDER_ORIGINS };
  const base = qaBase.replace(/\/+$/, '');
  if (!ORIGIN.test(base)) throw new Error('QA endpoint must be an http(s) origin without a path.');
  return Object.fromEntries(Object.keys(PROVIDER_ORIGINS).map(provider => [provider, `${base}/${provider}`])) as Endpoints;
}

let active = resolveEndpoints(buildQaEndpoint);
export function providerUrl(provider: EndpointProvider, path: string): string { return active[provider] + path; }
export const matoGraphqlUrl = () => providerUrl('mato', MATO_GRAPHQL_PATH);

/** Host tests only: route every provider to a local mock, then restore the previous origins. */
export function overrideEndpoints(qaBase: string | undefined): () => void {
  const previous = active;
  active = resolveEndpoints(qaBase);
  return () => { active = previous; };
}
