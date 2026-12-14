import test from "node:test";
import assert from "node:assert/strict";
import { departureGroups, IDENTITY_JOIN_NOTE, rowPresentation, visibleRows } from "./departure-status";
import { journeyTime } from "../planner/journey-presentation";
import type { GttBoardRow } from "../../transit-data/board-model";

const base: GttBoardRow = {
  id: "gtt:T1:20261021:0:28800", provider: "gtt", upstream: { attribution: "Data source: GTT S.p.A. – Gruppo Torinese Trasporti" },
  event: "arrival", mode: "tram", line: "4", headsign: "Falchera", stop: { id: "A", name: "Alfa" },
  scheduledAt: 1_000_000, predictedAt: 1_120_000, timeBasis: "predicted", realtimeState: "realtime-with-source-time",
  tripCancelled: false, retrievedAt: 1_000_000, sourceUpdatedAt: 1_000_000,
  gtt: { routeId: "4U", tripId: "T1", serviceDate: "20261021", realtime: "fresh", delaySeconds: 120 },
};

test("live arrival shows minutes, delay and realtime provenance, then ages without a refresh", () => {
  const live = rowPresentation(base, 1_030_000);
  assert.equal(live.live, true); assert.equal(live.timeText, "2 min");
  assert.equal(live.statusText, "Arrivo previsto · ritardo 2 min");
  assert.equal(live.provenance, "Tempo reale · GTT");
  const stale = rowPresentation(base, 1_121_000);
  assert.equal(stale.live, false); assert.equal(stale.row.realtimeState, "unknown");
  assert.match(stale.statusText, /previsione di 2 min fa/);
  assert.equal(stale.provenance, "Dati non aggiornati · GTT");
  const expired = rowPresentation(base, 1_000_000 + 31 * 60_000);
  assert.equal(expired.provenance, "Programmato · GTT"); assert.equal(expired.row.predictedAt, undefined);
});

test("an expired live match outside today's calendar cannot become a scheduled departure", () => {
  const future = { ...base, scheduledAt: 4_600_000, predictedAt: 4_720_000 };
  const extension: GttBoardRow = { ...future, gtt: { ...base.gtt, calendar: "realtime-identity" } };
  assert.deepEqual(visibleRows([extension], 1_000_000 + 5 * 60_000), [extension]);
  assert.deepEqual(visibleRows([extension, future], 1_000_000 + 31 * 60_000), [future]);
});

test("scheduled, metro, cancelled and skipped rows keep honest labels", () => {
  const scheduled: GttBoardRow = { ...base, event: "departure", predictedAt: undefined, sourceUpdatedAt: undefined, timeBasis: "scheduled", realtimeState: "scheduled", gtt: { ...base.gtt, realtime: "no-trip-update", delaySeconds: undefined } };
  assert.equal(rowPresentation(scheduled, 900_000).provenance, "Programmato · GTT");
  assert.equal(rowPresentation(scheduled, 900_000).statusText, "Orario programmato · nessun dato in tempo reale");
  const metro: GttBoardRow = { ...scheduled, mode: "metro", gtt: { ...scheduled.gtt, realtime: "not-provided", note: "Solo orari programmati — tempo reale non disponibile" } };
  assert.equal(rowPresentation(metro, 900_000).statusText, "Solo orari programmati — tempo reale non disponibile");
  const cancelled: GttBoardRow = { ...scheduled, realtimeState: "cancelled", tripCancelled: true, sourceUpdatedAt: 1_000_000, gtt: { ...scheduled.gtt, realtime: "cancelled" } };
  assert.equal(rowPresentation(cancelled, 1_010_000).timeText, "—");
  assert.match(rowPresentation(cancelled, 1_010_000).statusText, /^Corsa cancellata/);
  const skipped: GttBoardRow = { ...cancelled, tripCancelled: false, gtt: { ...cancelled.gtt, realtime: "skipped" } };
  assert.match(rowPresentation(skipped, 1_010_000).statusText, /^Fermata soppressa per questa corsa/);
});

test("uncertain predictions are not plain countdowns", () => {
  const uncertain: GttBoardRow = { ...base, gtt: { ...base.gtt, uncertaintySeconds: 600 } };
  const view = rowPresentation(uncertain, 1_030_000);
  assert.ok(view.timeText.startsWith("~"), view.timeText);
  assert.match(view.statusText, /±10 min/);
  assert.equal(rowPresentation({ ...base, gtt: { ...base.gtt, uncertaintySeconds: 30 } }, 1_030_000).timeText, "2 min");
});

