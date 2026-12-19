import type { Coordinate, Place } from '../domain/types';
import { discardStoredPacks, packRevision, readPack } from './data-packs';
import type { SiteKind, SurveillancePackage } from './surveillance-build';
import type { ZtlFeedPackage } from './ztl-feed';

/** A mapped surveillance camera. Every optional field is what a mapper recorded; null is unknown. */
export interface WatchCamera {
  id: number; coordinate: Coordinate; plateReader: boolean;
  type: 'fixed' | 'dome' | 'panning' | null;
  /** Mapped viewing directions in degrees clockwise from north. Never estimated. */
  directions: number[] | null;
  mount: string | null; zone: string | null; scope: string | null; operator: string | null; name: string | null;
  /** Day a mapper reports having checked the object on site. */
  surveyed: string | null;
  /** Day of the object's last OpenStreetMap edit, which may be unrelated to a visit. */
  edited: string | null;
}
export interface EnforcementDevice {
  id: number; coordinate: Coordinate; kind: 'speed' | 'red';
  maxspeed: number | null; directions: number[] | null;
  /** A mapper flagged the position as still to be surveyed. */
  positionUnverified: boolean; surveyed: string | null; edited: string | null;
}
export type Ring = [longitude: number, latitude: number][];
/** A limited-traffic zone as mapped: the access rule is OpenStreetMap's, not the municipality's notice. */
export interface TrafficZone {
  id: string; name: string; city: string | null;
  access: string | null;
  /** `[who may pass, opening_hours text]` from the mapped conditional rule. */
  conditional: [string, string] | null;
  exempt: string[]; note: string | null; website: string | null; checked: string | null; edited: string | null;
  outer: Ring[]; inner: Ring[];
}

/** A police office, a military area or building, a prison or an immigration detention centre, as mapped: one point, the centre of an area. */
export interface WatchSite { id: string; coordinate: Coordinate; kind: SiteKind; name: string | null; operator: string | null; edited: string | null }

type Package = Pick<SurveillancePackage, 'schemaVersion' | 'attribution' | 'osmBase' | 'retrievedAt' | 'bounds' | 'counts' | 'cameras' | 'enforcement' | 'zones' | 'sites'>;
/** A camera gate of a limited-traffic zone, from the municipality's own open feed. */
export interface ZoneGate {
  id: string; name: string; coordinate: Coordinate;
  /** The heading the source records for the gate, in degrees clockwise from north. */
  heading: number | null;
  zone: { id: string; name: string; weekday: [string, string] | null };
}
export interface GateData {
  attribution: string;
  /** When the source says it produced the file and until when it declared it valid. */
  generatedAt: string | null; validUntil: string | null; retrievedAt: string;
  gates: ZoneGate[];
}

export const WATCH_SOURCE = 'OpenStreetMap';
export interface WatchData {
  attribution: string; osmBase: string | null; retrievedAt: string; bounds: Package['bounds']; counts: Package['counts'];
  cameras: WatchCamera[]; enforcement: EnforcementDevice[]; zones: TrafficZone[]; sites: WatchSite[];
}

let cached: { revision: number; data: WatchData } | undefined;
const degrees = (value: number) => value / 1e6;
const ring = (points: [number, number][]): Ring => points.map(([x, y]) => [degrees(x), degrees(y)]);

/**
 * Decodes the extract on first use and again after the phone refreshes it: the layers are optional
 * and start hidden. A refreshed copy that no longer decodes is discarded for the bundled one.
 */
export function watchData(): WatchData {
  if (cached?.revision === packRevision()) return cached.data;
  let data: WatchData;
  try { data = decodeWatch(readPack<Package>('osm-surveillance')); } catch {
    discardStoredPacks(['osm-surveillance']);
    data = decodeWatch(readPack<Package>('osm-surveillance'));
  }
  cached = { revision: packRevision(), data };
  return data;
}

function decodeWatch(data: Package): WatchData {
  if (data.schemaVersion !== 1) throw new Error('Dati di sorveglianza non compatibili.');
  return {
    attribution: data.attribution, osmBase: data.osmBase, retrievedAt: data.retrievedAt, bounds: data.bounds, counts: data.counts,
    cameras: data.cameras.map(([id, x, y, plate, type, directions, mount, zone, scope, operator, name, surveyed, edited]) => ({
      id, coordinate: { longitude: degrees(x), latitude: degrees(y) }, plateReader: plate === 1, type, directions, mount, zone, scope, operator, name, surveyed, edited,
    })),
    enforcement: data.enforcement.map(([id, x, y, kind, maxspeed, directions, unverified, surveyed, edited]) => ({
      id, coordinate: { longitude: degrees(x), latitude: degrees(y) }, kind, maxspeed, directions, positionUnverified: unverified === 1, surveyed, edited,
    })),
    zones: data.zones.map(zone => ({ ...zone, outer: zone.outer.map(ring), inner: zone.inner.map(ring) })),
    // A copy refreshed by an earlier version of the app has no sites.
    sites: (data.sites ?? []).map(([id, x, y, kind, name, operator, edited]) => ({ id, coordinate: { longitude: degrees(x), latitude: degrees(y) }, kind, name, operator, edited })),
  };
}

