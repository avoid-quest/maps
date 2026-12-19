import type { TravelMode } from '../../domain/types';
import { CAMERA_REACH_METERS, type RouteNotices } from '../../services/route-notices';
import { zoneTitle } from '../../services/surveillance';
import { zoneState, zoneStatusLine } from '../../services/traffic-zones';

export interface RouteNoticeLine {
  /** Which optional map layer shows what the line talks about. */
  layer: 'zones' | 'enforcement' | 'cameras';
  /** A zone that asks for a permit right now is the only line raised to a caution. */
  tone: 'caution' | 'info';
  text: string;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * What to say under a planned road route. Zones and enforcement are a driver's business; mapped
 * cameras are counted for every way of travelling. Each line says "mappat*": the extract is
 * incomplete, so nothing here promises a route free of cameras or checks.
 */
export function routeNoticeLines(notices: RouteNotices, mode: Exclude<TravelMode, 'transit'>, at: Date): RouteNoticeLine[] {
  const lines: RouteNoticeLine[] = [];
  if (mode === 'car') {
    const through = (name: string, city: string | null) => city === 'Torino' ? [...new Set(notices.gates.filter(item => item.gate.zone.name === name).map(item => item.gate.name))] : [];
    const named = new Set<string>();
    for (const { zone, startsInside } of notices.zones) {
      const gates = through(zone.name, zone.city);
      if (gates.length) named.add(zone.name);
      lines.push({
        layer: 'zones', tone: zoneState(zone, at) === 'restricted' ? 'caution' : 'info',
        text: `Il percorso ${startsInside ? 'parte dentro' : 'entra in'} ${zoneTitle(zone)}. ${zoneStatusLine(zone, at)}.${gates.length ? ` Varchi con telecamera sul percorso: ${gates.join(', ')}.` : ''} Regola da OpenStreetMap: valgono i cartelli.`,
      });
    }
    // A gate on the line with no mapped zone entered: the route skirts the outline or the zone is not mapped.
    for (const name of new Set(notices.gates.map(item => item.gate.zone.name))) {
      if (named.has(name)) continue;
      const { zone } = notices.gates.find(item => item.gate.zone.name === name)!.gate;
      lines.push({
        layer: 'zones', tone: 'info',
        text: `Il percorso passa da un varco con telecamera di ${zoneTitle({ name, city: 'Torino' })}: ${through(name, 'Torino').join(', ')}.${zone.weekday ? ` Controllo indicato nei giorni feriali ${zone.weekday[0]}–${zone.weekday[1]}.` : ''} Valgono i cartelli.`,
      });
    }
    const speed = notices.enforcement.filter(item => item.device.kind === 'speed');
    const red = notices.enforcement.length - speed.length;
    if (notices.enforcement.length) {
      const limits = [...new Set(speed.flatMap(item => item.device.maxspeed ?? []))].sort((a, b) => a - b);
      const parts = [
        speed.length ? `${plural(speed.length, 'autovelox', 'autovelox')}${limits.length ? ` (${limits.join(', ')} km/h)` : ''}` : '',
        red ? plural(red, 'controllo al semaforo', 'controlli al semaforo') : '',
      ].filter(Boolean);
      lines.push({ layer: 'enforcement', tone: 'info', text: `Mappati lungo il percorso: ${parts.join(' e ')}. Possono riguardare l’altro senso di marcia.` });
    }
  }
  if (notices.cameras.length) {
    const readers = notices.cameras.filter(item => item.camera.plateReader).length;
    const cameras = notices.cameras.length - readers;
    const parts = [cameras ? plural(cameras, 'telecamera', 'telecamere') : '', readers ? plural(readers, 'lettore di targhe', 'lettori di targhe') : ''].filter(Boolean);
    lines.push({ layer: 'cameras', tone: 'info', text: `Mappati entro ${CAMERA_REACH_METERS} m dal percorso: ${parts.join(' e ')}. Dato incompleto.` });
  }
  return lines;
}
