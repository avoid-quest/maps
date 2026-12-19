import type { DatasetId, UpdateOutcome } from '../../services/data-updates';

const NAMES: Record<DatasetId, string> = { 'osm-surveillance': 'Telecamere e controlli', 'ztl-gates': 'Varchi ZTL' };
const OUTCOMES: Record<UpdateOutcome, string> = {
  updated: 'aggiornati', kept: 'risposta incompleta, restano i dati di prima', failed: 'servizio non raggiungibile, restano i dati di prima',
  skipped: 'aggiornamento interrotto, restano i dati di prima',
};

/** What an explicit refresh did, one clause per dataset. A failure or an interruption always says the earlier copy is still in use. */
export function updateSummary(outcome: Record<DatasetId, UpdateOutcome>): { ok: boolean; text: string } {
  const ids = Object.keys(NAMES) as DatasetId[];
  if (ids.every(id => outcome[id] === 'skipped')) return { ok: false, text: 'Aggiornamento interrotto: restano i dati di prima.' };
  if (ids.every(id => outcome[id] === 'updated')) return { ok: true, text: 'Dati aggiornati.' };
  return { ok: false, text: `${ids.map(id => `${NAMES[id]}: ${OUTCOMES[outcome[id]]}`).join('. ')}.` };
}
