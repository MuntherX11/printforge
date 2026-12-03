import { BadRequestException } from '@nestjs/common';
import { DEFAULT_SCHEDULE_SETTINGS, minutesOfDay, SCHEDULE_BOUNDS, type ScheduleSettings, type WorkingDay } from '@printforge/types';
import { isTimeZone } from './shop-time';

/**
 * Settings › Production (v2.20.0), stored as JSON in one SystemSetting
 * (`production.schedule`). Reading is forgiving: a stored field that is
 * missing or wrong falls back to its default, so a bad row never breaks the
 * schedule. Writing is strict: the body is parsed key by key against an
 * allowlist, every number bounded, and the error says what to fix.
 */

export const SCHEDULE_SETTINGS_KEY = 'production.schedule';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ALLOWED_KEYS = new Set(['timeZone', 'week', 'changeoverMinutes', 'defaultTimeFactorPct', 'defaultFailurePct', 'finishBeforeDueHours', 'assemblyMinutesPerUnit', 'assemblyChargePerUnit']);
const DAY_KEYS = new Set(['off', 'start', 'end']);
const MAX_ZONE_LENGTH = 64;

const defaults = (): ScheduleSettings => ({ ...DEFAULT_SCHEDULE_SETTINGS, week: DEFAULT_SCHEDULE_SETTINGS.week.map((d) => ({ ...d })) });
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** "24:00" is accepted as the end of the day and kept as "23:59". */
function normaliseTime(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (s === '24:00') return '23:59';
  return minutesOfDay(s) === null ? null : s;
}

function dayIsValid(d: WorkingDay): boolean {
  const start = minutesOfDay(d.start);
  const end = minutesOfDay(d.end);
  return start !== null && end !== null && end > start;
}

const inRange = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

/** The stored row read back; anything unusable is the default. */
export function readScheduleSettings(raw: string | null | undefined): ScheduleSettings {
  const out = defaults();
  if (!raw) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!isObject(parsed)) return out;
  if (typeof parsed.timeZone === 'string' && parsed.timeZone.length <= MAX_ZONE_LENGTH && isTimeZone(parsed.timeZone)) out.timeZone = parsed.timeZone;
  if (Array.isArray(parsed.week) && parsed.week.length === 7) {
    out.week = parsed.week.map((d, i) => {
      if (!isObject(d)) return out.week[i];
      const day: WorkingDay = { off: d.off === true, start: normaliseTime(d.start) ?? '', end: normaliseTime(d.end) ?? '' };
      return dayIsValid(day) ? day : out.week[i];
    });
  }
  const c = SCHEDULE_BOUNDS.changeoverMinutes;
  if (inRange(parsed.changeoverMinutes, c.min, c.max)) out.changeoverMinutes = parsed.changeoverMinutes;
  const f = SCHEDULE_BOUNDS.timeFactorPct;
  if (inRange(parsed.defaultTimeFactorPct, f.min, f.max)) out.defaultTimeFactorPct = parsed.defaultTimeFactorPct;
  const r = SCHEDULE_BOUNDS.failurePct;
  if (inRange(parsed.defaultFailurePct, r.min, r.max)) out.defaultFailurePct = parsed.defaultFailurePct;
  const h = SCHEDULE_BOUNDS.finishBeforeDueHours;
  if (inRange(parsed.finishBeforeDueHours, h.min, h.max)) out.finishBeforeDueHours = parsed.finishBeforeDueHours;
  const a = SCHEDULE_BOUNDS.assemblyMinutesPerUnit;
  if (inRange(parsed.assemblyMinutesPerUnit, a.min, a.max)) out.assemblyMinutesPerUnit = parsed.assemblyMinutesPerUnit;
  const ch = SCHEDULE_BOUNDS.assemblyChargePerUnit;
  if (inRange(parsed.assemblyChargePerUnit, ch.min, ch.max)) out.assemblyChargePerUnit = parsed.assemblyChargePerUnit;
  return out;
}

