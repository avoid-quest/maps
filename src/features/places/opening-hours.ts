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
const romeFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** Italian national holidays and Turin's patron saint, when a weekly schedule may not apply. */
function holiday(year: number, monthDay: string) {
  if (['01-01', '01-06', '04-25', '05-01', '06-02', '06-24', '08-15', '11-01', '12-08', '12-25', '12-26'].includes(monthDay)) return true;
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const l = (32 + 2 * e + 2 * Math.floor(c / 4) - h - (c % 4)) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = Date.UTC(year, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
  return new Date(easter + 86_400_000).toISOString().slice(5, 10) === monthDay;
}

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
  const parts = Object.fromEntries(romeFormatter.formatToParts(now).map(part => [part.type, part.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  if (holiday(Number(parts.year), date.slice(5))) return null;
  const day = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
  const minute = minutes(`${parts.hour}:${parts.minute}`);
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
