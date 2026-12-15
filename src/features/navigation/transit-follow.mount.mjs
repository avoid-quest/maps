/** Mount the real follow panel. Native progress and layout have separate JVM and emulator checks. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement } from 'react';
import { createEmptyRoot } from '../app/test-support/empty-root.mjs';

const text = [];
const actions = new Map();
const calls = [];
const notices = [];
const labels = [];
const noop = () => null;
const View = ({ children }) => children ?? null;
const words = children => Array.isArray(children) ? children.map(words).join('') :
  typeof children === 'object' && children ? words(children.props.children) : String(children ?? '');
const Text = ({ children, accessibilityLabel }) => {
  text.push(words(children));
  if (accessibilityLabel) labels.push(accessibilityLabel);
  return null;
};
const Button = ({ children, disabled, onPress }) => { if (!disabled) actions.set(words(children), onPress); return null; };
const Notice = ({ text: message, action, onAction }) => {
  notices.push({ message, action });
  text.push(message);
  if (action) actions.set(action, onAction);
  return null;
};
mock.module('react-native', () => ({
  View, ScrollView: View, ActivityIndicator: noop, Linking: {}, StyleSheet: { hairlineWidth: 1 },
  useWindowDimensions: () => ({ width: 360, height: 640, fontScale: 1 }),
}));
mock.module('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) }));
mock.module('../app/feedback', () => ({ useFeedback: () => ({ openLink: noop }) }));
mock.module('../../theme', () => ({ useThemeColors: () => ({}) }));
mock.module('../../ui', () => ({
  Text, Num: Text, Display: Text, Notice, Button, Icon: noop, IconButton: noop, TransitLineBadge: noop,
  transitModeFromLineName: noop, useHairlines: () => ({}),
}));
mock.module('../../ui/PressableSurface', () => ({ PressableSurface: View }));
const { TransitFollowPanel } = await import('./TransitFollowPanel');
const start = Date.parse('2026-12-14T06:51:00Z');
const minute = value => start + value * 60_000;
const leg = (id, mode, from, to, departure, arrival, distanceMeters, line) => ({
  id, mode, from, to, distanceMeters, line, transitLeg: mode !== 'walk', timingStatus: 'scheduled',
  departureAt: minute(departure), arrivalAt: minute(arrival), durationSeconds: (arrival - departure) * 60,
  geometry: [{ latitude: 45.03, longitude: 7.65 }, { latitude: 45.031, longitude: 7.65 }],
});
const legs = [
  { ...leg('bus', 'bus', 'BIGLIERI', 'STAZIONE LINGOTTO', 0, 10, 2000, '18'), tripId: 'mato:gtt:bus', serviceDate: '20261214' },
  leg('change', 'walk', 'STAZIONE LINGOTTO', 'TORINO LINGOTTO', 10, 10.8, 86),
  leg('train', 'rail', 'TORINO LINGOTTO', 'Venaria Reale Reggia', 14, 35, 10000, 'SFM'),
  leg('last', 'walk', 'Venaria Reale Reggia', 'Destinazione', 35, 44, 935),
];
const plan = { mode: 'transit', fetchedAt: start, arrivalAt: minute(44), legs };
const root = createEmptyRoot();
async function render(phase, legIndex, confirmation, now, busy = null, row = null, overrides = {}) {
  Date.now = () => minute(now);
  const transit = { phase, legIndex, confirmation, legCount: legs.length, fetchedAt: start,
    journeyArrivalAt: plan.arrivalAt, nextBoardingAt: phase === 'board' ? legs[legIndex].departureAt : legIndex < 3 ? legs[2].departureAt : undefined };
  const snapshot = { sessionId: 'trip', mode: 'transit', status: 'navigating', manualTransit: true, transit, instruction: 'Istruzione', ...overrides };
  text.length = 0;
  notices.length = 0;
  labels.length = 0;
  actions.clear();
  await act(async () => root.render(createElement(TransitFollowPanel, {
    state: { snapshot, transitPlan: plan, busy }, destination: 'Reggia di Venaria',
    follow: { leg: phase === 'board' ? legs[legIndex] : legs[2], stop: row ? { code: '52' } : null,
      board: { loading: false, error: '', board: row ? { departures: [row], patterns: [], alerts: [], fetchedAt: start } : null } },
    onConfirm: action => calls.push(action), onReplan: () => calls.push('replan'),
  })));
  return text.slice(0, text.indexOf('Il tuo viaggio'));
}
try {
  const stale = await render('alight', 0, 'alight', 9, null, null, {
    manualTransit: false, locationUsable: true, notificationGranted: true, distanceToManeuverMeters: 15,
    location: { timestamp: minute(9), receivedAt: minute(9) - 3_001 }, instruction: 'Fermata vicina. Scendi a STAZIONE LINGOTTO.',
  });
  assert.ok(stale.includes('Discesa · STAZIONE LINGOTTO'));
  assert.ok(stale.includes('Fermata di discesa'));
  assert.ok(text.includes('Discesa a STAZIONE LINGOTTO'));
  assert.ok(stale.some(label => label.includes('conferma ogni passaggio manualmente')));
  assert.ok(labels.some(label => label.includes('Discesa prevista a STAZIONE LINGOTTO')));
  assert.doesNotMatch([...text, ...labels].join('\n'), /vicina|scendi|15 m in linea d’aria/i);
  assert.ok(actions.has('Sono sceso'));
  const ride = await render('ride', 0, 'alight', 9);
  assert.ok(ride.includes('Coincidenza'));
  assert.ok(ride.includes('Nel piano · 4 min per il cambio · 86 m a piedi'));
  actions.get('Sono sceso')();
  const transfer = await render('transfer', 1, 'walk-complete', 10);
  assert.ok(transfer.includes('A piedi · meno di 1 min · 86 m'));
  assert.match(transfer.find(label => label.startsWith('Traccia indicativa')), /segnaletica/);
  assert.ok(transfer.some(label => label.includes('Binario non indicato')));
  assert.ok(transfer.includes('Orario programmato'));
  assert.ok(transfer.includes('Partenze della fermata non disponibili per questa tratta'));
  assert.ok(!transfer.some(label => label.includes('4 min per il cambio')));
  actions.get('Sono alla fermata')();
  const missed = await render('board', 2, 'board', 16);
  assert.ok(missed.some(label => label.includes('partenza è passato')));
  const replan = 'Termina e scegli la partenza';
  actions.get(replan)();
  assert.deepEqual(calls, ['alight', 'walk-complete', 'replan']);
  await render('board', 2, 'board', 16, 'stop');
  assert.equal(actions.has(replan), false);
  // A fresh cancellation must supersede the generic waiting instruction, including for TalkBack.
  const cancelled = await render('board', 0, 'board', 0, null, {
    id: 'cancelled', tripId: 'gtt:bus', serviceDate: '20261214', line: '18', pattern: 'gtt:18U:0:01',
    scheduledAt: start, expectedAt: start, state: 'cancelled',
  });
  assert.ok(notices.some(item => item.message.includes('Corsa cancellata') && item.action === replan));
  assert.ok(!cancelled.includes('Attendi alla fermata'));
  assert.ok(!cancelled.includes('Istruzione'));
  assert.ok(labels.some(label => label.includes('Linea 18') && label.includes('Corsa cancellata')));
  assert.ok(!labels.includes('Istruzione'));
  assert.ok(cancelled.some(label => label.includes('MATO · aggiornato alle')));
  assert.ok(actions.has('Sono a bordo'));
  const last = await render('walk', 3, 'walk-complete', 35);
  assert.ok(last.includes('Reggia di Venaria'));
  assert.ok(last.includes('A piedi · 9 min · 935 m'));
  assert.ok(actions.has('Sono arrivato'));
} finally {
  await act(async () => root.unmount());
}
