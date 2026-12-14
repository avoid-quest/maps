/** Mount the board and its hook with real fixture schedules. Platform views have no layout. */
import assert from 'node:assert/strict';
import { mock } from 'bun:test';
import { act, createElement, useLayoutEffect } from 'react';
import { createEmptyRoot } from '../../app/test-support/empty-root.mjs';
import { composeBoard } from '../../../transit-data/board';
import { GTT_URL, LABELS } from '../../../transit-data/board-model';
import { indexFeed } from '../../../transit-data/realtime';
import { INITIAL_REFRESH_STATE } from '../../../transit-data/refresh-policy';
import { fixturePackage, fixtureReader, rome } from '../../../transit-data/test-support/fixture';

const root = createEmptyRoot();
const now = rome('20261109', '08:00');
const pkg = fixturePackage();
pkg.services[0][3] = pkg.services[2][3] = '20261108';
const limited = fixtureReader(pkg);
const renewed = fixtureReader();
const stop = { id: 'A', code: '101', lines: ['4', '10'], coordinate: { latitude: 45.07, longitude: 7.68 } };
const listeners = new Set();
const requests = [];
const links = [];
const commits = [];
let updates = 0;
let reader = limited;
let status = { meta: reader.meta, refresh: INITIAL_REFRESH_STATE, updateSupported: false, phase: 'ready' };
let frame;
let windowSize = { width: 400, fontScale: 1 };
const empty = () => null;
mock.module('../../../transit-data/runtime', () => ({
  timetableService: {
    subscribe(callback) { listeners.add(callback); return () => listeners.delete(callback); },
    status: () => status,
    check: empty,
  },
}));
mock.module('../../../services/transit', () => ({
  ARRIVALS_REFRESH_MS: 60_000,
  RealtimeUnavailableError: class extends Error {},
  getScheduledBoard(selected, { line }) {
    return composeBoard(reader, selected.id, now, { line, refresh: status.refresh, updatesConfigured: false });
  },
  getStopBoard: (id, { signal }) => new Promise(resolve => requests.push({ signal, resolve })),
  updateSchedulesNow() { updates++; },
  getTransitAlerts: empty,
}));
mock.module('react-native', () => ({
  useWindowDimensions: () => windowSize,
  Platform: { OS: 'android' }, Switch: empty, ActivityIndicator: empty,
  View({ children, accessibilityLabel }) {
    if (accessibilityLabel?.startsWith('Linea ')) frame.rows.push(accessibilityLabel);
    return children;
  },
}));
mock.module('../../../ui', () => ({
  Notice(props) { frame.notices.push(props); return null; },
  EmptyState() { frame.empty = true; return null; },
  Button: empty, Chip: empty, Disclosure: empty, Display: empty, Divider: empty,
  IconButton: empty, Num({ children }) { frame.contents?.push(children); return null; }, SectionHeader: empty, TransitLineBadge: empty,
  switchColors: empty, transitModeFromLineName: empty, useHairlines: () => ({}),
}));
mock.module('../../../ui/Text', () => ({ Text({ accessibilityLiveRegion, children }) {
  if (accessibilityLiveRegion === 'polite') frame.statuses.push(children);
  if (typeof children === 'string') frame.contents?.push(children);
  return null;
} }));
mock.module('../../app/sheet', () => ({ useSheet: () => ({}) }));
mock.module('../../../services/transitous', () => ({ TRANSITOUS_PRIVACY_NOTES: {} }));
mock.module('../../../theme', () => ({ useThemeColors: () => ({}) }));
mock.module('../../map/useDistanceReference', () => ({ useDistanceReference: empty }));
mock.module('../../map/distance-reference', () => ({ detailDistance: empty }));
mock.module('../ProviderBoard', () => ({ ProviderBoardView: empty, TransitousDisclosure: empty }));
const { useStopBoard } = await import('../useStopBoard');
const { StopBoardPanel } = await import('../StopBoardPanel');

function Harness() {
  const state = useStopBoard({ stop, active: true, alerts: false });
  frame = { notices: [], rows: [], statuses: [], empty: false, board: state.board };
  useLayoutEffect(() => {
    if (state.board) commits.push([state.board.schedule.packageHash, state.schedules.meta.packageHash]);
  });
  return createElement(StopBoardPanel, {
    stop, state, now, transitous: { shown: false, consent: { accepted: false } },
    onLink(url) { links.push(url); }, onDirections: empty, selectLine: empty,
  });
}
async function publish(source, updateSupported) {
  await act(async () => {
    reader = source;
    status = { ...status, meta: reader.meta, updateSupported };
    for (const listener of listeners) listener();
  });
}

await act(async () => { root.render(createElement(Harness)); });
assert.equal(requests.length, 1);
const old = frame.board;
assert.equal(old.schedule.coverage, 'partial');
assert.equal(frame.empty, false);
assert.deepEqual(frame.notices.map(n => n.action), ['Verifica su GTT']);
frame.notices[0].onAction();
assert.deepEqual(links, [GTT_URL]);

