import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StopListPackage } from '../../../src/services/stop-list-build';
import type { OverpassExport, SurveillancePackage } from '../../../src/services/surveillance-build';
import type { ZtlFeedPackage } from '../../../src/services/ztl-feed';

/**
 * Stand-ins for the whole-region data sources. Each is rebuilt from the copy bundled with the app,
 * so an on-device refresh passes the app's "counts did not collapse" check, plus one marked test
 * object each (and a database date of today), so a test can see that the refresh happened.
 */
const data = (name: string) => JSON.parse(readFileSync(join(__dirname, '../../../src/data', name), 'utf8')) as unknown;
/** A public point in Piazza Castello, Turin. */
export const TEST_CAMERA = { id: 9_000_000_001, lat: 45.07095, lon: 7.68525, name: 'Telecamera di prova' };
export const TEST_GATE = { id: '999', name: 'Varco di prova', lat: 45.0703, lon: 7.6861 };
/** Turin's parking feed: two measured car parks and one the source reports no count for, measured in the five minutes before now. */
export function parkingFeed(now: number): string {
  const end = Math.floor(now / 300_000) * 300_000;
  const iso = (at: number) => new Date(at).toISOString();
  return `<?xml version="1.0" encoding="utf-8" ?><traffic_data xmlns="https://simone.5t.torino.it/ns/traffic_data.xsd" datatype="misura" source="5T" generation_time="${iso(now)}" start_time="${iso(end - 300_000)}" end_time="${iso(end)}">`
    + '<location_reference><tmc_info tabcd="1" cid="25"/></location_reference>'
    + '<PK_data Name="BODONI" ID="2" status="1" Total="460" Free="12" tendence="1" lat="45.063553" lng="7.683574"/>'
    + '<PK_data Name="BOLZANO" ID="3" status="1" Total="858" Free="480" tendence="-1" lat="45.072478" lng="7.667162"/>'
    + '<PK_data Name="RACCONIGI" ID="17" status="0" Total="100" tendence="1" lat="45.069825" lng="7.646689"/></traffic_data>';
}

/** A stop of another operator than GTT, in the Pellerina park: the bundled list does not have it, a phone's own refresh does. */
export const TEST_STOP = { gtfsId: '4:999001', code: '999001', name: 'COLLAUDO', lat: 45.0865, lon: 7.64 };
const VEHICLE = { metro: 'SUBWAY', tram: 'TRAM', bus: 'BUS', rail: 'RAIL' } as const;

/** MATO's whole stop list: every bundled stop and the test stop. Partial is a cut-short answer of a few stops. */
export function stopList(partial: boolean) {
  const bundled = data('transit-stops.json') as StopListPackage;
  const rows = bundled.stops.map(([gtfsId, code, name, x, y, mode, lines]) => {
    const vehicleMode = mode ? VEHICLE[mode] : null;
    return { gtfsId, code, name, lat: y / 1e6, lon: x / 1e6, vehicleMode, routes: lines.map(shortName => ({ shortName, mode: vehicleMode })) };
  });
  return partial ? rows.slice(0, 40) : [...rows, { ...TEST_STOP, vehicleMode: 'BUS', routes: [{ shortName: 'QA1', mode: 'BUS' }] }];
}

