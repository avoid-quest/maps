import test from 'node:test';
import assert from 'node:assert/strict';
import { parkingNote, parkingStale, parkingWhen } from './parking-text';

test('a count says when it was measured, and which day once it is old', () => {
  const measuredAt = Date.parse('2026-12-18T09:00:00Z');
  const data = { measuredAt, retrievedAt: measuredAt + 120_000 };
  assert.equal(parkingWhen(data, measuredAt + 5 * 60_000), 'misurati alle 10:00');
  assert.equal(parkingStale(data, measuredAt + 5 * 60_000), false);
  assert.deepEqual(parkingNote(data, measuredAt + 5 * 60_000), {
    text: 'Misurati alle 10:00 · il numero cambia in fretta e può non valere al tuo arrivo.', caution: false,
  });
  assert.equal(parkingWhen(data, measuredAt + 26 * 3_600_000), 'misurati il 18 dic 2026 alle 10:00');
  assert.equal(parkingStale(data, measuredAt + 26 * 3_600_000), true);
  assert.deepEqual(parkingNote(data, measuredAt + 16 * 60_000), {
    text: 'Misurati il 18 dic 2026 alle 10:00 · dato non aggiornato · aggiorna per controllare i posti liberi.', caution: true,
  });
  assert.equal(parkingWhen({ measuredAt: null, retrievedAt: measuredAt }, measuredAt), 'ricevuti alle 10:00');
});
