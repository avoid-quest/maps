const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

/** Italian national holidays, Easter Sunday and Turin's patron saint, when a weekly schedule may not apply. */
export function italianHoliday(year: number, monthDay: string) {
  if (['01-01', '01-06', '04-25', '05-01', '06-02', '06-24', '08-15', '11-01', '12-08', '12-25', '12-26'].includes(monthDay)) return true;
  // Saint Francis: a national holiday again from 2026 (law 151/2025).
  if (monthDay === '10-04' && year >= 2026) return true;
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const g = Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const l = (32 + 2 * e + 2 * Math.floor(c / 4) - h - (c % 4)) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const easter = Date.UTC(year, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
  return [easter, easter + 86_400_000].some(day => new Date(day).toISOString().slice(5, 10) === monthDay);
}

export interface RomeMoment {
  /** YYYY-MM-DD in Europe/Rome. */
  date: string;
  /** Monday is 0. */
  weekday: number;
  /** Minutes since local midnight. */
  minute: number;
  holiday: boolean;
}

/** The civil day and time in Turin, whatever zone the device uses. */
export function romeMoment(at: Date): RomeMoment {
  const parts = Object.fromEntries(formatter.formatToParts(at).map(part => [part.type, part.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    date, weekday: (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7,
    minute: Number(parts.hour) * 60 + Number(parts.minute), holiday: italianHoliday(Number(parts.year), date.slice(5)),
  };
}

/** The civil day before `moment`, for rules that run past midnight. */
export function previousRomeDay(moment: RomeMoment): Pick<RomeMoment, 'date' | 'weekday' | 'holiday'> {
  const date = new Date(Date.parse(`${moment.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return { date, weekday: (moment.weekday + 6) % 7, holiday: italianHoliday(Number(date.slice(0, 4)), date.slice(5)) };
}
