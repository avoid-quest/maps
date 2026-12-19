/**
 * Turns one Overpass export into the app's surveillance extract: mapped cameras, plate readers,
 * speed and red-light enforcement, limited-traffic zones, and police, military and prison sites.
 * The same code builds the copy bundled
 * with the app (scripts/osm-surveillance.ts) and the copy the phone refreshes for itself, so both
 * apply one selection and one allowlist.
 *
 * Selection: every man_made=surveillance node except surveillance=indoor; highway=speed_camera
 * nodes; the devices of enforcement relations for maxspeed and traffic_signals (the signal when a
 * relation names no device); nodes tagged with red-light enforcement; boundary=limited_traffic_zone
 * relations and unattached ways; amenity=police and amenity=prison, landuse=military,
 * military=barracks|office|checkpoint and building=barracks|military as one point each (the centre
 * of an area). Only allowlisted tag values are kept, and mapper names never are.
 * A direction is kept only as mapped degrees or a compass point. Nothing is inferred: a camera
 * without a mapped direction has none, and a zone without a readable access rule has no schedule.
 */
export const BOUNDS: [west: number, south: number, east: number, north: number] = [7.43, 44.941, 7.929, 45.21];
const [west, south, east, north] = BOUNDS;
const box = `(${south},${west},${north},${east})`;
/** The one request behind the extract. It names a fixed rectangle and tags: nothing about a user. */
export const QUERY = `[out:json][timeout:90];(node["man_made"="surveillance"]${box};node["highway"="speed_camera"]${box};node["enforcement"]${box};)->.points;`
  + `relation["type"="enforcement"]${box}->.enf;node(r.enf)->.members;(.points;.members;);out meta;.enf out meta;`
  + `(relation["boundary"="limited_traffic_zone"]${box};way["boundary"="limited_traffic_zone"]${box};);out meta geom;`
  + `(nwr["amenity"~"^(police|prison)$"]${box};nwr["landuse"="military"]${box};nwr["military"~"^(barracks|office|checkpoint)$"]${box};nwr["building"~"^(barracks|military)$"]${box};);out meta center;`;

const CAMERA_TYPES = new Set(['fixed', 'dome', 'panning']);
const MOUNTS = new Set(['wall', 'pole', 'street_lamp', 'building', 'fence', 'ceiling', 'traffic_signals']);
const ZONES = new Set(['traffic', 'police', 'entrance', 'shop', 'street', 'building', 'parking', 'town', 'park', 'area', 'bank', 'intersection', 'public_transport']);
const SCOPES = new Set(['public', 'outdoor', 'traffic', 'private']);
const RED_LIGHT = new Set(['traffic_signals', 'red_light_camera', 'red_light']);
const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const EXEMPT = ['motorcycle', 'bicycle', 'psv', 'disabled', 'emergency'];

type Tags = Record<string, string | undefined>;
type Pair = [number, number];
interface OverpassNode { type: 'node'; id: number; lat: number; lon: number; tags?: Tags; timestamp?: string }
interface OverpassWay { type: 'way'; id: number; tags?: Tags; timestamp?: string; geometry?: { lat: number; lon: number }[]; center?: { lat: number; lon: number } }
interface OverpassRelation {
  type: 'relation'; id: number; tags?: Tags; timestamp?: string; center?: { lat: number; lon: number };
  members: { type: string; ref: number; role: string; geometry?: { lat: number; lon: number }[] }[];
}
export interface OverpassExport {
  osm3s?: { timestamp_osm_base?: string };
  /** Set when the server gave up part-way (a timeout, a memory limit): the elements are then a fragment. */
  remark?: string;
  elements: (OverpassNode | OverpassWay | OverpassRelation)[];
}

export type CameraRow = [id: number, x: number, y: number, plateReader: 0 | 1, type: 'fixed' | 'dome' | 'panning' | null, directions: number[] | null,
  mount: string | null, zone: string | null, scope: string | null, operator: string | null, name: string | null, surveyed: string | null, edited: string | null];