function parseNumber(v: unknown, label: string, min: number, max: number, decimals = 1): number {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!inRange(n, min, max)) throw new BadRequestException(`${label} must be a number from ${min} to ${max}`);
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

function parseDay(raw: unknown, i: number): WorkingDay {
  const name = DAY_NAMES[i];
  if (!isObject(raw)) throw new BadRequestException(`${name}: give "off", "start" and "end"`);
  const unknown = Object.keys(raw).find((k) => !DAY_KEYS.has(k));
  if (unknown) throw new BadRequestException(`${name}: "${unknown}" is not a setting of a day`);
  if (raw.off !== undefined && typeof raw.off !== 'boolean') throw new BadRequestException(`${name}: "off" must be true or false`);
  const start = normaliseTime(raw.start);
  const end = normaliseTime(raw.end);
  if (start === null) throw new BadRequestException(`${name}: the start time must look like 07:00`);
  if (end === null) throw new BadRequestException(`${name}: the end time must look like 23:00`);
  if (minutesOfDay(end)! <= minutesOfDay(start)!) throw new BadRequestException(`${name}: the end time must be after the start time`);
  return { off: raw.off === true, start, end };
}

/**
 * A PUT body applied to the current settings. Every key is optional; a key
 * that is not a setting is refused, as is a week where every day is off.
 */
export function parseScheduleSettings(body: unknown, current: ScheduleSettings): ScheduleSettings {
  if (!isObject(body)) throw new BadRequestException('Send the production settings as an object');
  const unknown = Object.keys(body).find((k) => !ALLOWED_KEYS.has(k));
  if (unknown) throw new BadRequestException(`"${unknown}" is not a production setting`);
  const out: ScheduleSettings = { ...current, week: current.week.map((d) => ({ ...d })) };

  if (body.timeZone !== undefined) {
    const zone = typeof body.timeZone === 'string' ? body.timeZone.trim() : '';
    if (!zone || zone.length > MAX_ZONE_LENGTH || !isTimeZone(zone)) {
      throw new BadRequestException('The time zone is not one the server knows — use a name like Asia/Muscat');
    }
    out.timeZone = zone;
  }
  if (body.week !== undefined) {
    if (!Array.isArray(body.week) || body.week.length !== 7) throw new BadRequestException('The week must have seven days, Sunday first');
    out.week = body.week.map(parseDay);
    if (out.week.every((d) => d.off)) throw new BadRequestException('Keep at least one working day — otherwise no plate could ever be started');
  }
  const c = SCHEDULE_BOUNDS.changeoverMinutes;
  if (body.changeoverMinutes !== undefined) out.changeoverMinutes = parseNumber(body.changeoverMinutes, 'The changeover time (minutes)', c.min, c.max);
  const f = SCHEDULE_BOUNDS.timeFactorPct;
  if (body.defaultTimeFactorPct !== undefined) out.defaultTimeFactorPct = parseNumber(body.defaultTimeFactorPct, 'The default time factor (%)', f.min, f.max);
  const r = SCHEDULE_BOUNDS.failurePct;
  if (body.defaultFailurePct !== undefined) out.defaultFailurePct = parseNumber(body.defaultFailurePct, 'The default failure rate (%)', r.min, r.max);
  const h = SCHEDULE_BOUNDS.finishBeforeDueHours;
  if (body.finishBeforeDueHours !== undefined) out.finishBeforeDueHours = parseNumber(body.finishBeforeDueHours, 'Ready before the due date (hours)', h.min, h.max);
  const a = SCHEDULE_BOUNDS.assemblyMinutesPerUnit;
  if (body.assemblyMinutesPerUnit !== undefined) out.assemblyMinutesPerUnit = parseNumber(body.assemblyMinutesPerUnit, 'Assembly time per unit (minutes)', a.min, a.max);
  const ch = SCHEDULE_BOUNDS.assemblyChargePerUnit;
  // Money: three decimals, as every price.
  if (body.assemblyChargePerUnit !== undefined) out.assemblyChargePerUnit = parseNumber(body.assemblyChargePerUnit, 'The hand-work charge per unit', ch.min, ch.max, 3);
  return out;
}
