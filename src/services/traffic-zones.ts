import { previousRomeDay, romeMoment } from '../domain/rome-calendar';
import type { TrafficZone } from './surveillance';

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const NAMES = ['lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];
const INTERVAL = /^((?:[01]?\d|2[0-3]):[0-5]\d)-((?:[01]?\d|2[0-3]):[0-5]\d|24:00)$/;
const RESTRICTIVE = new Set(['permit', 'no', 'private', 'destination']);
type Span = [start: number, end: number];
export interface ZoneRule { days: boolean[]; holidays: boolean; spans: Span[] }

const minutes = (value: string) => { const [h, m] = value.split(':').map(Number); return h! * 60 + m!; };
const clock = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

/**
 * Reads the weekly part of a conditional access rule, such as `Mo-Fr 07:30-10:30; Sa-Su,PH 00:00-24:00`.
 * Dates, seasons, comments and anything else make the whole rule unreadable: a zone is never
 * reported open or restricted from a rule the app only half understands.
 */
export function parseZoneHours(text: string): ZoneRule[] | null {
  const source = text.trim();
  if (source === '24/7') return [{ days: DAYS.map(() => true), holidays: true, spans: [[0, 1440]] }];
  const rules: ZoneRule[] = [];
  for (const part of source.split(';')) {
    const words = part.split(',').map(item => item.trim()).join(',').trim().split(/\s+/);
    if (words.length === 1 && /^\d/.test(words[0]!)) words.unshift('Mo-Su,PH');
    if (words.length !== 2) return null;
    const rule: ZoneRule = { days: DAYS.map(() => false), holidays: false, spans: [] };
    for (const selector of words[0]!.split(',')) {
      if (selector === 'PH') { rule.holidays = true; continue; }
      const range = selector.split('-');
      const first = DAYS.indexOf(range[0]!), last = DAYS.indexOf(range.at(-1)!);
      if (first < 0 || last < 0 || range.length > 2) return null;
      for (let day = first; ; day = (day + 1) % 7) { rule.days[day] = true; if (day === last) break; }
    }
    for (const interval of words[1]!.split(',')) {
      const match = INTERVAL.exec(interval);
      if (!match || match[1] === match[2]) return null;
      rule.spans.push([minutes(match[1]!), minutes(match[2]!)]);
    }
    rules.push(rule);
  }
  return rules.length ? rules : null;
}

/** The rules of one civil day. A holiday follows only rules that name holidays; without one it is unknown. */
function dayRules(rules: readonly ZoneRule[], weekday: number, holiday: boolean): ZoneRule[] | null {
  if (!holiday) return rules.filter(rule => rule.days[weekday]);
  const named = rules.filter(rule => rule.holidays);
  return named.length ? named : null;
}

function within(rules: readonly ZoneRule[], at: Date): boolean | null {
  const now = romeMoment(at);
  const today = dayRules(rules, now.weekday, now.holiday);
  if (!today) return null;
  if (today.some(rule => rule.spans.some(([start, end]) => end > start ? start <= now.minute && now.minute < end : now.minute >= start))) return true;
  // Yesterday matters only while one of its spans can still be running past midnight.
  if (!rules.some(rule => rule.spans.some(([start, end]) => end < start && now.minute < end))) return false;
  const before = previousRomeDay(now);
  const yesterday = dayRules(rules, before.weekday, before.holiday);
  if (!yesterday) return null;
  return yesterday.some(rule => rule.spans.some(([start, end]) => end < start && now.minute < end));
}

export type ZoneState = 'restricted' | 'open' | 'unknown';

/** Whether the mapped rule asks for a permit at `at`, in Turin time. */
export function zoneState(zone: Pick<TrafficZone, 'access' | 'conditional'>, at: Date = new Date()): ZoneState {
  if (!zone.access || (!RESTRICTIVE.has(zone.access) && zone.access !== 'yes')) return 'unknown';
  const restricted = RESTRICTIVE.has(zone.access);
  if (!zone.conditional) return restricted ? 'restricted' : 'open';
  const [value, hours] = zone.conditional;
  if (!RESTRICTIVE.has(value) && value !== 'yes') return 'unknown';
  const rules = parseZoneHours(hours);
  const inside = rules && within(rules, at);
  if (inside === null) return 'unknown';
  return (inside ? RESTRICTIVE.has(value) : restricted) ? 'restricted' : 'open';
}

/**
 * The next change of state as a Turin clock time, only when it comes within a day: a bare "07:30"
 * must mean the next 07:30, never Monday's seen from Saturday.
 */
export function zoneChange(zone: Pick<TrafficZone, 'access' | 'conditional'>, at: Date = new Date()): string | null {
  const state = zoneState(zone, at);
  const rules = zone.conditional ? parseZoneHours(zone.conditional[1]) : null;
  if (state === 'unknown' || !rules) return null;
  const now = romeMoment(at).minute;
  const edges = [...new Set(rules.flatMap(rule => rule.spans.flatMap(([start, end]) => [start % 1440, end % 1440])))];
  const ahead = edges.flatMap(edge => [edge - now, edge - now + 1440]).filter(delta => delta > 0 && delta <= 1440).sort((a, b) => a - b);
  for (const delta of ahead) {
    let moment = new Date(at.getTime() + delta * 60_000);
    // A clock change on the way moves the wall time by an hour: land on the edge itself.
    moment = new Date(moment.getTime() - ((romeMoment(moment).minute - now - delta + 3600) % 1440 - 720) * 60_000);
    const next = zoneState(zone, moment);
    if (next === state) continue;
    // A change into an unknown day (a holiday the rule does not name) is not a time to promise.
    return next === 'unknown' ? null : clock(romeMoment(moment).minute);
  }
  return null;
}

function dayLabel(days: readonly boolean[]) {
  const labels: string[] = [];
  for (let day = 0; day < 7; day++) {
    if (!days[day]) continue;
    let last = day;
    while (last < 6 && days[last + 1]) last++;
    labels.push(last === day ? NAMES[day]! : `${NAMES[day]}–${NAMES[last]}`);
    day = last;
  }
  return labels.join(', ');
}
const spanLabel = ([start, end]: Span) => `${clock(start)}–${clock(end)}${end < start ? ' (giorno dopo)' : ''}`;

/** Restricted minutes of each weekday when the rule lists the free hours instead. */
function complement(rules: readonly ZoneRule[], weekday: number): Span[] {
  const free: Span[] = [];
  for (const rule of rules) {
    for (const [start, end] of rule.spans) {
      if (rule.days[weekday]) free.push(end > start ? [start, end] : [start, 1440]);
      if (end < start && rule.days[(weekday + 6) % 7]) free.push([0, end]);
    }
  }
  free.sort((a, b) => a[0] - b[0]);
  const restricted: Span[] = [];
  let cursor = 0;
  for (const [start, end] of free) {
    if (start > cursor) restricted.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  if (cursor < 1440) restricted.push([cursor, 1440]);
  return restricted;
}

export interface ZoneSchedule {
  /** `hours` lists when a permit is needed; the other kinds have no weekly timetable. */
  kind: 'hours' | 'always' | 'none' | 'unreadable';
  lines: string[];
}

/** When the mapped rule asks for a permit, as short Italian lines. */
export function zoneSchedule(zone: Pick<TrafficZone, 'access' | 'conditional'>): ZoneSchedule {
  if (!zone.access || (!RESTRICTIVE.has(zone.access) && zone.access !== 'yes')) return { kind: 'unreadable', lines: [] };
  const restricted = RESTRICTIVE.has(zone.access);
  if (!zone.conditional) return { kind: restricted ? 'always' : 'none', lines: [] };
  const [value, hours] = zone.conditional;
  const rules = parseZoneHours(hours);
  if (!rules || (!RESTRICTIVE.has(value) && value !== 'yes') || RESTRICTIVE.has(value) === restricted) return { kind: 'unreadable', lines: [] };
  if (!restricted) {
    const lines = rules.map(rule => `${[dayLabel(rule.days), rule.holidays ? 'festivi' : ''].filter(Boolean).join(', ')} · ${rule.spans.map(spanLabel).join(', ')}`);
    return { kind: 'hours', lines: rules.some(rule => rule.holidays) ? lines : [...lines, 'Festivi: regola non indicata'] };
  }
  const lines: string[] = [];
  const week = DAYS.map((_, day) => complement(rules, day).map(spanLabel).join(', '));
  for (let day = 0; day < 7; day++) {
    if (!week[day]) continue;
    const days = DAYS.map((_, other) => other >= day && week[other] === week[day] && week.slice(day, other + 1).every(item => item === week[day]));
    lines.push(`${dayLabel(days)} · ${week[day]}`);
    day = days.lastIndexOf(true);
  }
  const holidays = rules.filter(rule => rule.holidays);
  if (!holidays.length) lines.push('Festivi: regola non indicata');
  else if (holidays.some(rule => rule.spans.some(([start, end]) => start === 0 && end === 1440))) lines.push('Festivi: accesso libero');
  else lines.push(`Festivi: accesso libero solo ${holidays.flatMap(rule => rule.spans.map(spanLabel)).join(', ')}`);
  return { kind: 'hours', lines };
}

/** A one-line status for lists and the map sheet. It always names OpenStreetMap as the source of the rule. */
export function zoneStatusLine(zone: Pick<TrafficZone, 'access' | 'conditional'>, at: Date = new Date()): string {
  const state = zoneState(zone, at);
  if (state === 'unknown') return 'Stato non determinabile · controlla i cartelli';
  const change = zoneChange(zone, at);
  if (state === 'restricted') return `Permesso richiesto ora${change ? ` · fino alle ${change}` : ''}`;
  return `Accesso libero ora${change ? ` · permesso dalle ${change}` : ''}`;
}
