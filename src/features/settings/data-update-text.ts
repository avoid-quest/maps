import type { DatasetId, UpdateOutcome } from '../../services/data-updates';

const NAMES: Record<DatasetId, [name: string, updated: string]> = {
  'osm-surveillance': ['Telecamere e controlli', 'aggiornati'], 'ztl-gates': ['Varchi ZTL', 'aggiornati'], 'transit-stops': ['Fermate', 'aggiornate'],
};
const OUTCOMES: Record<Exclude<UpdateOutcome, 'updated'>, string> = {
  kept: 'risposta incompleta, restano i dati di prima', failed: 'servizio non raggiungibile, restano i dati di prima',
  skipped: 'aggiornamento interrotto, restano i dati di prima',
};

/** What an explicit refresh did, one clause per dataset. A failure or an interruption always says the earlier copy is still in use. */
export function updateSummary(outcome: Record<DatasetId, UpdateOutcome>): { ok: boolean; text: string } {
  const ids = Object.keys(NAMES) as DatasetId[];
  if (ids.every(id => outcome[id] === 'skipped')) return { ok: false, text: 'Aggiornamento interrotto: restano i dati di prima.' };
  if (ids.every(id => outcome[id] === 'updated')) return { ok: true, text: 'Dati aggiornati.' };
  const clause = (id: DatasetId) => { const result = outcome[id]; return result === 'updated' ? NAMES[id][1] : OUTCOMES[result]; };
  return { ok: false, text: `${ids.map(id => `${NAMES[id][0]}: ${clause(id)}`).join('. ')}.` };
}