test("an aging cancellation report is shown with its age, then as no longer current", () => {
  const cancelled: GttBoardRow = { ...base, event: "departure", predictedAt: undefined, timeBasis: "scheduled", realtimeState: "cancelled", tripCancelled: true,
    gtt: { ...base.gtt, realtime: "cancelled", delaySeconds: undefined, report: { kind: "cancelled", reportedAt: 1_000_000 } } };
  assert.match(rowPresentation(cancelled, 1_060_000).statusText, /^Corsa cancellata/);
  const stale = rowPresentation(cancelled, 1_000_000 + 5 * 60_000);
  assert.notEqual(stale.timeText, "—", "no longer a definite cancellation");
  assert.match(stale.statusText, /^Cancellazione segnalata 5 min fa, non confermata/);
  assert.equal(stale.provenance, "Dati non aggiornati · GTT");
  const expired = rowPresentation(cancelled, 1_000_000 + 40 * 60_000);
  assert.match(expired.statusText, /^Cancellazione segnalata 40 min fa, non più attuale/);
  assert.equal(expired.provenance, "Programmato · GTT");
  assert.notEqual(expired.timeText, "—", "the scheduled time is shown again");
});

test("after two minutes, neither a prediction nor a skipped stop is presented as current", () => {
  const future = { ...base, predictedAt: 3_000_000, scheduledAt: 3_360_000, gtt: { ...base.gtt, joinedBy: "identity" as const } };
  assert.equal(rowPresentation(future, 1_120_000).live, true);
  const recent = rowPresentation(future, 1_000_000 + 4 * 60_000);
  assert.equal(recent.live, false);
  assert.match(recent.statusText, /^Arrivo · previsione di 4 min fa · Programmato \d{2}:\d{2}$/);
  assert.equal(recent.timeText, journeyTime(future.predictedAt), "a recent estimate still leads");
  const stale = rowPresentation(future, 2_500_000);
  assert.equal(stale.live, false);
  assert.equal(stale.statusText, `Arrivo · previsione di 25 min fa: ${journeyTime(future.predictedAt)}`);
  assert.doesNotMatch([stale.provenance, stale.statusText, stale.note].join(" "), /tempo reale|arrivo previsto/i);
  assert.equal(stale.timeText, journeyTime(future.scheduledAt), "the timetable time leads a 25-minute-old estimate");
  const skipped = rowPresentation({
    ...future, predictedAt: undefined, realtimeState: "cancelled",
    gtt: { ...future.gtt, realtime: "skipped", report: { kind: "skipped", reportedAt: 1_000_000 } },
  }, 1_120_001);
  assert.match(skipped.statusText, /Salto della fermata.*non confermato/);
  assert.equal(skipped.provenance, "Dati non aggiornati · GTT");
});

test("calendar-extension and identity-joined rows explain their provenance", () => {
  const extension: GttBoardRow = { ...base, gtt: { ...base.gtt, joinedBy: "identity", calendar: "realtime-identity", note: "Corsa fuori dal calendario installato: orari del pacchetto, abbinati alla corsa in tempo reale GTT per linea, direzione, percorso e partenza." } };
  const view = rowPresentation(extension, 1_030_000);
  assert.equal(view.live, true);
  assert.match(view.note ?? "", /fuori dal calendario installato/);
  assert.equal(rowPresentation({ ...base, gtt: { ...base.gtt, joinedBy: "identity" } }, 1_030_000).note, IDENTITY_JOIN_NOTE);
  assert.equal(rowPresentation(base, 1_030_000).note, undefined, "trip_id joins need no note");
});

test("departed rows disappear at render time; notes need live data behind them", () => {
  const scheduledPast: GttBoardRow = { ...base, predictedAt: undefined, sourceUpdatedAt: undefined, scheduledAt: 900_000, realtimeState: "scheduled", timeBasis: "scheduled", gtt: { ...base.gtt, realtime: "no-trip-update" } };
  assert.deepEqual(visibleRows([base, scheduledPast], 1_000_000).map(row => row.id), [base.id], "a scheduled time 100 s ago is gone");
  assert.equal(visibleRows([base], 1_000_000 + 31 * 60_000).length, 0, "an expired prediction falls back to its past scheduled time");
  const extension: GttBoardRow = { ...base, gtt: { ...base.gtt, joinedBy: "identity", calendar: "realtime-identity", note: "Corsa fuori dal calendario installato" } };
  assert.equal(rowPresentation(extension, 1_000_000 + 31 * 60_000).note, undefined, "no live-match note once the realtime expired");
});

