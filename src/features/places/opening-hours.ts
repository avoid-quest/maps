const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const NAMES = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'];
const INTERVAL = /^((?:[01]?\d|2[0-3]):[0-5]\d)-((?:[01]?\d|2[0-3]):[0-5]\d|24:00)$/;

function weekdays(selector: string, seen: Set<number>) {
  const labels: string[] = [];
  for (const part of selector.split(',')) {
    const range = part.split('-');
    const first = DAYS.indexOf(range[0]!);
    const last = DAYS.indexOf(range.at(-1)!);
    if (first < 0 || last < 0 || range.length > 2 || (range.length === 2 && first === last)) return null;
    for (let day = first; ; day = (day + 1) % 7) {
      // Another rule for this day can replace earlier hours, even for just one exception.
      if (seen.has(day)) return null;
      seen.add(day);
      if (day === last) break;
    }
    labels.push(range.map(code => NAMES[DAYS.indexOf(code)]!.slice(0, 3)).join('–'));
  }
  if (selector === 'Mo-Su') return 'Tutti i giorni';
  const label = DAYS.includes(selector) ? NAMES[DAYS.indexOf(selector)]! : labels.join(', ');
  return label[0]!.toUpperCase() + label.slice(1);
}

function hours(value: string, singleRule: boolean) {
  if (value === 'off' || value === 'closed') return 'chiuso';
  const labels: string[] = [];
  let previousEnd = '';
  for (const interval of value.split(',')) {
    const match = INTERVAL.exec(interval);
    if (!match) return null;
    const start = match[1]!.padStart(5, '0');
    let end = match[2]!.padStart(5, '0');
    if (start === end || start < previousEnd) return null;
    if (end === '00:00') end = '24:00';
    const overnight = start > end;
    // A following weekday rule can override the post-midnight portion.
    if (overnight && !singleRule) return null;
    labels.push(`${start}–${end}${overnight ? ' (giorno dopo)' : ''}`);
    previousEnd = overnight ? '24:00' : end;
  }
  return labels.join(', ');
}

/** Present simple OSM weekly hours, never a live status. Preserve complex rules in full. */
export function openingHours(text: string | null | undefined): { lines: string[]; raw: boolean } | null {
  if (typeof text !== 'string' || !text.trim()) return null;
  const source = text.trim();
  if (source === '24/7') return { lines: ['Tutti i giorni · 24 ore su 24'], raw: false };
  const raw = { lines: [text], raw: true };
  const seen = new Set<number>();
  const lines: string[] = [];
  const rules = source.split(';');
  for (const rule of rules) {
    const parts = rule.split(',').map(item => item.trim()).join(',').split(/\s+/);
    if (rules.length === 1 && parts.length === 1 && /^\d/.test(parts[0]!)) parts.unshift('Mo-Su');
    if (parts.length !== 2) return raw;
    const days = weekdays(parts[0]!, seen);
    const times = hours(parts[1]!, rules.length === 1);
    if (!days || !times) return raw;
    lines.push(`${days} · ${times}`);
  }
  return { lines, raw: false };
}
