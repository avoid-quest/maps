import test from 'node:test';
import assert from 'node:assert/strict';
import { createParking, isParkingPlace, parkingLot, parkingPlace, parseParking } from './parking';

const AT = Date.parse('2026-12-19T14:47:10Z');
// The head and four rows of the feed as published on 2026-12-19 (Città di Torino / 5T, IODL 2.0), then rows that must be refused.
const FEED = '<?xml version="1.0" encoding="utf-8" ?><traffic_data xmlns="https://simone.5t.torino.it/ns/traffic_data.xsd" datatype="misura" source="5T" generation_time="2026-12-19T14:47:03.625Z" start_time="2026-12-19T14:40:00.000Z" end_time="2026-12-19T14:45:00.000Z">'
  + '<location_reference><tmc_info tabcd="1" cid="25"/></location_reference>'
  + '<PK_data Name="BODONI" ID="2" status="1" Total="460" Free="1" tendence="1" lat="45.063553" lng="7.683574"/>'
  + '<PK_data Name="D\'AZEGLIO GALILEI" ID="4" status="1" Total="223" Free="156" tendence="1" lat="45.042894" lng="7.677542"/>'
  + '<PK_data Name="RACCONIGI" ID="17" status="0" Total="100" tendence="1" lat="45.069825" lng="7.646689"/>'
  + '<PK_data Name="V PADIGLIONE" ID="31" status="1" Total="327" Free="400" tendence="1" lat="45.050827" lng="7.682977"/>'
  + '<PK_data Name="BODONI BIS" ID="2" status="1" Total="10" Free="1" lat="45.06" lng="7.68"/>'
  + '<PK_data Name="ALTROVE" ID="90" status="1" Total="10" Free="1" lat="41.9" lng="12.5"/>'
  + '<PK_data Name="SENZA POSTI" ID="91" status="1" Total="0" Free="0" lat="45.06" lng="7.68"/>'
  + '<PK_data Name="&lt;b&gt;" ID="92" status="1" Total="10" Free="1" lat="45.06" lng="7.68"/></traffic_data>';

test('the feed gives each car park once, with a count only when the source measured one that fits', () => {
  const data = parseParking(FEED, AT);
  assert.deepEqual(data.lots, [
    { id: '2', name: 'Bodoni', coordinate: { latitude: 45.063553, longitude: 7.683574 }, total: 460, free: 1 },
    { id: '4', name: 'D\'Azeglio Galilei', coordinate: { latitude: 45.042894, longitude: 7.677542 }, total: 223, free: 156 },
    { id: '17', name: 'Racconigi', coordinate: { latitude: 45.069825, longitude: 7.646689 }, total: 100, free: null },
    { id: '31', name: 'V Padiglione', coordinate: { latitude: 45.050827, longitude: 7.682977 }, total: 327, free: null },
  ]);
  assert.equal(data.measuredAt, Date.parse('2026-12-19T14:45:00Z'));
  assert.equal(parseParking(FEED.replace('end_time="2026-12-19T14:45:00.000Z"', 'end_time="2031-01-01T00:00:00Z"'), AT).measuredAt, null, 'a time in the future is not shown');
  for (const unreadable of ['', '<html></html>', '<traffic_data></traffic_data>', 'x'.repeat(300_000)]) assert.throws(() => parseParking(unreadable, AT));
  // A garbled answer is refused at once: an overlong tag is not handed to the attribute reader.
  const started = performance.now();
  assert.throws(() => parseParking(`<traffic_data ${'A'.repeat(200_000)}>`, AT));
  assert.deepEqual(parseParking(FEED.replace('<PK_data Name="BODONI" ID="2"', `<PK_data ${'A'.repeat(100_000)} Name="BODONI" ID="2"`), AT).lots.map(lot => lot.name),
    ['D\'Azeglio Galilei', 'Racconigi', 'V Padiglione', 'Bodoni Bis'], 'an overlong row is skipped, the rest is read');
  assert.ok(performance.now() - started < 500, 'no slow scan of a garbled tag');
  const place = parkingPlace(data.lots[0]!);
  assert.deepEqual([place.id, place.name, place.category, isParkingPlace(place)], ['parking:5t:2', 'Parcheggio Bodoni', 'parking', true]);
  assert.equal(parkingLot('parking:5t:4', data)?.free, 156);
  assert.equal(parkingLot('parking:5t:99', data), null);
  assert.equal(isParkingPlace({ id: 'osm:N:2' }), false);
});

test('the feed is asked at most once a minute, a failure keeps the last numbers, and leaving is not a failure', async () => {
  let now = AT, calls = 0;
  let answer: () => Response | Promise<Response> = () => new Response(FEED, { status: 200 });
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 5));
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return answer();
  }) as typeof fetch;
  try {
    const store = createParking(() => now);
    await Promise.all([store.refresh(), store.refresh()]);
    assert.deepEqual([calls, store.getSnapshot().data?.lots.length, store.getSnapshot().error], [1, 4, '']);
    now += 30_000;
    await store.refresh();
    assert.equal(calls, 1, 'the same numbers are not asked for again within a minute');
    now += 60_000;
    answer = () => new Response('down', { status: 500 });
    await store.refresh();
    assert.deepEqual([calls, store.getSnapshot().error, store.getSnapshot().data?.lots.length, store.getSnapshot().loading], [2, 'failed', 4, false]);
    await store.refresh();
    assert.equal(calls, 2, 'an error from the source is not asked about again within a minute either');
    now += 61_000;
    answer = () => new Response(FEED, { status: 200 });
    const leaving = store.refresh();
    store.cancel();
    await leaving;
    assert.deepEqual([calls, store.getSnapshot().error, store.getSnapshot().loading], [3, 'failed', false], 'a cancelled request changes nothing');
    await store.refresh();
    assert.deepEqual([calls, store.getSnapshot().error, store.getSnapshot().data?.retrievedAt], [4, '', now], 'and is not counted as an answer');
  } finally { globalThis.fetch = original; }
});