test('a timetable-only row reads as one quiet line that still says there is no realtime', async () => {
  const { rowStatusLines } = await import('./departure-status');
  const scheduledView = { statusText: 'Orario programmato · nessun dato in tempo reale', provenance: 'Programmato · GTT' } as Parameters<typeof rowStatusLines>[0];
  assert.deepEqual(rowStatusLines(scheduledView), { provenance: 'Programmato, senza tempo reale · GTT' });
  const live = { statusText: 'Partenza prevista · in orario', provenance: 'Tempo reale · GTT' } as Parameters<typeof rowStatusLines>[0];
  assert.deepEqual(rowStatusLines(live), { status: 'Partenza prevista · in orario', provenance: 'Tempo reale · GTT' }, 'other rows keep both lines');
  const reported = { statusText: 'Cancellazione segnalata 3 min fa, non più attuale · Programmato 12:30', provenance: 'Programmato · GTT' } as Parameters<typeof rowStatusLines>[0];
  assert.equal(rowStatusLines(reported).status, reported.statusText, 'an expired report keeps its explanation');
});

test('a clock tick removes elapsed scheduled rows; an estimate keeps its due vehicle for one minute', () => {
  const scheduled: GttBoardRow = { ...base, id: 'scheduled', predictedAt: undefined, sourceUpdatedAt: undefined, realtimeState: 'scheduled', timeBasis: 'scheduled', gtt: { ...base.gtt, realtime: 'no-trip-update' } };
  assert.deepEqual(visibleRows([base, scheduled], 1_000_001).map(row => row.id), [base.id]);
  assert.deepEqual(visibleRows([base], 1_120_001).map(row => row.id), [base.id], 'a vehicle at its estimated time is due, not gone');
  assert.deepEqual(visibleRows([base], 1_180_001), [], 'past the grace it is no longer shown as coming');
});

test('a fresh estimate that has just been reached reads as due, without a countdown or a departed claim', () => {
  const departure: GttBoardRow = { ...base, event: 'departure', sourceUpdatedAt: 1_100_000 };
  assert.equal(rowPresentation(departure, 1_060_000).timeText, '1 min');
  const due = rowPresentation(departure, 1_121_000);
  assert.equal(due.live, true, 'the estimate is 21 s old');
  assert.equal(due.timeText, '01:18', 'the estimated clock time (Rome)');
  assert.equal(due.statusText, 'Atteso ora · ritardo 2 min');
  assert.equal(due.provenance, 'Tempo reale · GTT');
  // An expired estimate, a skip or a cancellation never gets the grace or the live label.
  const expired = { ...departure, sourceUpdatedAt: 1_120_000 - 31 * 60_000 };
  assert.deepEqual(visibleRows([expired], 1_121_000), [], 'falls back to its scheduled time, already passed');
  const cancelled: GttBoardRow = { ...departure, predictedAt: undefined, realtimeState: 'cancelled', tripCancelled: true, gtt: { ...base.gtt, realtime: 'cancelled' } };
  assert.deepEqual(visibleRows([cancelled], 1_000_001), [], 'a cancellation leaves at its scheduled time');
});

test('departure dates use Europe/Rome civil days, even for a previous service date travelling across midnight', async () => {
  const { departureDay } = await import('./departure-status');
  const now = Date.parse('2026-12-31T22:58:00Z');
  assert.equal(departureDay(now + 60_000, now), undefined);
  assert.equal(departureDay(now + 180_000, now), 'Domani');
  assert.equal(departureDay(now + 180_000, now + 150_000), undefined);
});

function timetable(minute: number): GttBoardRow {
  return {
    ...base, id: String(minute), event: "departure", scheduledAt: Date.parse('2026-10-21T21:40:00Z') + minute * 60_000,
    predictedAt: undefined, sourceUpdatedAt: undefined, timeBasis: "scheduled", realtimeState: "scheduled",
    gtt: { ...base.gtt, tripId: String(minute), realtime: "no-trip-update", delaySeconds: undefined },
  };
}

test('bundle adjacent departures of the same line and direction without hiding any times or crossing Rome midnight', () => {
  const rows = [0, 5, 10, 15, 20, 25].map(timetable);
  const groups = departureGroups(rows);
  assert.deepEqual(groups.map(group => group.times?.length), [3, 1, 2]);
  assert.deepEqual(groups.flatMap(group => group.times), rows.map(row => row.scheduledAt));
  assert.deepEqual(departureGroups(visibleRows(rows, rows[1]!.scheduledAt! + 1)).map(group => group.row.id), ['10', '20']);
  const middle = timetable(5);
  for (const change of [
    { line: '4/' }, { headsign: 'Strada delle Cascinette' }, { headsign: undefined }, { platform: { scheduled: 'B', changed: false } },
    { upstream: { ...middle.upstream, dataset: 'other' } }, { stop: { ...middle.stop, id: 'B' } },
    { gtt: { ...middle.gtt, routeId: '4X' } }, { gtt: { ...middle.gtt, serviceDate: '20261020' } },
    { gtt: { ...middle.gtt, realtime: 'no-data' as const } },
  ]) {
    assert.equal(departureGroups([timetable(0), { ...middle, ...change }, timetable(10)]).length, 3);
  }
  assert.equal(departureGroups([timetable(0), timetable(0)]).length, 2, 'simultaneous trips remain distinct');
});

