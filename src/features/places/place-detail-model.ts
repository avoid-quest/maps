import type { Place } from '../../domain/types';
import { disputedPin } from '../../services/branch-review';
import { townConflict } from '../../services/town-conflict';
import { openingHours } from './opening-hours';

/** Long names belong in the wide, scrollable content. Two lines in the header
 * can lose the distinguishing part of a name between Back, Expand and Close. */
export function needsFullWidthName(name: string, width: number, fontScale: number, back: boolean) {
  const available = width - 24 - 16 - 12 - (back ? 144 : 104);
  const averageLetter = (fontScale >= 1.5 ? 19 : 22) * Math.max(fontScale, 1) * 0.55;
  const line = Math.max(1, Math.floor(available / averageLetter));
  return name.length > line * 1.65 || name.split(/\s+/).some(word => word.length > line);
}

/** A website as people read it: no scheme, "www." or trailing slash. */
export function websiteLabel(url: string): string {
  return url.trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');
}

/** An upstream date shown as written (dd/mm/yyyy of its date part); no timezone conversion is implied. */
export function sourceDate(value: unknown): string | null {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})(?=[T ]|$)/.exec(value) : null;
  if (!match) return null;
  const day = new Date(`${match[0]}T00:00:00Z`);
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== match[0]) return null;
  return `${match[3]}/${match[2]}/${match[1]}`;
}

const FIELD_LABELS: Record<string, string> = {
  confidence: 'affidabilità', websites: 'sito web', phones: 'telefono', addresses: 'indirizzo', names: 'nome',
  categories: 'categoria', taxonomy: 'categoria', brand: 'marchio', emails: 'email', socials: 'profili social', operating_status: 'stato',
};
const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;

/**
 * Allow space for both directions and the longer saved state. At 16 sp in Geist
 * SemiBold, “Indicazioni” and “Salvato” take about 83 and 58 dp respectively.
 */
export function placeActionLayout(width: number, fontScale: number) {
  const scale = Math.max(1, fontScale);
  // Sheet margins, two gaps, Share, primary button padding and its text.
  const free = width - 24 - 16 - 48 - 40 - Math.ceil(84 * scale);
  const labelledSave = 70 + Math.ceil(60 * scale); // outline, padding, icon, gap and text
  const withIcon = 32 + 28; // outer padding, direction icon and gap
  return {
    showSaveLabel: free >= withIcon + labelledSave,
    showDirectionsIcon: free >= withIcon + 48,
    narrowPadding: free < 32 + 48,
    compactDirections: free < 16 + 48,
  };
}

/** A map edit, the extract containing it and verification of opening hours are separate events. */
function osmLine(source: Record<string, unknown>) {
  const edit = sourceDate(source.update_time);
  const extract = sourceDate(source.version);
  const provider = text(source.provider);
  const id = text(source.record_id);
  const boundary = source.resource === 'boundary:administrative';
  return [
    boundary ? 'OpenStreetMap (confine comunale)' : 'OpenStreetMap', text(source.license),
    id && /^(node|way|relation)\/\d+$/.test(id) ? id : null,
    edit ? `ultima modifica ${edit}` : 'data di modifica non indicata',
    extract || provider ? ['estratto', provider, extract ? `del ${extract}` : null].filter(Boolean).join(' ') : null,
  ].filter(Boolean).join(' · ');
}

/** One line per contributing source record, with the field it supplied, its licence and its own date. */
export function sourceLines(place: Pick<Place, 'provenance' | 'attributions'>): string[] {
  if (!place.provenance?.length) return [...place.attributions];
  const lines = place.provenance.map(source => {
    if (source.dataset === 'OpenStreetMap') return osmLine(source);
    const property = text(source.property)?.replace(/^\/properties\//, '').split('/')[0];
    const date = sourceDate(source.update_time);
    const field = property && Object.hasOwn(FIELD_LABELS, property) ? FIELD_LABELS[property] : property;
    return [
      `${text(source.dataset) ?? 'Fonte'}${field ? ` (${field})` : ''}`,
      text(source.license), date ? `aggiornato il ${date}` : 'data non indicata',
    ].filter(Boolean).join(' · ');
  });
  // Notices that are not source records (such as a checked phone correction) stay listed too.
  const datasets = new Set(place.provenance.map(source => `${text(source.dataset)} · ${text(source.license)}`));
  return [...new Set([...lines, ...place.attributions.filter(notice => !datasets.has(notice))])];
}

/** For a location without an entrance, avoid promising a route to the door. */
export function positionNote(place: Partial<Place>): string | null {
  if (townConflict(place)) return `Il segnaposto è lontano dalla località indicata nell’indirizzo “${place.address}”. Verifica la sede prima di partire.`;
  if (disputedPin(place)) return `Il segnaposto non coincide con il civico su OpenStreetMap. Verifica “${place.address}” prima di partire.`;
  if (place.kind === 'area') return 'Posizione indicativa. Il segnaposto non mostra i confini.';
  if (place.kind === 'street') return 'Punto indicativo sulla strada. Per una destinazione più precisa, cerca il numero civico.';
  if (place.kind === 'address' && place.provenance?.some(source =>
    source.dataset === 'OpenStreetMap' && (source.resource === 'surface' || source.resource === 'poi'))) {
    return 'Posizione indicativa del civico. Verifica l’ingresso sul posto.';
  }
  return null;
}

export function placeHours(place: Pick<Place, 'kind' | 'openingHours' | 'provenance'>) {
  if (place.kind && place.kind !== 'place') return null;
  const schedule = openingHours(place.openingHours);
  if (!schedule) return null;
  const osm = place.provenance?.some(source => source.dataset === 'OpenStreetMap' && source.resource !== 'boundary:administrative');
  return {
    ...schedule,
    title: schedule.raw ? 'Orari nel formato originale' : 'Orari di apertura',
    note: `${osm ? 'OpenStreetMap · ' : ''}Gli orari possono cambiare. Verifica prima di partire.`,
  };
}

/** The freshest date any source states for the record, or an explicit absence. */
export function freshnessLabel(place: Pick<Place, 'dataUpdatedAt'>): string {
  const date = sourceDate(place.dataUpdatedAt);
  return date ? `Ultimo aggiornamento indicato dalle fonti: ${date}` : 'Data di aggiornamento non indicata dalla fonte';
}

/** Overture's confidence estimates that the place exists; it never means "open now". */
export function confidenceLabel(place: Pick<Place, 'confidence' | 'source'>): string | null {
  if (typeof place.confidence !== 'number' || !Number.isFinite(place.confidence) || !place.source.startsWith('Overture')) return null;
  return `Esistenza stimata da Overture: ${Math.round(place.confidence * 100)}% (non indica se è aperto ora)`;
}
