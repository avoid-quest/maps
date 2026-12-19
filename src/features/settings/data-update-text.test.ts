import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateSummary } from './data-update-text';

test('an explicit refresh says what happened to each file and that earlier data stay after a failure', () => {
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'updated', 'ztl-gates': 'updated' }), { ok: true, text: 'Dati aggiornati.' });
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'updated', 'ztl-gates': 'failed' }),
    { ok: false, text: 'Telecamere e controlli: aggiornati. Varchi ZTL: servizio non raggiungibile, restano i dati di prima.' });
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'kept', 'ztl-gates': 'skipped' }),
    { ok: false, text: 'Telecamere e controlli: risposta incompleta, restano i dati di prima.' });
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'skipped', 'ztl-gates': 'skipped' }), { ok: false, text: 'Aggiornamento non avviato. Riprova tra poco.' });
});
