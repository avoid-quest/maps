import type { DatasetId, UpdateOutcome } from '../../services/data-updates';

const NAMES: Record<DatasetId, string> = { 'osm-surveillance': 'Telecamere e controlli', 'ztl-gates': 'Varchi ZTL' };
const OUTCOMES: Record<Exclude<UpdateOutcome, 'skipped'>, string> = {
  updated: 'aggiornati', kept: 'risposta incompleta, restano i dati di prima', failed: 'servizio non raggiungibile, restano i dati di prima',
};

/** What an explicit refresh did, one clause per dataset. A failure always says the earlier copy is still in use. */
export function updateSummary(outcome: Record<DatasetId, UpdateOutcome>): { ok: boolean; text: string } {
  const done = (Object.keys(NAMES) as DatasetId[]).filter(id => outcome[id] !== 'skipped');
  if (!done.length) return { ok: false, text: 'Aggiornamento non avviato. Riprova tra poco.' };
  if (done.every(id => outcome[id] === 'updated')) return { ok: true, text: 'Dati aggiornati.' };
  return { ok: false, text: `${done.map(id => `${NAMES[id]}: ${OUTCOMES[outcome[id] as Exclude<UpdateOutcome, 'skipped'>]}`).join('. ')}.` };
}
