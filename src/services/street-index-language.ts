import { normalize } from './geo';

// Both the offline index generator and the search field must apply exactly the same spelling rules.
export const splitWords = (value: string) => value.split(' ').filter(Boolean);
export const STREET = new Set(['via', 'viale', 'piazza', 'piazzale', 'corso', 'largo', 'strada', 'vicolo', 'vico', 'galleria', 'lungopo']);
export function expandStreets(value: string) {
  return value.replace(/\b(?:p\.z?a|p\.zza|pza|pzza)\b/gi, 'piazza')
    .replace(/\b(?:c\.so|cso)\b/gi, 'corso')
    .replace(/\bv\.le\b/gi, 'viale')
    .replace(/\bv\.\s+/gi, (initial, offset, text) => {
      const previous = normalize(text.slice(0, offset)).split(' ').at(-1);
      return previous && STREET.has(previous) ? initial : 'via ';
    })
    .replace(/(^|[\s,])(?:n[.°º]|num\.|numero)\s*(?=\d)/gi, '$1');
}

/** Italian civic suffixes are significant. The “A” in 4/A isn't a linking word. */
export function normalizeAddress(value: string) {
  return normalize(expandStreets(value)
    .replace(/\b(\d+)\s*(bis|ter|quater)\s*\/\s*([a-z])\b/gi, '$1$2$3')
    .replace(/\b(\d+)\s*\/\s*([a-z]|bis|ter|quater)\b/gi, '$1$2')
    .replace(/\b(\d+)\s*(bis|ter|quater)\s+([A-Z])(?=\s+[A-Z][a-z])/g, '$1$2$3')
    .replace(/\b(\d+)\s+(bis|ter|quater)\b/gi, '$1$2')
    .replace(/\b(\d+)\s+([A-Z])(?=\s+[A-Z][a-z])/g, '$1$2')
    .replace(/\b(\d+)\s+([a-z])(?=\s*(?:$|[,.]))/gi, '$1$2'));
}

export const roadTypes = new Set([...STREET, 'piazzetta', 'ponte', 'lungo', 'salita', 'passaggio', 'rondo',
  'sentiero', 'passerella', 'passeggiata', 'ciclabile', 'ciclostrada', 'ciclopista', 'cavalcavia', 'sottopasso',
  'sovrappasso', 'argine', 'circonvallazione', 'rotatoria', 'rotonda', 'corte', 'discesa', 'rotta', 'diagonale']);
/** A regnal or ordinal numeral such as the II in “Corso Vittorio Emanuele II”. */
export const romanNumeral = (word: string) => /^(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3})$/.test(word);

/** People often leave out a numeral that ends a street name. Drop it from a
 * name only when the typed words do not contain it. */
export function withoutNumeral(name: string, typed: string) {
  const words = splitWords(name);
  const at = words.findIndex((word, i) => i > 1 && romanNumeral(word) && !splitWords(typed).includes(word));
  return at < 0 ? name : [...words.slice(0, at), ...words.slice(at + 1)].join(' ');
}

export const cityKey = (city: string | null) => normalize(city ?? '').replace(/ to$/, '').replace(/^turin$/, 'torino');
export const joinInitials = (text: string) => text.replace(/\b[a-z](?: [a-z]){2,}\b/g, acronym => acronym.replaceAll(' ', ''));
export const streetWords = (text: string) => splitWords(joinInitials(text.replace(/^str /, 'strada ').replace(/^lungo(po|dora) /, 'lungo $1 ')
  .replace(/^vle /, 'viale ').replace(/^p le /, 'piazzale ').replace(/^l go /, 'largo ')));

/** A province in parentheses after a town, e.g. Settimo Torinese (Torino), is not the town. */
export function streetAddress(address: string) {
  return address.endsWith(')') ? address.replace(/(\b[a-z]{2,})\s+\((?:to|torino|turin)\)$/i, '$1') : address;
}