let gates: { revision: number; data: GateData } | undefined;
function decodeGates(feed: ZtlFeedPackage): GateData {
  if (feed.schemaVersion !== 1) throw new Error('Dati dei varchi non compatibili.');
  return {
    attribution: feed.attribution, generatedAt: feed.generatedAt, validUntil: feed.validUntil, retrievedAt: feed.retrievedAt,
    gates: feed.zones.flatMap(({ gates: rows, ...zone }) => rows.map(([id, name, x, y, heading]) => ({
      id: `${zone.id}/${id}`, name, coordinate: { longitude: degrees(x), latitude: degrees(y) }, heading, zone,
    }))),
  };
}
/** The municipality's camera gates, read and refreshed like the extract above. */
export function gateData(): GateData {
  if (gates?.revision === packRevision()) return gates.data;
  let data: GateData;
  try { data = decodeGates(readPack<ZtlFeedPackage>('ztl-gates')); } catch {
    discardStoredPacks(['ztl-gates']);
    data = decodeGates(readPack<ZtlFeedPackage>('ztl-gates'));
  }
  gates = { revision: packRevision(), data };
  return data;
}
/** The gates the municipality publishes for a mapped zone, matched by name inside Turin. */
export function zoneGates(zone: Pick<TrafficZone, 'name' | 'city'>): ZoneGate[] {
  return zone.city === 'Torino' ? gateData().gates.filter(gate => gate.zone.name === zone.name) : [];
}

export type WatchFeature =
  | { kind: 'camera'; camera: WatchCamera }
  | { kind: 'enforcement'; device: EnforcementDevice }
  | { kind: 'zone'; zone: TrafficZone }
  | { kind: 'gate'; gate: ZoneGate }
  | { kind: 'site'; site: WatchSite };

const WATCH_ID = /^watch:(camera|enforcement|zone|gate|site):(.+)$/;
export const isWatchPlace = (place: Pick<Place, 'id'>) => place.id.startsWith('watch:');

/** The mapped object behind a place opened from a layer, or null after a data update removed it. */
export function watchFeature(id: string): WatchFeature | null {
  const match = WATCH_ID.exec(id);
  if (!match) return null;
  if (match[1] === 'gate') {
    const gate = gateData().gates.find(item => item.id === match[2]);
    return gate ? { kind: 'gate', gate } : null;
  }
  const data = watchData();
  if (match[1] === 'camera') {
    const camera = data.cameras.find(item => String(item.id) === match[2]);
    return camera ? { kind: 'camera', camera } : null;
  }
  if (match[1] === 'enforcement') {
    const device = data.enforcement.find(item => String(item.id) === match[2]);
    return device ? { kind: 'enforcement', device } : null;
  }
  if (match[1] === 'site') {
    const site = data.sites.find(item => item.id === match[2]);
    return site ? { kind: 'site', site } : null;
  }
  const zone = data.zones.find(item => item.id === match[2]);
  return zone ? { kind: 'zone', zone } : null;
}

export function cameraTitle(camera: WatchCamera) {
  return camera.plateReader ? 'Lettore di targhe' : 'Telecamera';
}
export function enforcementTitle(device: EnforcementDevice) {
  if (device.kind === 'red') return 'Controllo al semaforo';
  return device.maxspeed ? `Autovelox · ${device.maxspeed} km/h` : 'Autovelox';
}
export function zoneTitle(zone: Pick<TrafficZone, 'name' | 'city'>) {
  return zone.city ? `${zone.name} · ${zone.city}` : zone.name;
}
export const gateTitle = (gate: ZoneGate) => `Varco ${gate.zone.name} · ${gate.name}`;
export const SITE_KINDS: Record<SiteKind, string> = {
  police: 'Sede delle forze dell’ordine', military: 'Area o edificio militare', prison: 'Carcere', detention: 'Centro di permanenza per i rimpatri (CPR)',
};
export const siteTitle = (site: WatchSite) => site.name ?? SITE_KINDS[site.kind];

/**
 * A layer object as the place the sheet and the map selection already understand. It is never
 * saved, routed to as a business or recorded in history (see `isWatchPlace`).
 */
export function watchPlace(feature: WatchFeature, at?: Coordinate): Place {
  if (feature.kind === 'gate') {
    const { gate } = feature;
    return { id: `watch:gate:${gate.id}`, name: gateTitle(gate), coordinate: gate.coordinate, category: 'ztl_gate', source: 'Città di Torino / 5T', attributions: [gateData().attribution], kind: 'place' };
  }
  const credit = watchData().attribution;
  const base = { source: WATCH_SOURCE, attributions: [credit], kind: 'place' as const };
  if (feature.kind === 'camera') {
    const { camera } = feature;
    return { ...base, id: `watch:camera:${camera.id}`, name: cameraTitle(camera), coordinate: camera.coordinate, category: camera.plateReader ? 'plate_reader' : 'surveillance_camera' };
  }
  if (feature.kind === 'enforcement') {
    const { device } = feature;
    return { ...base, id: `watch:enforcement:${device.id}`, name: enforcementTitle(device), coordinate: device.coordinate, category: device.kind === 'red' ? 'red_light_camera' : 'speed_camera' };
  }
  if (feature.kind === 'site') {
    const { site } = feature;
    return { ...base, id: `watch:site:${site.id}`, name: siteTitle(site), coordinate: site.coordinate, category: site.kind === 'detention' ? 'detention_centre' : site.kind };
  }
  const { zone } = feature;
  const [longitude, latitude] = zone.outer[0]![0]!;
  return { ...base, id: `watch:zone:${zone.id}`, name: zoneTitle(zone), coordinate: at ?? { longitude, latitude }, category: 'limited_traffic_zone' };
}

