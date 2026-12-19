import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RouteNotices } from '../../services/route-notices';
import type { EnforcementDevice, TrafficZone, WatchCamera } from '../../services/surveillance';
import { routeNoticeLines } from './route-notice-text';
import { dataDates } from '../../services/surveillance';

const coordinate = { latitude: 45.07, longitude: 7.68 };
const zone: TrafficZone = {
  id: 'relation/1', name: 'ZTL Centrale', city: 'Torino', access: 'permit', conditional: ['yes', 'Mo-Fr 00:00-07:30,10:30-24:00; Sa-Su,PH 00:00-24:00'],
  exempt: [], note: null, website: null, checked: null, edited: null, outer: [], inner: [],
};
const device = (kind: 'speed' | 'red', maxspeed: number | null): EnforcementDevice =>
  ({ id: 1, coordinate, kind, maxspeed, directions: null, positionUnverified: false, surveyed: null, edited: null });
const camera = (plateReader: boolean): WatchCamera =>
  ({ id: 1, coordinate, plateReader, type: null, directions: null, mount: null, zone: null, scope: null, operator: null, name: null, surveyed: null, edited: null });
const gate = (name: string) => ({ gate: { id: `1/${name}`, name, coordinate, heading: 90, zone: { id: '1', name: 'ZTL Centrale', weekday: ['07:30', '10:30'] as [string, string] } }, alongMeters: 0 });
const notices: RouteNotices = {
  zones: [{ zone, startsInside: false, entry: coordinate }], gates: [],
  enforcement: [device('speed', 70), device('speed', 50), device('speed', 50), device('speed', null), device('red', null)].map(item => ({ device: item, alongMeters: 0 })),
  cameras: [camera(false), camera(false), camera(true)].map(item => ({ camera: item, alongMeters: 0 })),
};
const mondayMorning = new Date('2026-12-14T08:00:00+01:00');
const mondayNoon = new Date('2026-12-14T12:00:00+01:00');

test('a driver hears about zones with their current state, enforcement and nearby cameras', () => {
  assert.deepEqual(routeNoticeLines(notices, 'car', mondayMorning), [
    { layer: 'zones', tone: 'caution', text: 'Il percorso entra in ZTL Centrale · Torino. Permesso richiesto ora · fino alle 10:30. Regola da OpenStreetMap: valgono i cartelli.' },
    { layer: 'enforcement', tone: 'info', text: 'Mappati lungo il percorso: 4 autovelox (50, 70 km/h) e 1 controllo al semaforo. Possono riguardare l’altro senso di marcia.' },
    { layer: 'cameras', tone: 'info', text: 'Mappati entro 30 m dal percorso: 2 telecamere e 1 lettore di targhe. Dato incompleto.' },
  ]);
  const [open] = routeNoticeLines({ ...notices, zones: [{ zone, startsInside: true, entry: coordinate }] }, 'car', mondayNoon);
  assert.deepEqual(open, { layer: 'zones', tone: 'info', text: 'Il percorso parte dentro ZTL Centrale · Torino. Accesso libero ora · permesso dalle 07:30. Regola da OpenStreetMap: valgono i cartelli.' });
});

test('walking and cycling report only cameras, and nothing mapped means no line at all', () => {
  for (const mode of ['walk', 'bicycle'] as const) {
    assert.deepEqual(routeNoticeLines(notices, mode, mondayMorning).map(line => line.layer), ['cameras']);
  }
  assert.deepEqual(routeNoticeLines({ zones: [], gates: [], enforcement: [], cameras: [] }, 'car', mondayMorning), []);
  assert.equal(routeNoticeLines({ zones: [], gates: [], enforcement: [{ device: device('red', null), alongMeters: 0 }], cameras: [{ camera: camera(false), alongMeters: 0 }] }, 'car', mondayMorning)
    .map(line => line.text).join(' | '),
  'Mappati lungo il percorso: 1 controllo al semaforo. Possono riguardare l’altro senso di marcia. | Mappati entro 30 m dal percorso: 1 telecamera. Dato incompleto.');
});

test('published camera gates on the line are named with their zone, or on their own when no zone is entered', () => {
  const withGates = { ...notices, gates: [gate('Carlo Alberto'), gate('Plana'), gate('Plana')], enforcement: [], cameras: [] };
  assert.deepEqual(routeNoticeLines(withGates, 'car', mondayMorning).map(line => line.text), [
    `Il percorso entra in ZTL Centrale · Torino. Permesso richiesto ora · fino alle 10:30. Varchi con telecamera entro 20 m (elenco del Comune del ${dataDates().gates}): Carlo Alberto, Plana. Regola da OpenStreetMap: valgono i cartelli.`,
  ]);
  assert.deepEqual(routeNoticeLines({ ...withGates, zones: [] }, 'car', mondayMorning), [{
    layer: 'zones', tone: 'info',
    text: `Il percorso passa entro 20 m da un varco con telecamera di ZTL Centrale · Torino (elenco del Comune del ${dataDates().gates}): Carlo Alberto, Plana. Valgono i cartelli.`,
  }]);
  assert.deepEqual(routeNoticeLines({ ...withGates, zones: [] }, 'bicycle', mondayMorning), [], 'gates concern motor vehicles');
});
