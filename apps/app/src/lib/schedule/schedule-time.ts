// Production schedule (v2.20.0): every date and time on the schedule screens is
// read in the SHOP's time zone (settings.timeZone), never the browser's. Plain
// functions, no React.

import type { Weekday } from '@printforge/types';

const MINUTE = 60_000;
const DAY = 86_400_000;

const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
export const WEEKDAY_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** A zone the browser knows; checked with Intl like the API does. */
export function isValidTimeZone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(tz: string): Intl.DateTimeFormat {
  const zone = isValidTimeZone(tz) ? tz : 'UTC';
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** The wall clock in the shop at instant `t` (ms). */
export interface ZonedParts {
  year: number;
  /** 1..12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: Weekday;
}

export function zonedParts(t: number, tz: string): ZonedParts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(tz).formatToParts(new Date(t))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  const hour = out.hour === 24 ? 0 : out.hour;
  const weekday = new Date(Date.UTC(out.year, out.month - 1, out.day)).getUTCDay() as Weekday;
  return { year: out.year, month: out.month, day: out.day, hour, minute: out.minute, second: out.second, weekday };
}

/** Shop wall time minus UTC at instant `t`, in ms. */
function offsetAt(t: number, tz: string): number {
  const p = zonedParts(t, tz);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(t / 1000) * 1000;
}

/**
 * The instant the shop's clock reads `minutes` after midnight on year/month/day
 * (day may overflow: day + 1 is the next calendar day).
 */
export function wallToInstant(year: number, month: number, day: number, minutes: number, tz: string): number {
  const guess = Date.UTC(year, month - 1, day, 0, minutes);
  const first = guess - offsetAt(guess, tz);
  const second = guess - offsetAt(first, tz);
  // Inside a spring-forward gap the two passes differ: the clock never reads that time,
  // so take the later one (just after the gap).
  return Math.max(first, second);
}

/** Midnight (shop time) of the day holding `t`. */
export function dayStartOf(t: number, tz: string): number {
  const p = zonedParts(t, tz);
  return wallToInstant(p.year, p.month, p.day, 0, tz);
}

/** Midnight of the next shop day after the day that starts at `dayStart`. */
export function nextDayStart(dayStart: number, tz: string): number {
  const p = zonedParts(dayStart + 12 * 60 * MINUTE, tz);
  return wallToInstant(p.year, p.month, p.day + 1, 0, tz);
}

/** A whole number per shop calendar day, for "how many days apart". */
function dayNumber(t: number, tz: string): number {
  const p = zonedParts(t, tz);
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "14:30" */
export function formatClock(t: number, tz: string): string {
  const p = zonedParts(t, tz);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** "Thu 4 Dec" */
export function formatDay(t: number, tz: string): string {
  const p = zonedParts(t, tz);
  return `${WEEKDAY_SHORT[p.weekday]} ${p.day} ${MONTH_SHORT[p.month - 1]}`;
}

/** "Wed 3 Dec" for a date-only value (stored as 00:00 UTC): read in UTC so no zone shifts the day. */
export function formatDateOnly(t: number): string {
  return formatDay(t, 'UTC');
}

/** "Today", "Tomorrow", "Yesterday" or "Thu 4 Dec". */
export function relativeDay(t: number, now: number, tz: string): string {
  const diff = dayNumber(t, tz) - dayNumber(now, tz);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return formatDay(t, tz);
}

/** "Today, 14:30", "Tomorrow, 07:10", "Thu 4 Dec, 09:00" — as the calculator wrote it. */
export function formatWhen(t: number, now: number, tz: string): string {
  return `${relativeDay(t, now, tz)}, ${formatClock(t, tz)}`;
}

/** An ISO time from the API as ms; NaN when missing or unreadable. */
export function ms(iso: string | null | undefined): number {
  return iso ? Date.parse(iso) : NaN;
}

/** Common shop zones for the settings list; any other IANA zone may be typed. */
export const COMMON_TIME_ZONES: readonly string[] = [
  'Asia/Muscat', 'Asia/Dubai', 'Asia/Riyadh', 'Asia/Qatar', 'Asia/Bahrain', 'Asia/Kuwait',
  'Africa/Cairo', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'Asia/Kolkata', 'UTC',
];