export type EnforcementRow = [id: number, x: number, y: number, kind: 'speed' | 'red', maxspeed: number | null, directions: number[] | null,
  positionUnverified: 0 | 1, surveyed: string | null, edited: string | null];
export interface ZoneRow {
  id: string; name: string; city: string | null; access: string | null; conditional: [string, string] | null; exempt: string[];
  note: string | null; website: string | null; checked: string | null; edited: string | null; outer: Pair[][]; inner: Pair[][];
}
export type SiteKind = 'police' | 'military' | 'prison' | 'detention';
/** A police office, a military area or building, a prison or an immigration detention centre, as one point. */
export type SiteRow = [id: string, x: number, y: number, kind: SiteKind, name: string | null, operator: string | null, edited: string | null];
export interface SurveillancePackage {
  schemaVersion: 1; source: string; license: string; attribution: string; osmBase: string | null; retrievedAt: string;
  /** SHA-256 of the raw export behind the bundled copy. A copy refreshed on the phone has none. */
  inputSha256?: string;
  query: string; bounds: typeof BOUNDS; selection: string;
  counts: { cameras: number; plateReaders: number; speed: number; redLight: number; zones: number; sites?: number };
  cameraFields: string[]; cameras: CameraRow[]; enforcementFields: string[]; enforcement: EnforcementRow[]; zones: ZoneRow[];
  /** Absent in a copy an earlier version of the app refreshed. */
  siteFields?: string[]; sites?: SiteRow[];
}

const micro = (value: number) => Math.round(value * 1e6);
const pick = <T extends string>(value: string | undefined, allowed: Set<string>) => value !== undefined && allowed.has(value) ? value as T : null;
function text(value: unknown, limit: number): string | null {
  return typeof value === 'string' && value.trim() && !/[\u0000-\u001f\u007f-\u009f]/.test(value) ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : null;
}
function day(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const date = value.slice(0, 10);
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}
/** Mapped viewing or travel directions in whole degrees clockwise from north. */
export function directions(value: unknown): number[] | null {
  if (typeof value !== 'string') return null;
  const found: number[] = [];
  for (const part of value.split(';')) {
    const item = part.trim();
    const point = COMPASS.indexOf(item.toUpperCase());
    const degrees = point >= 0 ? point * 22.5 : /^\d{1,3}(\.\d+)?$/.test(item) ? Number(item) : NaN;
    if (Number.isFinite(degrees) && degrees <= 360) found.push(Math.round(degrees) % 360);
  }
  return found.length ? [...new Set(found)] : null;
}
function speed(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{1,3}$/.test(value.trim())) return null;
  const limit = Number(value);
  return limit >= 5 && limit <= 150 ? limit : null;
}
/** `yes @ (Mo-Fr 00:00-07:30)`: who may pass during the stated hours. */
function conditional(value: unknown): [string, string] | null {
  const match = typeof value === 'string' ? /^\s*(yes|permit|no|private|destination)\s*@\s*\((.{1,200})\)\s*$/.exec(value) : null;
  return match ? [match[1]!, match[2]!.replace(/\s+/g, ' ').trim()] : null;
}
/** Joins a relation's member ways into closed rings; an open chain is dropped, never closed by guess. */
export function rings(ways: readonly Pair[][]): Pair[][] {
  const open = ways.filter(way => way.length > 1).map(way => way.slice());
  const closed: Pair[][] = [];
  const same = (a: Pair, b: Pair) => a[0] === b[0] && a[1] === b[1];
  while (open.length) {
    let ring = open.shift()!;
    for (let joined = true; joined && !same(ring[0]!, ring.at(-1)!);) {
      joined = false;
      for (let index = 0; index < open.length; index++) {
        const way = open[index]!;
        if (same(way[0]!, ring.at(-1)!)) ring = ring.concat(way.slice(1));
        else if (same(way.at(-1)!, ring.at(-1)!)) ring = ring.concat(way.slice(0, -1).reverse());
        else if (same(way.at(-1)!, ring[0]!)) ring = way.concat(ring.slice(1));
        else if (same(way[0]!, ring[0]!)) ring = way.slice(1).reverse().concat(ring);
        else continue;
        open.splice(index, 1); joined = true; break;
      }
    }
    if (ring.length >= 4 && same(ring[0]!, ring.at(-1)!)) closed.push(ring);
  }
  return closed;
}