const CAMERA_TYPES: Record<string, string> = { fixed: 'Fissa', dome: 'Dome, orientabile', panning: 'Brandeggiabile' };
const MOUNTS: Record<string, string> = {
  wall: 'a muro', pole: 'su palo', street_lamp: 'su lampione', building: 'su edificio', fence: 'su recinzione', ceiling: 'a soffitto', traffic_signals: 'su semaforo',
};
const ZONES: Record<string, string> = {
  traffic: 'traffico', police: 'sede di polizia', entrance: 'ingresso', shop: 'negozio', street: 'strada', building: 'edificio', parking: 'parcheggio',
  town: 'area urbana', park: 'parco', area: 'area', bank: 'banca', intersection: 'incrocio', public_transport: 'trasporto pubblico',
};
const SCOPES: Record<string, string> = { public: 'Spazio pubblico', outdoor: 'Esterno', traffic: 'Traffico', private: 'Area privata' };
const COMPASS = ['nord', 'nord-est', 'est', 'sud-est', 'sud', 'sud-ovest', 'ovest', 'nord-ovest'];
const italianDay = (day: string) => day.split('-').reverse().join('/');

export function compassPoint(degreesFromNorth: number) {
  return COMPASS[Math.round(degreesFromNorth / 45) % 8]!;
}

/** What the map knows about a camera, one fact per line. Unknown facts are left out, never guessed. */
export function cameraFacts(camera: WatchCamera): string[] {
  const facts: string[] = [];
  const shape = [camera.type ? CAMERA_TYPES[camera.type] : null, camera.mount ? MOUNTS[camera.mount] : null].filter(Boolean).join(', ');
  if (shape) facts.push(shape);
  if (camera.directions) facts.push(`Rivolta verso ${camera.directions.map(compassPoint).join(' e ')} · portata e ampiezza non note`);
  else if (camera.type !== 'dome' && camera.type !== 'panning') facts.push('Direzione non mappata');
  const watched = [camera.scope ? SCOPES[camera.scope] : null, camera.zone ? ZONES[camera.zone] : null].filter(Boolean).join(' · ');
  if (watched) facts.push(`Riprende: ${watched.charAt(0).toLowerCase()}${watched.slice(1)}`);
  if (camera.name) facts.push(camera.name);
  if (camera.operator) facts.push(`Gestore indicato: ${camera.operator}`);
  return facts;
}

/** When the object was last seen by a mapper, kept apart from an unrelated edit and from the extract. */
export function watchFreshness(item: { surveyed: string | null; edited: string | null }) {
  const lines: string[] = [];
  if (item.surveyed) lines.push(`Verificata sul posto il ${italianDay(item.surveyed)}`);
  else lines.push('Nessuna verifica sul posto registrata');
  if (item.edited) lines.push(`Ultima modifica su OpenStreetMap: ${italianDay(item.edited)}`);
  lines.push(`Dati OpenStreetMap del ${extractDay()}`);
  return lines;
}

/** The day of the OpenStreetMap database the extract was cut from: a fresh download of an old database is still old. */
function extractDay() {
  const watch = watchData();
  return italianDay((watch.osmBase ?? watch.retrievedAt).slice(0, 10));
}

/** The date each refreshable file describes: the OpenStreetMap database it was cut from, and the day the municipality produced its feed ("del 01/04/2024", or "senza data"). */
export function dataDates() {
  const feed = gateData();
  return { extract: extractDay(), gates: feed.generatedAt ? `del ${italianDay(feed.generatedAt)}` : 'senza data' };
}

/** Where the gates come from and how old the source says its file is: a fresh download of an old file is still old. */
export function gateFreshness(data: Pick<GateData, 'generatedAt' | 'validUntil'> = gateData()) {
  const produced = data.generatedAt ? `File prodotto il ${italianDay(data.generatedAt)}` : 'File senza data di produzione';
  const valid = data.validUntil ? `, con validità dichiarata fino al ${italianDay(data.validUntil)}` : '';
  return `Fonte: Città di Torino / 5T, open data (IODL 2.0). ${produced}${valid}: può non essere aggiornato. Valgono i cartelli.`;
}
export const GATE_SOURCE_URL = 'https://www.muoversiatorino.it/it/open-data/';

export const osmObjectUrl = (type: 'node' | 'way' | 'relation', id: number | string) => `https://www.openstreetmap.org/${type}/${id}`;
