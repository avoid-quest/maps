import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateSummary } from './data-update-text';

test('an explicit refresh says what happened to each file and that earlier data stay after a failure', () => {
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'updated', 'ztl-gates': 'updated', 'transit-stops': 'updated' }), { ok: true, text: 'Dati aggiornati.' });
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'updated', 'ztl-gates': 'failed', 'transit-stops': 'updated' }),
    { ok: false, text: 'Telecamere e controlli: aggiornati. Varchi ZTL: servizio non raggiungibile, restano i dati di prima. Fermate: aggiornate.' });
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'kept', 'ztl-gates': 'skipped', 'transit-stops': 'kept' }),
    { ok: false, text: 'Telecamere e controlli: risposta incompleta, restano i dati di prima. Varchi ZTL: aggiornamento interrotto, restano i dati di prima. Fermate: risposta incompleta, restano i dati di prima.' });
  // Leaving the app after the first source: the others were not refreshed, and the summary must not read as done.
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'updated', 'ztl-gates': 'skipped', 'transit-stops': 'skipped' }),
    { ok: false, text: 'Telecamere e controlli: aggiornati. Varchi ZTL: aggiornamento interrotto, restano i dati di prima. Fermate: aggiornamento interrotto, restano i dati di prima.' });
  assert.deepEqual(updateSummary({ 'osm-surveillance': 'skipped', 'ztl-gates': 'skipped', 'transit-stops': 'skipped' }), { ok: false, text: 'Aggiornamento interrotto: restano i dati di prima.' });
});