test('estimates, identity matches, headways and disruption reports always keep their detailed status', () => {
  const row = timetable(5);
  const detailed: GttBoardRow[] = [
    base,
    { ...row, gtt: { ...row.gtt, joinedBy: 'identity' } },
    { ...row, gtt: { ...row.gtt, note: 'Fermata temporanea' } },
    { ...row, scheduledAt: undefined, gtt: { ...row.gtt, frequency: { from: 0, until: 1000, headwaySeconds: 300 } } },
    { ...row, gtt: { ...row.gtt, realtime: 'before-first-update' } },
    { ...row, realtimeState: 'cancelled', gtt: { ...row.gtt, realtime: 'skipped' } },
    { ...row, realtimeState: 'unknown', gtt: { ...row.gtt, realtime: 'stale', report: { kind: 'cancelled', reportedAt: 1_000_000 } } },
    { ...row, realtimeState: 'unknown', gtt: { ...row.gtt, realtime: 'expired', report: { kind: 'skipped', reportedAt: 1_000_000 } } },
  ];
  for (const item of detailed) {
    const groups = departureGroups([timetable(0), item, timetable(10)]);
    assert.equal(groups.length, 3);
    assert.deepEqual(groups[1], { row: item });
  }
});

test('an estimate older than five minutes gives way to the timetable time, honestly labelled, and keeps its row', () => {
  // Line 16 arrives 22:44 by timetable; a GTT estimate from 27 minutes ago said 22:40.
  const at = (clock: string) => Date.parse(`2026-12-14T${clock}:00+01:00`);
  const row: GttBoardRow = {
    ...base, line: '16', headsign: 'CS', scheduledAt: at('22:44'), predictedAt: at('22:40'), sourceUpdatedAt: at('22:03'),
    gtt: { ...base.gtt, delaySeconds: -240 },
  };
  const old = rowPresentation(row, at('22:30'));
  assert.equal(old.timeText, '22:44');
  assert.equal(old.statusText, 'Arrivo · previsione di 27 min fa: 22:40');
  assert.equal(old.provenance, 'Programmato · GTT');
  assert.equal(old.scheduledHeadline, true);
  assert.equal(old.at, at('22:44'));
  // Within five minutes the estimate still leads, marked with its age and the timetable time.
  const recent = rowPresentation({ ...row, sourceUpdatedAt: at('22:26') }, at('22:30'));
  assert.equal(recent.timeText, '22:40');
  assert.equal(recent.statusText, 'Arrivo · previsione di 4 min fa · Programmato 22:44');
  assert.equal(recent.provenance, 'Dati non aggiornati · GTT');
  assert.equal(recent.scheduledHeadline, false);
  // The old estimate cannot remove a row whose timetable time is still ahead, nor a late one keep it forever.
  assert.equal(visibleRows([row], at('22:43')).length, 1);
  assert.equal(visibleRows([row], at('22:44') + 1).length, 0);
  const late = { ...row, predictedAt: at('22:50'), sourceUpdatedAt: at('22:35') };
  // Once the timetable time has passed, the late vehicle's old estimate leads, approximate and dated.
  const lateRow = rowPresentation(late, at('22:46'));
  assert.equal(lateRow.timeText, '~22:50');
  assert.equal(lateRow.statusText, 'Arrivo · previsione di 11 min fa · Programmato 22:44');
  assert.equal(lateRow.scheduledHeadline, false);
  assert.equal(lateRow.at, at('22:50'));
  assert.equal(visibleRows([late], at('22:50') + 30_000).length, 1);
  assert.equal(visibleRows([late], at('22:51') + 1).length, 0);
  // A per-stop passage has no timetable time: an old one is only a note.
  const stop: GttBoardRow = { ...base, scheduledAt: undefined, predictedAt: at('22:40'), sourceUpdatedAt: undefined, retrievedAt: at('22:20'),
    timeBasis: 'predicted', realtimeState: 'declared-realtime-no-source-time', gtt: { routeId: '16U', realtime: 'stop-live', source: 'stop' } };
  assert.equal(rowPresentation(stop, at('22:24')).timeText, '22:40');
  const oldStop = rowPresentation(stop, at('22:30'));
  assert.equal(oldStop.timeText, '—');
  assert.equal(oldStop.statusText, 'Previsione dalla fermata consultata 10 min fa: 22:40');
  assert.equal(oldStop.provenance, 'Dati non aggiornati · GTT (fermata)');
});
