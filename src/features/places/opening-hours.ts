import { romeMoment } from '../../domain/rome-calendar';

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

/** Present simple OSM weekly hours. Preserve complex rules in full. */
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

const minutes = (value: string) => { const [h, m] = value.split(':').map(Number); return h! * 60 + m!; };
const clock = (value: number) => `${String(Math.floor(value / 60) % 24).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

/** Minutes open on each weekday (Monday first), from a schedule `openingHours` reads without exceptions. */
function week(text: string): [number, number][][] | null {
  const schedule = openingHours(text);
  if (!schedule || schedule.raw) return null;
  const days: [number, number][][] = Array.from({ length: 7 }, () => []);
  const source = text.trim();
  if (source === '24/7') return days.map(() => [[0, 1440]]);
  const rules = source.split(';');
  for (const rule of rules) {
    const parts = rule.split(',').map(item => item.trim()).join(',').split(/\s+/);
    if (parts.length === 1) parts.unshift('Mo-Su');
    const selected: number[] = [];
    for (const range of parts[0]!.split(',')) {
      const [first, last = first] = range.split('-').map(code => DAYS.indexOf(code));
      for (let day = first!; ; day = (day + 1) % 7) { selected.push(day); if (day === last) break; }
    }
    if (parts[1] === 'off' || parts[1] === 'closed') continue;
    for (const interval of parts[1]!.split(',')) {
      const [start, end] = interval.split('-').map(minutes) as [number, number];
      for (const day of selected) {
        if (end > start) days[day]!.push([start, end]);
        else { days[day]!.push([start, 1440]); if (end) days[(day + 1) % 7]!.push([0, end]); }
      }
    }
  }
  return days;
}

/**
 * Open or closed now in Turin, only from a simple weekly schedule. Exceptions,
 * public holidays and unparsed rules give no status rather than a guess.
 */
export function openStatus(text: string | null | undefined, now = new Date()): string | null {
  const days = typeof text === 'string' ? week(text) : null;
  if (!days) return null;
  const { weekday: day, minute, holiday } = romeMoment(now);
  if (holiday) return null;
  const today = days[day]!;
  const open = today.find(([start, end]) => start <= minute && minute < end);
  if (open) {
    const after = open[1] === 1440 ? days[(day + 1) % 7]!.find(([start]) => start === 0) : undefined;
    if (after?.[1] === 1440) return 'Aperto 24 ore su 24';
    return `Aperto · chiude alle ${clock(after ? after[1] : open[1])}`;
  }
  const next = today.filter(([start]) => start > minute).sort((a, b) => a[0] - b[0])[0];
  return next ? `Chiuso · apre alle ${clock(next[0])}` : today.length ? 'Chiuso ora' : 'Chiuso oggi';
}
