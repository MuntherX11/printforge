import { DEFAULT_SCHEDULE_SETTINGS, type ScheduleSettings } from '@printforge/types';
import { addWorkingMinutes, dueDeadline, isTimeZone, localTime, nextStartable, NoWorkingHoursError, windowOf, zonedInstant } from './shop-time';

/**
 * The shop's clock (v2.20.0). The server runs in UTC; every check here is in
 * the shop's zone. 2026-12-03 is a Thursday; Muscat is UTC+4 all year.
 */

const MUSCAT = (local: string) => Date.parse(`${local}:00+04:00`);
const iso = (t: number) => new Date(t).toISOString();
const settings = (o: Partial<ScheduleSettings> = {}): ScheduleSettings => ({ ...DEFAULT_SCHEDULE_SETTINGS, ...o });
const week = (f: (d: number) => { off?: boolean; start?: string; end?: string }) =>
  [0, 1, 2, 3, 4, 5, 6].map((d) => ({ off: false, start: '07:00', end: '23:00', ...f(d) }));

describe('the shop clock', () => {
  it('reads the local date, weekday and time in the shop zone, not the process zone', () => {
    // 21:30 UTC on Wednesday is 01:30 on Thursday in Muscat.
    const l = localTime(Date.parse('2026-12-02T21:30:00Z'), 'Asia/Muscat');
    expect(l).toMatchObject({ year: 2026, month: 12, day: 3, weekday: 4 });
    expect(l.minuteOfDay).toBeCloseTo(90);
  });

  it('turns a local date and time back into the instant, also across a clock change', () => {
    expect(iso(zonedInstant(2026, 12, 3, 7 * 60, 'Asia/Muscat'))).toBe('2026-12-03T03:00:00.000Z');
    // London: GMT in winter, BST (UTC+1) in summer.
    expect(iso(zonedInstant(2026, 1, 15, 9 * 60, 'Europe/London'))).toBe('2026-01-15T09:00:00.000Z');
    expect(iso(zonedInstant(2026, 7, 15, 9 * 60, 'Europe/London'))).toBe('2026-07-15T08:00:00.000Z');
  });

  it('a local time in the hour skipped when clocks go forward lands just after the gap, never an hour early', () => {
    // New York, 8 Mar 2026: 02:00 EST jumps to 03:00 EDT; 02:30 does not exist.
    const t = zonedInstant(2026, 3, 8, 2 * 60 + 30, 'America/New_York');
    expect(iso(t)).toBe('2026-03-08T07:30:00.000Z'); // 03:30 EDT
    // Just around the change, real times are exact.
    expect(iso(zonedInstant(2026, 3, 8, 60 + 30, 'America/New_York'))).toBe('2026-03-08T06:30:00.000Z'); // 01:30 EST
    expect(iso(zonedInstant(2026, 3, 8, 6 * 60, 'America/New_York'))).toBe('2026-03-08T10:00:00.000Z'); // 06:00 EDT
    // Fall back (1 Nov 2026): 01:30 happens twice; one of them is taken, consistently.
    expect(localTime(zonedInstant(2026, 11, 1, 90, 'America/New_York'), 'America/New_York').minuteOfDay).toBeCloseTo(90);
  });

  it('a day that opens inside the gap opens just after it', () => {
    const ny = { ...DEFAULT_SCHEDULE_SETTINGS, timeZone: 'America/New_York', week: week(() => ({ start: '02:30' })) };
    expect(iso(nextStartable(Date.parse('2026-03-08T06:00:00Z'), ny))).toBe('2026-03-08T07:30:00.000Z');
  });

  it('knows real zones only', () => {
    expect(isTimeZone('Asia/Muscat')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
  });

  it('a day off, or an end of 23:59, shapes the window', () => {
    const s = settings({ week: week((d) => (d === 5 ? { off: true } : d === 4 ? { end: '23:59' } : {})) });
    expect(windowOf(s, 5)).toBeNull();
    expect(windowOf(s, 4)).toEqual({ start: 420, end: 1440 });
    expect(windowOf(s, 3)).toEqual({ start: 420, end: 1380 });
  });
});

describe('nextStartable: when the next plate may be started', () => {
  const s = settings();

  it('inside working hours: now', () => {
    expect(nextStartable(MUSCAT('2026-12-03T10:00'), s)).toBe(MUSCAT('2026-12-03T10:00'));
  });

  it('before the day opens: when it opens', () => {
    expect(nextStartable(MUSCAT('2026-12-03T05:12'), s)).toBe(MUSCAT('2026-12-03T07:00'));
  });

  it('after the last start of the day: the next morning (the window end is not a start)', () => {
    expect(nextStartable(MUSCAT('2026-12-03T23:00'), s)).toBe(MUSCAT('2026-12-04T07:00'));
    expect(nextStartable(MUSCAT('2026-12-04T02:00'), s)).toBe(MUSCAT('2026-12-04T07:00'));
  });

  it('skips days off, several in a row', () => {
    // Friday and Saturday off: Thursday night goes to Sunday morning.
    const weekend = settings({ week: week((d) => (d === 5 || d === 6 ? { off: true } : {})) });
    expect(nextStartable(MUSCAT('2026-12-03T23:30'), weekend)).toBe(MUSCAT('2026-12-06T07:00'));
    expect(nextStartable(MUSCAT('2026-12-05T12:00'), weekend)).toBe(MUSCAT('2026-12-06T07:00'));
  });

  it('a day with its own hours', () => {
    const late = settings({ week: week((d) => (d === 5 ? { start: '14:00', end: '18:00' } : {})) });
    expect(nextStartable(MUSCAT('2026-12-04T08:00'), late)).toBe(MUSCAT('2026-12-04T14:00'));
    expect(nextStartable(MUSCAT('2026-12-04T18:00'), late)).toBe(MUSCAT('2026-12-05T07:00'));
  });

  it('an end of 23:59 lets a plate start right up to midnight', () => {
    const s2 = settings({ week: week(() => ({ end: '23:59' })) });
    expect(nextStartable(MUSCAT('2026-12-03T23:59'), s2)).toBe(MUSCAT('2026-12-03T23:59'));
  });

  it('every day off: a plain error, never a loop', () => {
    expect(() => nextStartable(MUSCAT('2026-12-03T10:00'), settings({ week: week(() => ({ off: true })) }))).toThrow(NoWorkingHoursError);
  });

  it('works in a zone with a clock change', () => {
    const london = settings({ timeZone: 'Europe/London' });
    // 29 Mar 2026: clocks go forward at 01:00 GMT. 06:30 UTC is 07:30 BST: open.
    expect(iso(nextStartable(Date.parse('2026-03-29T05:30:00Z'), london))).toBe('2026-03-29T06:00:00.000Z');
  });
});

describe('dueDeadline: a date means the end of that day in the shop', () => {
  it('a date-only due date (00:00 UTC) is late after the local end of that day', () => {
    expect(iso(dueDeadline(Date.parse('2026-12-05T00:00:00Z'), 'Asia/Muscat')!)).toBe('2026-12-05T19:59:59.999Z');
  });

  it('a due date with a time is taken as it is; none is none', () => {
    expect(dueDeadline(Date.parse('2026-12-05T10:30:00Z'), 'Asia/Muscat')).toBe(Date.parse('2026-12-05T10:30:00Z'));
    expect(dueDeadline(null, 'Asia/Muscat')).toBeNull();
  });
});

describe('addWorkingMinutes: hand work only in working hours', () => {
  const s = settings();

  it('inside the day: plain addition; none: the same moment', () => {
    expect(addWorkingMinutes(MUSCAT('2026-12-03T10:00'), 50, s)).toBe(MUSCAT('2026-12-03T10:50'));
    expect(addWorkingMinutes(MUSCAT('2026-12-03T02:00'), 0, s)).toBe(MUSCAT('2026-12-03T02:00'));
  });

  it('printing done at night: the work starts when hours open', () => {
    expect(addWorkingMinutes(MUSCAT('2026-12-03T02:00'), 30, s)).toBe(MUSCAT('2026-12-03T07:30'));
  });

  it('work that does not fit the day carries over to the next working day, skipping days off', () => {
    const weekend = settings({ week: week((d) => (d === 5 || d === 6 ? { off: true } : {})) });
    // Thursday 22:00 + 120 min: 60 today (to 23:00), 60 on Sunday from 07:00.
    expect(addWorkingMinutes(MUSCAT('2026-12-03T22:00'), 120, weekend)).toBe(MUSCAT('2026-12-06T08:00'));
  });

  it('more than a whole day of work spans several days', () => {
    // 16 h a day: 20 h from Thursday 07:00 ends Friday 11:00.
    expect(addWorkingMinutes(MUSCAT('2026-12-03T07:00'), 20 * 60, s)).toBe(MUSCAT('2026-12-04T11:00'));
  });
});