export function overpassExport(now: number, partial: boolean): OverpassExport {
  const bundled = data('osm-surveillance.json') as SurveillancePackage;
  const timestamp = (day: string | null) => `${day ?? '2026-01-01'}T00:00:00Z`;
  const nodes: OverpassExport['elements'] = bundled.cameras.map(([id, x, y, plate, type, directions, mount, zone, scope, operator, name, surveyed, edited]) => ({
    type: 'node', id, lon: x / 1e6, lat: y / 1e6, timestamp: timestamp(edited),
    tags: {
      man_made: 'surveillance', ...(plate ? { 'surveillance:type': 'ALPR' } : {}), ...(type ? { 'camera:type': type } : {}),
      ...(directions ? { 'camera:direction': directions.join(';') } : {}), ...(mount ? { 'camera:mount': mount } : {}),
      ...(zone ? { 'surveillance:zone': zone } : {}), ...(scope ? { surveillance: scope } : {}), ...(operator ? { operator } : {}),
      ...(name ? { name } : {}), ...(surveyed ? { 'survey:date': surveyed } : {}),
    },
  }));
  nodes.push({ type: 'node', id: TEST_CAMERA.id, lon: TEST_CAMERA.lon, lat: TEST_CAMERA.lat, timestamp: timestamp(null), tags: { man_made: 'surveillance', 'camera:type': 'fixed', 'camera:direction': '90', name: TEST_CAMERA.name } });
  for (const [id, x, y, kind, maxspeed, directions, unverified, surveyed, edited] of bundled.enforcement) {
    nodes.push({
      type: 'node', id, lon: x / 1e6, lat: y / 1e6, timestamp: timestamp(edited),
      tags: {
        ...(kind === 'speed' ? { highway: 'speed_camera', ...(maxspeed ? { maxspeed: String(maxspeed) } : {}) } : { enforcement: 'traffic_signals' }),
        ...(directions ? { direction: directions.join(';') } : {}), ...(unverified ? { fixme: 'position' } : {}), ...(surveyed ? { 'survey:date': surveyed } : {}),
      },
    });
  }
  const zones: OverpassExport['elements'] = bundled.zones.map((zone, index) => ({
    type: 'relation', id: Number(zone.id.split('/')[1]), timestamp: timestamp(zone.edited),
    tags: {
      type: 'boundary', boundary: 'limited_traffic_zone', name: zone.name, ...(zone.city ? { alt_name: `ZTL ${zone.city} - ${zone.name.replace(/^ZTL /, '')}` } : {}),
      ...(zone.access ? { motor_vehicle: zone.access } : {}), ...(zone.conditional ? { 'motor_vehicle:conditional': `${zone.conditional[0]} @ (${zone.conditional[1]})` } : {}),
      ...Object.fromEntries(zone.exempt.map(name => [name, 'yes'])), ...(zone.note ? { note: zone.note } : {}), ...(zone.website ? { website: zone.website } : {}),
      ...(zone.checked ? { check_date: zone.checked } : {}),
    },
    members: [...zone.outer.map(ring => ['outer', ring] as const), ...zone.inner.map(ring => ['inner', ring] as const)].map(([role, ring], member) => ({
      type: 'way', ref: 900_000 + index * 100 + member, role, geometry: ring.map(([x, y]) => ({ lon: x / 1e6, lat: y / 1e6 })),
    })),
  }));
  // Sites come back as they were kept: one object each, an area with its centre.
  const sites: OverpassExport['elements'] = (bundled.sites ?? []).map(([id, x, y, kind, name, operator, edited]) => {
    const [type, number] = id.split('/') as ['node' | 'way' | 'relation', string];
    const tags = {
      ...(kind === 'police' ? { amenity: 'police' } : kind === 'military' ? { landuse: 'military' } : { amenity: 'prison', ...(kind === 'detention' ? { 'prison:for': 'migrant' } : {}) }),
      ...(name ? { name } : {}), ...(operator ? { operator } : {}),
    };
    const at = { lon: x / 1e6, lat: y / 1e6 };
    return type === 'node' ? { type, id: Number(number), ...at, timestamp: timestamp(edited), tags }
      : type === 'way' ? { type, id: Number(number), center: at, timestamp: timestamp(edited), tags } : { type, id: Number(number), center: at, timestamp: timestamp(edited), tags, members: [] };
  });
  return {
    osm3s: { timestamp_osm_base: new Date(now).toISOString().replace(/\.\d+Z$/, 'Z') },
    // A query the public instance cuts short still answers 200: a remark, and whatever it had
    // collected. Here that is nearly everything, so only the remark tells it from a whole answer.
    ...(partial ? { remark: 'runtime error: Query timed out in "query" at line 1 after 91 seconds.' } : {}),
    elements: partial ? [...nodes.slice(0, -40), ...zones, ...sites] : [...nodes, ...zones, ...sites],
  };
}

export function accessControlFeed(now: number, partial: boolean): string {
  const bundled = data('ztl-gates.json') as ZtlFeedPackage;
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const day = new Date(now).toISOString().slice(0, 10);
  const zones = bundled.zones.map(zone => {
    const rows = partial ? zone.gates.slice(0, 3) : [...zone.gates, [TEST_GATE.id, TEST_GATE.name, TEST_GATE.lon * 1e6, TEST_GATE.lat * 1e6, 90] as const];
    const gates = rows.map(([id, name, x, y, heading]) => `<gate id="${escape(id)}" name="${escape(name)}" type="" lat="${y / 1e6}" lng="${x / 1e6}" heading="${heading ?? ''}"/>`).join(' ');
    const hours = zone.weekday ? `<weekday start_time="${zone.weekday[0]}:00" end_time="${zone.weekday[1]}:00"/>` : '<weekday/>';
    return `<ztl id="${escape(zone.id)}" name="${escape(zone.name)}"> <polyline/> <gates> ${gates} </gates> <access_policy> <time_policy> <day_of_week/> ${hours} <day_before_holiday/> <holiday/> </time_policy> </access_policy> </ztl>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?> <access_control_info xmlns="https://simone.5t.torino.it/ns/access_control.xsd" generation_time="${day}T10:00:01Z" start_time="2022-01-01T00:00:00Z" end_time="${Number(day.slice(0, 4)) + 1}-12-31T00:00:00Z" > ${zones.join(' ')} </access_control_info>`;
}
