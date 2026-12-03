import { minutesOfDay, type ScheduleSettings, type Weekday } from '@printforge/types';

/**
 * Clock and calendar of the shop (v2.20.0). The server runs in UTC; every
 * weekday and time of day here is read in `settings.timeZone` through Intl,
 * never in the process zone. Pure; all instants are epoch milliseconds.
 */

export const MINUTE = 60_000;
const DAY_MIN = 24 * 60;

/** Thrown when no day of the week has working hours: nothing can ever be started. */
export class NoWorkingHoursError extends Error {
  constructor() {
    super('No working hours are set — open Settings › Production and mark at least one day as a working day');
  }
}

/** A local calendar date and time in the shop's zone. */
export interface LocalTime {
  year: number;
  /** 1..12 */
  month: number;
  day: number;
  weekday: Weekday;
  /** Minutes after local midnight, with seconds as a fraction. */
  minuteOfDay: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterOf(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True when Intl knows the zone (the settings parser's check). */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The shop's calendar date, weekday and time of day at `t`. */
export function localTime(t: number, timeZone: string): LocalTime {
  const parts: Record<string, number> = {};
  for (const p of formatterOf(timeZone).formatToParts(new Date(t))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  const hour = parts.hour === 24 ? 0 : parts.hour;
  // The weekday of a calendar date does not depend on the zone: read it from the date itself.
  const weekday = new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay() as Weekday;
  const ms = ((t % MINUTE) + MINUTE) % MINUTE;
  return { year: parts.year, month: parts.month, day: parts.day, weekday, minuteOfDay: hour * 60 + parts.minute + parts.second / 60 + (ms % 1000) / MINUTE };
}

/** The zone's offset from UTC at `t`, in milliseconds (local − UTC). */
function offsetAt(t: number, timeZone: string): number {
  const l = localTime(t, timeZone);
  const asUtc = Date.UTC(l.year, l.month - 1, l.day) + Math.round(l.minuteOfDay * MINUTE);
  return asUtc - t;
}

/**
 * The instant of a local date and time. A time that does not exist (the hour
 * skipped when clocks go forward) lands just after the gap.
 */
export function zonedInstant(year: number, month: number, day: number, minuteOfDay: number, timeZone: string): number {
  const wall = Date.UTC(year, month - 1, day) + minuteOfDay * MINUTE;
  const first = wall - offsetAt(wall, timeZone);
  // A second pass settles the offset when the first guess fell on the other side of a change.
  const second = wall - offsetAt(first, timeZone);
  const shows = (t: number) => t + offsetAt(t, timeZone) === wall;
  if (shows(second)) return second;
  if (shows(first)) return first;
  // Neither shows the wall time: it falls in the hour skipped when clocks go forward. The
  // later pass lands just after the gap (02:30 → 03:30), never an hour early.
  return Math.max(first, second);
}

/** The working window of one weekday in minutes after midnight, or null when it is a day off. */
export function windowOf(settings: Pick<ScheduleSettings, 'week'>, weekday: Weekday): { start: number; end: number } | null {
  const day = settings.week[weekday];
  if (!day || day.off) return null;
  const start = minutesOfDay(day.start);
  let end = minutesOfDay(day.end);
  if (start === null || end === null) return null;
  // "23:59" means the day's end: a plate may still be started up to midnight.
  if (end === DAY_MIN - 1) end = DAY_MIN;
  return end > start ? { start, end } : null;
}

export function hasWorkingHours(settings: Pick<ScheduleSettings, 'week'>): boolean {
  return ([0, 1, 2, 3, 4, 5, 6] as Weekday[]).some((d) => windowOf(settings, d) !== null);
}

/**
 * The earliest moment at or after `t` at which a plate may be started: `t`
 * itself when it falls inside its day's working window, else the start of the
 * next working day (days off skipped). Throws NoWorkingHoursError when no day
 * of the week has hours.
 */
export function nextStartable(t: number, settings: Pick<ScheduleSettings, 'week' | 'timeZone'>): number {
  const l = localTime(t, settings.timeZone);
  const today = windowOf(settings, l.weekday);
  if (today && l.minuteOfDay >= today.start && l.minuteOfDay < today.end) return t;
  if (today && l.minuteOfDay < today.start) return zonedInstant(l.year, l.month, l.day, today.start, settings.timeZone);
  for (let i = 1; i <= 7; i++) {
    const date = new Date(Date.UTC(l.year, l.month - 1, l.day + i));
    const w = windowOf(settings, date.getUTCDay() as Weekday);
    if (w) return zonedInstant(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), w.start, settings.timeZone);
  }
  throw new NoWorkingHoursError();
}

/**
 * The moment an order is late after. Order due dates are entered as a date
 * (stored at 00:00 UTC): such a date means the end of that day in the shop.
 * A due date with a time of day is taken as it is.
 */
export function dueDeadline(due: number | null, timeZone: string): number | null {
  if (due === null || !Number.isFinite(due)) return null;
  const d = new Date(due);
  if (d.getUTCHours() || d.getUTCMinutes() || d.getUTCSeconds() || d.getUTCMilliseconds()) return due;
  const next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
  return zonedInstant(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, timeZone) - 1;
}

/**
 * When `minutes` of hand work started at `t` is done, counting only minutes
 * inside the working windows (days off skipped). Work that would start outside
 * hours starts at the next startable moment. 0 minutes: `t` itself.
 */
export function addWorkingMinutes(t: number, minutes: number, settings: Pick<ScheduleSettings, 'week' | 'timeZone'>): number {
  if (!(minutes > 0) || !Number.isFinite(minutes)) return t;
  let left = minutes * MINUTE;
  let cur = t;
  // Bounded: at most one window a day, and a working day has at least one minute.
  for (let guard = 0; guard < 100_000; guard++) {
    cur = nextStartable(cur, settings);
    const l = localTime(cur, settings.timeZone);
    const w = windowOf(settings, l.weekday)!;
    const closes = zonedInstant(l.year, l.month, l.day, w.end, settings.timeZone);
    if (cur + left <= closes) return cur + left;
    left -= Math.max(0, closes - cur);
    cur = closes;
  }
  return cur + left;
}
