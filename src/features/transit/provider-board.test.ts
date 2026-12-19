import test from 'node:test';
import assert from 'node:assert/strict';
import type { TransitBoardRow } from '../../domain/types';
import { boardModeBadge, providerBoardStale, providerBoardStatus, providerRowView } from './provider-board';

const T = Date.parse('2026-11-02T11:00:00Z');
const min = (value: number) => T + value * 60_000;
function row(extra: Partial<TransitBoardRow> = {}): TransitBoardRow {
  return {
    id: 'r', provider: 'transitous', upstream: { operator: 'TRENITALIA', dataset: 'it_trenitalia.gtfs.zip' }, event: 'departure', mode: 'rail-suburban',
    line: 'SFM2', tripNumber: '26442', headsign: 'Chivasso', stop: { id: 'it-trenitalia_00222', name: 'TORINO PORTA SUSA' },
    scheduledAt: min(10), timeBasis: 'scheduled', realtimeState: 'scheduled', tripCancelled: false, retrievedAt: T, ...extra,
  };
}

test('declared realtime is labelled without a source update and with its delay, never as live', () => {
  const view = providerRowView(row({ realtimeState: 'declared-realtime-no-source-time', timeBasis: 'predicted', predictedAt: min(14), providerTimeAt: min(14), platform: { current: '5', changed: false } }));
  assert.equal(view.time, '12:14');
  assert.equal(view.scheduled, '12:10');
  assert.equal(view.status, 'Partenza · ritardo 4 min · Dichiarato in tempo reale · aggiornamento origine non disponibile');
  assert.equal(view.tone, 'declared');
  assert.equal(view.platform, 'Binario 5');
  assert.equal(view.line, 'SFM2 26442');
  assert.equal(view.mode, 'rail');
  const onTime = providerRowView(row({ realtimeState: 'declared-realtime-no-source-time', predictedAt: min(10) }));
  assert.equal(onTime.scheduled, undefined);
  assert.match(onTime.status, /^Partenza · in orario · Dichiarato/);
});

test('scheduled, unknown and cancelled rows keep their written state and timetable time', () => {
  assert.equal(providerRowView(row()).status, 'Orario programmato · nessun dato in tempo reale');
  assert.equal(providerRowView(row()).tone, 'scheduled');
  const unknown = providerRowView(row({ realtimeState: 'unknown', timeBasis: 'inconsistent', providerTimeAt: min(12) }));
  assert.equal(unknown.time, '12:10');
  assert.equal(unknown.tone, 'caution');
  assert.equal(unknown.status, 'Dati in tempo reale incoerenti · orario non confermato');
  assert.equal(providerRowView(row({ realtimeState: 'unknown', timeBasis: 'unknown' })).status, 'Stato in tempo reale non determinabile · orario non confermato');
  const cancelled = providerRowView(row({ realtimeState: 'cancelled', tripCancelled: true }));
  assert.equal(cancelled.status, 'Corsa cancellata');
  assert.equal(cancelled.tone, 'disruption');
  assert.match(cancelled.accessibilityLabel, /cancellato/);
  assert.equal(providerRowView(row({ realtimeState: 'cancelled', tripCancelled: false })).status, 'Fermata soppressa per questa corsa');
});

test('platforms: a changed track names the timetable one; a published track is shown as supplied', () => {
  assert.equal(providerRowView(row({ platform: { scheduled: '3', current: '7', changed: true } })).platform, 'Binario 7 · cambiato da 3');
  assert.equal(providerRowView(row({ platform: { scheduled: '3', changed: false } })).platform, 'Binario 3');
  assert.equal(providerRowView(row()).platform, undefined);
  assert.equal(providerRowView(row({ displayName: 'FR 9541', line: undefined })).line, 'FR 9541');
  assert.equal(providerRowView(row({ line: undefined, tripNumber: undefined, headsign: undefined, destination: 'Milano Centrale' })).headsign, 'Milano Centrale');
  assert.deepEqual(['bus', 'coach', 'tram', 'metro', 'rail-high-speed', 'ferry'].map(mode => boardModeBadge(mode as TransitBoardRow['mode'])), ['bus', 'bus', 'tram', 'metro', 'rail', undefined]);
});

test('a retained board ages on the visible time, including early or delayed trains, with tomorrow shown at midnight', async () => {
  const { upcomingProviderRows } = await import('./provider-board');
  const delayed = row({ id: 'later', scheduledAt: min(-5), predictedAt: min(3), realtimeState: 'declared-realtime-no-source-time' });
  const early = row({ id: 'early', scheduledAt: min(3), predictedAt: min(-1), realtimeState: 'declared-realtime-no-source-time' });
  const inconsistent = row({ id: 'unknown', scheduledAt: min(-1), providerTimeAt: min(2), realtimeState: 'unknown', timeBasis: 'inconsistent' });
  assert.deepEqual(upcomingProviderRows([delayed, early, inconsistent], T).map(item => item.id), ['later']);
  assert.deepEqual(upcomingProviderRows([delayed], min(4)), []);
  const midnight = Date.parse('2026-11-02T23:00:00Z');
  const next = providerRowView(row({ scheduledAt: midnight + 60_000 }), midnight - 60_000);
  assert.equal(next.day, 'Domani');
  assert.match(next.accessibilityLabel, /Domani, alle 00:01/);
});

test('board status marks old boards, clocks moved backwards and boards from an earlier day', () => {
  const fresh = providerBoardStatus({ retrievedAt: T }, T + 60_000);
  assert.deepEqual([fresh.text, fresh.caution], ['Fonte online: Transitous · consultato alle 12:00', false]);
  assert.equal(providerBoardStale({ retrievedAt: T }, T + 120_000), false);

  const old = providerBoardStatus({ retrievedAt: T }, T + 120_001);
  assert.deepEqual([old.text, old.caution], ['Fonte online: Transitous · consultato alle 12:00 · da aggiornare', true]);

  const future = providerBoardStatus({ retrievedAt: T + 61_000 }, T);
  assert.equal(providerBoardStale({ retrievedAt: T + 61_000 }, T), true, 'a clock moved backwards is not current data');
  assert.deepEqual([future.text, future.caution], ['Fonte online: Transitous · consultato alle 12:01 · da aggiornare', true]);

  // 23:30 CET on 14 Dec vs 00:30 CET on 15 Dec: Europe/Rome is already the next day.
  const earlierDay = providerBoardStatus({ retrievedAt: Date.parse('2026-12-14T22:30:00Z') }, Date.parse('2026-12-14T23:30:00Z'));
  assert.deepEqual([earlierDay.text, earlierDay.caution], ['Fonte online: Transitous · consultato il 14 dic 2026 alle 23:30 · da aggiornare', true]);

  // Across midnight within two minutes: still shows the prior date without flagging stale yet.
  const justBeforeMidnight = providerBoardStatus({ retrievedAt: Date.parse('2026-12-14T22:59:30Z') }, Date.parse('2026-12-14T23:00:30Z'));
  assert.deepEqual([justBeforeMidnight.text, justBeforeMidnight.caution], ['Fonte online: Transitous · consultato il 14 dic 2026 alle 23:59', false]);
});