await publish(limited, true);
assert.equal(requests.length, 1, 'a status callback for the same package keeps the live request');
assert.deepEqual(frame.notices.map(n => n.action), ['Aggiorna orari']);
frame.notices[0].onAction();
assert.equal(updates, 1);
await publish(renewed, true);
assert.equal(requests.length, 2);
assert.equal(requests[0].signal.aborted, true);
assert.equal(frame.notices.length, 0);
assert.ok(frame.rows.some(row => row.startsWith('Linea 4, DELTA')));
assert.deepEqual(frame.statuses, ['Controllo il tempo reale GTT…']);
assert.match(frame.rows[0], /^Linea 4, DELTA, Orari programmati, senza tempo reale · GTT, alle 08:00, alle 08:10$/);
await act(async () => { requests[0].resolve(old); });
assert.equal(frame.board.schedule.packageHash, renewed.meta.packageHash);
assert.equal(frame.notices.length, 0);

await publish(limited, false);
assert.equal(requests[1].signal.aborted, true);
assert.equal(frame.board.schedule.coverage, 'partial');
assert.deepEqual(frame.rows, []);
assert.deepEqual(frame.notices.map(n => n.action), ['Verifica su GTT']);
await act(async () => { root.unmount(); });
assert.equal(listeners.size, 0);
assert.equal(requests[2].signal.aborted, true);
assert.deepEqual(commits.filter(([shown, active]) => shown !== active), [], 'never commit a previous package’s warning or departures after a source switch');

// Inspect complete accessible labels independently of network timing and view layout.
const panel = createEmptyRoot();
async function present(board, time = now, arrivalsError = '') {
  frame = { notices: [], rows: [], statuses: [], contents: [] };
  await act(async () => panel.render(createElement(StopBoardPanel, {
    stop, now: time, state: { board, arrivalsLoading: false, arrivalsError, schedules: status },
    transitous: { shown: false, consent: { accepted: false } }, onLink: empty, onDirections: empty, selectLine: empty,
  })));
}
const offline = await composeBoard(renewed, 'A', now, { refresh: status.refresh, realtime: { error: 'Rete assente.' } });
await present(offline, now, 'Rete assente.');
assert.deepEqual(frame.statuses, ['Tempo reale GTT non disponibile']);
assert.deepEqual(frame.notices.map(notice => notice.text), offline.notices.filter(notice => notice.code !== 'realtime-unavailable').map(notice => notice.text),
  'report unavailability just once and keep the independent schedule warning');
assert.equal(frame.rows[0], 'Linea 4, DELTA, Orari programmati, senza tempo reale · GTT, alle 08:00, alle 08:10');
windowSize = { width: 320, fontScale: 2 };
await present(offline, now, 'Rete assente.');
assert.deepEqual(frame.contents.filter(item => ['08:00', 'DELTA', 'Poi', '08:10'].includes(item)).slice(0, 4), ['08:00', 'DELTA', 'Poi', '08:10'],
  'at large type the direction follows the first time, ahead of later departures');
assert.equal(frame.rows[0], 'Linea 4, DELTA, Orari programmati, senza tempo reale · GTT, alle 08:00, alle 08:10');
windowSize = { width: 400, fontScale: 1 };
await present(offline, now, 'Limite di richieste. Nuovo tentativo tra 50 s.');
assert.deepEqual(frame.statuses, ['Limite di richieste. Nuovo tentativo tra 50 s.']);
const evening = rome('20261109', '22:30');
const metro = await composeBoard(renewed, 'M1', evening, { refresh: status.refresh });
await present(metro, evening);
assert.deepEqual(frame.statuses, [LABELS.metroScheduledOnly]);
assert.match(frame.rows[0], /senza tempo reale · GTT, Domani, alle 08:05/);
const snapshot = indexFeed({
  header: { gtfsRealtimeVersion: '2.0', timestamp: now / 1000 },
  entity: [{ id: '1', tripUpdate: {
    trip: { tripId: 'T1', startDate: '20261109' }, timestamp: now / 1000 - 20,
    stopTimeUpdate: [{ stopSequence: 1, departure: { delay: 300 } }],
  } }],
}, now);
const mixed = await composeBoard(renewed, 'A', now, { refresh: status.refresh, realtime: { snapshot } });
await present(mixed);
assert.deepEqual(frame.statuses, []);
assert.match(frame.rows[0], /Partenza prevista · ritardo 5 min, Tempo reale · GTT · dati delle 07:59, tra 5 minuti/);
assert.match(frame.rows[1], /Programmato, senza tempo reale · GTT, alle 08:10/);
await present(mixed, now + 3 * 60_000, 'Rete assente.');
assert.deepEqual(frame.statuses, ['Aggiornamento GTT non riuscito']);
assert.match(frame.rows[0], /previsione di 3 min fa.*Dati non aggiornati · GTT · dati delle 07:59, alle 08:05/);
assert.doesNotMatch(frame.rows[0], /Tempo reale|tra 2 minuti/);
await act(async () => panel.unmount());
