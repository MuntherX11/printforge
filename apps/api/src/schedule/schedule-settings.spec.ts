import { BadRequestException } from '@nestjs/common';
import { DEFAULT_SCHEDULE_SETTINGS } from '@printforge/types';
import { parseScheduleSettings, readScheduleSettings } from './schedule-settings';

/** Settings › Production (v2.20.0): forgiving to read, strict to write. */

const day = (o: Record<string, unknown> = {}) => ({ off: false, start: '07:00', end: '23:00', ...o });
const fullWeek = (f: (i: number) => Record<string, unknown> = () => ({})) => [0, 1, 2, 3, 4, 5, 6].map((i) => day(f(i)));

function refused(body: unknown, message: RegExp) {
  try {
    parseScheduleSettings(body, DEFAULT_SCHEDULE_SETTINGS);
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    expect((e as Error).message).toMatch(message);
    return;
  }
  throw new Error('expected a 400');
}

describe('reading the stored settings', () => {
  it('nothing stored, or not JSON: the defaults', () => {
    expect(readScheduleSettings(null)).toEqual(DEFAULT_SCHEDULE_SETTINGS);
    expect(readScheduleSettings('{oops')).toEqual(DEFAULT_SCHEDULE_SETTINGS);
    expect(readScheduleSettings('[]')).toEqual(DEFAULT_SCHEDULE_SETTINGS);
  });

  it('keeps what is valid and falls back field by field', () => {
    const s = readScheduleSettings(JSON.stringify({
      timeZone: 'Nowhere/City', changeoverMinutes: 15, defaultTimeFactorPct: 9999, defaultFailurePct: 8,
      finishBeforeDueHours: 24, assemblyMinutesPerUnit: -1,
      week: fullWeek((i) => (i === 5 ? { off: true } : i === 2 ? { start: '20:00', end: '08:00' } : {})),
    }));
    expect(s.timeZone).toBe('Asia/Muscat');
    expect(s.changeoverMinutes).toBe(15);
    expect(s.defaultTimeFactorPct).toBe(100);
    expect(s.defaultFailurePct).toBe(8);
    expect(s.finishBeforeDueHours).toBe(24);
    expect(s.assemblyMinutesPerUnit).toBe(5);
    expect(s.week[5].off).toBe(true);
    expect(s.week[2]).toEqual(DEFAULT_SCHEDULE_SETTINGS.week[2]);
  });

  it('never hands out the shared default object', () => {
    const s = readScheduleSettings(null);
    s.week[0].off = true;
    expect(DEFAULT_SCHEDULE_SETTINGS.week[0].off).toBe(false);
  });
});

describe('saving the settings (PUT)', () => {
  it('applies the keys given and keeps the rest', () => {
    const s = parseScheduleSettings({ changeoverMinutes: 20, timeZone: ' Europe/London ', finishBeforeDueHours: '36', assemblyMinutesPerUnit: 7.25 }, DEFAULT_SCHEDULE_SETTINGS);
    expect(s).toMatchObject({ changeoverMinutes: 20, timeZone: 'Europe/London', finishBeforeDueHours: 36, assemblyMinutesPerUnit: 7.3, defaultFailurePct: 5 });
    expect(s.week).toEqual(DEFAULT_SCHEDULE_SETTINGS.week);
  });

  it('the hand-work charge is money: kept to three decimals', () => {
    expect(parseScheduleSettings({ assemblyChargePerUnit: 0.0125 }, DEFAULT_SCHEDULE_SETTINGS).assemblyChargePerUnit).toBe(0.013);
    expect(readScheduleSettings(JSON.stringify({ assemblyChargePerUnit: 0.02 })).assemblyChargePerUnit).toBe(0.02);
    expect(readScheduleSettings(JSON.stringify({ assemblyChargePerUnit: 11 })).assemblyChargePerUnit).toBe(DEFAULT_SCHEDULE_SETTINGS.assemblyChargePerUnit);
  });

  it('a full week, with "24:00" kept as 23:59', () => {
    const s = parseScheduleSettings({ week: fullWeek((i) => (i === 6 ? { off: true } : { end: '24:00' })) }, DEFAULT_SCHEDULE_SETTINGS);
    expect(s.week[0]).toEqual({ off: false, start: '07:00', end: '23:59' });
    expect(s.week[6].off).toBe(true);
  });

  it('refuses unknown keys, at the top and in a day', () => {
    refused({ hacked: 1 }, /"hacked" is not a production setting/);
    refused({ week: fullWeek((i) => (i === 1 ? { lunch: '12:00' } : {})) }, /Monday: "lunch" is not a setting of a day/);
    refused('nope', /as an object/);
  });

  it('refuses a zone the server does not know', () => {
    refused({ timeZone: 'Mars/Olympus' }, /time zone/);
    refused({ timeZone: 'x'.repeat(65) }, /time zone/);
  });

  it('refuses a week that is not seven days, bad times, or an end before the start', () => {
    refused({ week: fullWeek().slice(0, 6) }, /seven days/);
    refused({ week: fullWeek((i) => (i === 3 ? { start: '7am' } : {})) }, /Wednesday: the start time/);
    refused({ week: fullWeek((i) => (i === 0 ? { start: '18:00', end: '09:00' } : {})) }, /Sunday: the end time must be after/);
    refused({ week: fullWeek((i) => (i === 0 ? { off: 'yes' } : {})) }, /"off" must be true or false/);
  });

  it('refuses a week with every day off', () => {
    refused({ week: fullWeek(() => ({ off: true })) }, /at least one working day/);
  });

  it('bounds every number, and refuses what is not a number', () => {
    refused({ changeoverMinutes: 241 }, /from 0 to 240/);
    refused({ changeoverMinutes: -1 }, /from 0 to 240/);
    refused({ defaultTimeFactorPct: 49 }, /from 50 to 300/);
    refused({ defaultFailurePct: 51 }, /from 0 to 50/);
    refused({ finishBeforeDueHours: 337 }, /from 0 to 336/);
    refused({ assemblyMinutesPerUnit: 121 }, /from 0 to 120/);
    refused({ assemblyChargePerUnit: 10.001 }, /hand-work charge per unit must be a number from 0 to 10/);
    refused({ changeoverMinutes: Number.NaN }, /changeover/);
    refused({ changeoverMinutes: Infinity }, /changeover/);
    refused({ changeoverMinutes: '' }, /changeover/);
    refused({ changeoverMinutes: true }, /changeover/);
  });
});