export function build(data: OverpassExport, retrievedAt: string, inputSha256?: string): SurveillancePackage {
  const nodes = new Map<number, OverpassNode>(), relations: OverpassRelation[] = [], ways: OverpassWay[] = [];
  for (const element of data.elements) {
    if (element.type === 'node') nodes.set(element.id, element);
    else if (element.type === 'relation') relations.push(element);
    else if (element.type === 'way') ways.push(element);
  }
  const inside = (node: OverpassNode) => node.lon >= west && node.lon <= east && node.lat >= south && node.lat <= north;
  /** Enforcement devices keyed by node: the strongest fact from the node and its relations. */
  const enforced = new Map<number, { node: OverpassNode; kind: 'speed' | 'red'; limit: number | null }>();
  function enforce(node: OverpassNode | undefined, kind: 'speed' | 'red', limit: number | null) {
    if (!node || !inside(node)) return;
    const current = enforced.get(node.id) ?? { node, kind, limit: null };
    // A speed camera stays one even when it also guards the signal next to it.
    if (kind === 'speed') current.kind = 'speed';
    current.limit ??= limit;
    enforced.set(node.id, current);
  }
  for (const node of nodes.values()) {
    const tags = node.tags ?? {};
    if (tags.highway === 'speed_camera') enforce(node, 'speed', speed(tags.maxspeed));
    else if ((tags.enforcement !== undefined && RED_LIGHT.has(tags.enforcement)) || tags.surveillance === 'red_light') enforce(node, 'red', null);
    else if (tags.enforcement === 'maxspeed') enforce(node, 'speed', speed(tags.maxspeed));
  }
  for (const relation of relations) {
    const tags = relation.tags ?? {};
    if (tags.type !== 'enforcement') continue;
    const kind = tags.enforcement === 'maxspeed' ? 'speed' : tags.enforcement !== undefined && RED_LIGHT.has(tags.enforcement) ? 'red' : null;
    if (!kind) continue;
    const members = (role: string) => relation.members.filter(member => member.type === 'node' && member.role === role).map(member => nodes.get(member.ref));
    const devices = members('device');
    for (const node of devices.length ? devices : kind === 'red' ? members('to') : members('from')) enforce(node, kind, speed(tags.maxspeed));
  }

  const cameras: CameraRow[] = [];
  for (const node of nodes.values()) {
    const tags = node.tags ?? {};
    if (tags.man_made !== 'surveillance' || tags.surveillance === 'indoor' || enforced.has(node.id) || !inside(node)) continue;
    cameras.push([
      node.id, micro(node.lon), micro(node.lat), tags['surveillance:type'] === 'ALPR' ? 1 : 0, pick(tags['camera:type'], CAMERA_TYPES),
      directions(tags['camera:direction'] ?? tags.direction), pick(tags['camera:mount'], MOUNTS), pick(tags['surveillance:zone'], ZONES),
      pick(tags.surveillance, SCOPES), text(tags.operator, 80), text(tags.name, 80),
      day(tags['survey:date']) ?? day(tags.check_date), day(node.timestamp),
    ]);
  }
  cameras.sort((a, b) => a[0] - b[0]);

  const enforcement = [...enforced.values()].sort((a, b) => a.node.id - b.node.id).map(({ node, kind, limit }): EnforcementRow => {
    const tags = node.tags ?? {};
    return [
      node.id, micro(node.lon), micro(node.lat), kind, limit, directions(tags['camera:direction'] ?? tags.direction),
      // Mappers flag devices whose reported position still needs a survey.
      tags.fixme ? 1 : 0, day(tags['survey:date']) ?? day(tags.check_date), day(node.timestamp),
    ];
  });

  const found: { element: OverpassWay | OverpassRelation; id: string; outer: Pair[][]; inner: Pair[][] }[] = [];
  const attached = new Set<number>();
  const boundary = (element: { tags?: Tags }) => element.tags?.boundary === 'limited_traffic_zone';
  const line = (geometry?: { lat: number; lon: number }[]): Pair[] => (geometry ?? []).map(point => [micro(point.lon), micro(point.lat)]);
  for (const relation of relations.filter(boundary)) {
    const members = (role: string) => relation.members.filter(member => member.type === 'way' && (member.role || 'outer') === role);
    for (const member of relation.members) if (member.type === 'way') attached.add(member.ref);
    found.push({ element: relation, id: `relation/${relation.id}`, outer: rings(members('outer').map(member => line(member.geometry))),
      inner: rings(members('inner').map(member => line(member.geometry))) });
  }
  for (const way of ways.filter(boundary)) {
    if (!attached.has(way.id)) found.push({ element: way, id: `way/${way.id}`, outer: rings([line(way.geometry)]), inner: [] });
  }
  const zones = found.filter(zone => zone.outer.length).sort((a, b) => a.id.localeCompare(b.id)).map(({ element, id, outer, inner }): ZoneRow => {
    const tags = element.tags ?? {};
    // "ZTL Torino - Centrale": the only place the municipality is written down.
    const city = /^ZTL (.+?) - /.exec(tags.alt_name ?? '')?.[1] ?? null;
    const key = ['motor_vehicle', 'vehicle'].find(name => tags[name] || tags[`${name}:conditional`]);
    const condition = key ? tags[`${key}:conditional`] : undefined;
    const hours = conditional(condition);
    return {
      id, name: text(tags.name, 80) ?? 'ZTL', city: text(city, 60),
      // A condition the app cannot read leaves the whole rule unknown: the plain value alone would hide it.
      access: key && (condition === undefined || hours) ? text(tags[key], 20) : null, conditional: hours,
      exempt: EXEMPT.filter(name => tags[name] === 'yes'),
      note: text(tags.note, 400), website: /^https:\/\/[^\s]+$/.test(tags.website ?? '') ? tags.website! : null,
      checked: day(tags.check_date), edited: day(element.timestamp), outer, inner,
    };
  });

  // One point per site. A military area stands for the mapped buildings within 150 m of its
  // centre, and a police office mapped as a point and as its building, under one name and within
  // 40 m, is one office. Nothing else is merged: two named barracks side by side stay two.
  const candidates: { row: SiteRow; area: boolean }[] = [];
  for (const element of data.elements) {
    const tags = element.tags ?? {};
    const kind: SiteKind | null = tags.amenity === 'police' ? 'police' : tags.amenity === 'prison' ? tags['prison:for'] === 'migrant' ? 'detention' : 'prison'
      : tags.landuse === 'military' || /^(barracks|office|checkpoint)$/.test(tags.military ?? '') || /^(barracks|military)$/.test(tags.building ?? '') ? 'military' : null;
    const at = element.type === 'node' ? element : element.center;
    if (!kind || !at || !(at.lon >= west && at.lon <= east && at.lat >= south && at.lat <= north)) continue;
    candidates.push({
      row: [`${element.type}/${element.id}`, micro(at.lon), micro(at.lat), kind, text(tags.name ?? tags.official_name, 80), text(tags.operator, 80), day(element.timestamp)],
      area: tags.landuse === 'military',
    });
  }
  candidates.sort((a, b) => Number(b.area) - Number(a.area) || Number(!!b.row[4]) - Number(!!a.row[4]) || (a.row[0] < b.row[0] ? -1 : 1));
  const sites: SiteRow[] = [];
  const apart = (a: SiteRow, b: SiteRow) => Math.hypot((a[1] - b[1]) * Math.cos(a[2] / 1e6 * Math.PI / 180), a[2] - b[2]) * 0.111;
  const areas = new Set(candidates.filter(candidate => candidate.area).map(candidate => candidate.row[0]));
  for (const { row, area } of candidates) {
    const covered = row[3] === 'military' ? !area && sites.some(other => areas.has(other[0]) && apart(other, row) < 150)
      : row[3] === 'police' && !!row[4] && sites.some(other => other[3] === 'police' && other[4] === row[4] && apart(other, row) < 40);
    if (!covered) sites.push(row);
  }
  sites.sort((a, b) => a[0] < b[0] ? -1 : 1);

  return {
    schemaVersion: 1,
    source: 'OpenStreetMap via Overpass API',
    license: 'ODbL-1.0',
    attribution: '\u00a9 OpenStreetMap contributors \u00b7 ODbL',
    osmBase: typeof data.osm3s?.timestamp_osm_base === 'string' ? data.osm3s.timestamp_osm_base : null,
    retrievedAt,
    ...(inputSha256 ? { inputSha256 } : {}),
    query: QUERY,
    bounds: BOUNDS,
    selection: 'Surveillance cameras except indoor ones, plate readers, speed cameras, red-light enforcement devices, limited-traffic zones, and police, military and prison sites as mapped. Incomplete by nature; a missing object is not evidence of absence.',
    counts: {
      cameras: cameras.filter(row => !row[3]).length, plateReaders: cameras.filter(row => row[3]).length,
      speed: enforcement.filter(row => row[3] === 'speed').length, redLight: enforcement.filter(row => row[3] === 'red').length, zones: zones.length,
      sites: sites.length,
    },
    cameraFields: ['id', 'longitude', 'latitude', 'plateReader', 'type', 'directions', 'mount', 'zone', 'scope', 'operator', 'name', 'surveyed', 'edited'],
    cameras,
    enforcementFields: ['id', 'longitude', 'latitude', 'kind', 'maxspeed', 'directions', 'positionUnverified', 'surveyed', 'edited'],
    enforcement,
    zones,
    siteFields: ['id', 'longitude', 'latitude', 'kind', 'name', 'operator', 'edited'],
    sites,
  };
}

