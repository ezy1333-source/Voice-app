import { DateTime } from 'luxon';

// Repeating tasks. THIS FILE IS SHARED: an identical copy lives at
// app/src/lib/recurrence.ts, and a server test fails if the two differ.
// The phone uses it to create the next task straight away (even offline);
// the server uses it when a repeating task is finished another way (for
// example by voice). Both make the same next task with the same id, so it
// is never created twice.

export type Repeat = {
  every: 'day' | 'weekday' | 'week' | 'month' | 'year';
  /** For 'week': ISO weekdays, 1 = Monday ... 7 = Sunday. */
  days?: number[];
  /** For 'month': day of the month, 1-31 (short months use their last day). */
  monthDay?: number;
  /** For 'year': month 1-12 and day 1-31. */
  month?: number;
  /** IANA time zone the repeat follows, e.g. America/New_York. */
  tz: string;
  /** Id of the first task in the series; next tasks are named after it. */
  seriesId: string;
};

export type RepeatingTask = { id: string; due?: string; remindAt?: string; remindTz?: string; repeat?: Repeat };

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidRepeat(r: unknown): r is Repeat {
  if (!r || typeof r !== 'object') return false;
  const x = r as Record<string, unknown>;
  if (!['day', 'weekday', 'week', 'month', 'year'].includes(x.every as string)) return false;
  if (typeof x.tz !== 'string' || !DateTime.local().setZone(x.tz).isValid) return false;
  if (typeof x.seriesId !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(x.seriesId)) return false;
  const int = (v: unknown, lo: number, hi: number) => Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
  if (x.days !== undefined && (!Array.isArray(x.days) || !x.days.length || x.days.length > 7 || !x.days.every(d => int(d, 1, 7)))) return false;
  if (x.monthDay !== undefined && !int(x.monthDay, 1, 31)) return false;
  if (x.month !== undefined && !int(x.month, 1, 12)) return false;
  if (x.every === 'week' && !x.days) return false;
  if (x.every === 'month' && x.monthDay === undefined) return false;
  if (x.every === 'year' && (x.month === undefined || x.monthDay === undefined)) return false;
  return true;
}

/** Fills in what a rule needs from the first due date: the weekday, day of month or month. */
export function completeRepeat(r: Omit<Repeat, 'days' | 'monthDay' | 'month'> & Partial<Repeat>, firstDue: string): Repeat {
  const d = DateTime.fromISO(firstDue, { zone: r.tz });
  const out: Repeat = { every: r.every, tz: r.tz, seriesId: r.seriesId };
  if (r.every === 'week') out.days = [...new Set(r.days?.length ? r.days : [d.weekday])].sort();
  if (r.every === 'month') out.monthDay = r.monthDay ?? d.day;
  if (r.every === 'year') {
    out.month = r.month ?? d.month;
    out.monthDay = r.monthDay ?? d.day;
  }
  return out;
}

function clampDay(year: number, month: number, day: number, tz: string) {
  const last = DateTime.fromObject({ year, month, day: 1 }, { zone: tz }).daysInMonth ?? 28;
  return DateTime.fromObject({ year, month, day: Math.min(day, last) }, { zone: tz });
}

function matches(r: Repeat, d: DateTime): boolean {
  switch (r.every) {
    case 'day': return true;
    case 'weekday': return d.weekday <= 5;
    case 'week': return (r.days ?? []).includes(d.weekday);
    case 'month': return d.day === clampDay(d.year, d.month, r.monthDay!, r.tz).day;
    case 'year': return d.month === r.month && d.day === clampDay(d.year, r.month!, r.monthDay!, r.tz).day;
  }
}

/** The first date on or after `from` (YYYY-MM-DD) that fits the rule. */
export function firstOnOrAfter(r: Repeat, from: string): string {
  let d = DateTime.fromISO(from, { zone: r.tz }).startOf('day');
  for (let i = 0; i < 800; i++) {
    if (matches(r, d)) return d.toISODate()!;
    d = d.plus({ days: 1 });
  }
  throw new Error('repeat_no_date');
}

/** Today's date in the repeat's time zone. */
export const todayIn = (tz: string, now: Date = new Date()) => DateTime.fromJSDate(now).setZone(tz).toISODate()!;

/**
 * The next task after `t` is finished. The next date comes after both the task's own
 * due date and today, so finishing late does not create tasks in the past. A reminder
 * keeps its clock time in the repeat's zone, so 9:00 stays 9:00 across daylight saving.
 */
export function nextOccurrence(t: RepeatingTask, now: Date = new Date()): { id: string; due: string; remindAt?: string; remindTz?: string } | null {
  const r = t.repeat;
  if (!r || !isValidRepeat(r)) return null;
  const today = todayIn(r.tz, now);
  const base = t.due && ISO_DATE.test(t.due) && t.due > today ? t.due : today;
  const due = firstOnOrAfter(r, DateTime.fromISO(base, { zone: r.tz }).plus({ days: 1 }).toISODate()!);
  const out: { id: string; due: string; remindAt?: string; remindTz?: string } = { id: nextId(r.seriesId, due), due };
  if (t.remindAt) {
    const zone = r.tz;
    const local = DateTime.fromISO(t.remindAt).setZone(t.remindTz || zone);
    const at = DateTime.fromObject(
      { ...DateTime.fromISO(due, { zone }).toObject(), hour: local.hour, minute: local.minute, second: 0, millisecond: 0 },
      { zone },
    );
    out.remindAt = at.toUTC().toISO()!;
    out.remindTz = zone;
  }
  return out;
}

/** Same series and date always give the same id. */
export const nextId = (seriesId: string, due: string) => `${seriesId}-r${due.replace(/-/g, '')}`;

/** Short plain words for the app, e.g. "Repeats every Monday and Thursday". */
export function describeRepeat(r: Repeat): string {
  const names = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const months = ['', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const nth = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;
  switch (r.every) {
    case 'day': return 'Repeats every day';
    case 'weekday': return 'Repeats every weekday';
    case 'week': {
      const d = (r.days ?? []).map(x => names[x]);
      return `Repeats every ${d.length > 1 ? `${d.slice(0, -1).join(', ')} and ${d.at(-1)}` : d[0]}`;
    }
    case 'month': return `Repeats on the ${nth(r.monthDay!)} of each month`;
    case 'year': return `Repeats every year on ${months[r.month!]} ${r.monthDay}`;
  }
}
