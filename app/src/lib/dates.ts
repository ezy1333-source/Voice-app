import { DateTime } from 'luxon';

// Dates and times always use one chosen time zone (America/New_York unless
// changed in Settings), so reminders keep their clock time across daylight
// saving changes.

export const DEFAULT_TZ = 'America/New_York';

export const todayIn = (tz: string) => DateTime.now().setZone(tz).toISODate()!;
export const addDays = (ymd: string, n: number) => DateTime.fromISO(ymd).plus({ days: n }).toISODate()!;

export function niceDate(ymd: string | undefined, tz: string) {
  if (!ymd) return 'No date';
  const t = todayIn(tz);
  if (ymd === t) return 'Today';
  if (ymd === addDays(t, 1)) return 'Tomorrow';
  if (ymd === addDays(t, -1)) return 'Yesterday';
  return DateTime.fromISO(ymd).toFormat('ccc, LLL d');
}

export const niceTime = (utcIso: string, tz: string) => DateTime.fromISO(utcIso).setZone(tz).toFormat('h:mm a');

/** A local date and clock time in the chosen zone → UTC instant. */
export const localToUtc = (ymd: string, hour: number, minute: number, tz: string) =>
  DateTime.fromObject({ year: +ymd.slice(0, 4), month: +ymd.slice(5, 7), day: +ymd.slice(8, 10), hour, minute }, { zone: tz }).toUTC().toISO()!;

export function nextMonday(tz: string) {
  const d = DateTime.now().setZone(tz);
  return d.plus({ days: ((8 - d.weekday) % 7) || 7 }).toISODate()!;
}

export function greeting(tz: string) {
  const h = DateTime.now().setZone(tz).hour;
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

export const isValidZone = (tz: string) => DateTime.now().setZone(tz).isValid;
export const phoneZone = () => DateTime.local().zoneName;