/**
 * Whether a freshly built extract may replace the copy in use. The public Overpass instance can
 * answer a busy moment with a partial result that still parses: a count that collapses against
 * the previous copy is treated as that, and the previous copy stays.
 */
export function acceptableUpdate(next: SurveillancePackage, previous: Pick<SurveillancePackage, 'osmBase' | 'cameras' | 'enforcement' | 'zones' | 'sites'>): boolean {
  if (next.schemaVersion !== 1 || next.bounds.join() !== BOUNDS.join()) return false;
  // A mirror that lags behind the copy in use, or states no readable date, is a step back.
  const base = Date.parse(next.osmBase ?? ''), before = Date.parse(previous.osmBase ?? '');
  if (!Number.isFinite(base) || base < before) return false;
  const kept = (now: number, earlier: number) => now >= Math.ceil(earlier * 0.6);
  // The zones are few and each one matters. An edit that leaves an outline open drops that ring in
  // the builder: fewer zones or fewer closed outlines than before is taken for damage, not for news.
  const outlines = (zones: readonly ZoneRow[]) => zones.reduce((sum, zone) => sum + zone.outer.length, 0);
  return kept(next.cameras.length, previous.cameras.length) && kept(next.enforcement.length, previous.enforcement.length)
    && kept(next.sites?.length ?? 0, previous.sites?.length ?? 0)
    && next.zones.length >= previous.zones.length && outlines(next.zones) >= outlines(previous.zones);
}
