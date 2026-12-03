// Production schedule (v2.20.0): the timeline's layout maths, adapted from the
// owner's order-time calculator. One block per shop day, a row per printer,
// bands where no plate is started (night, days off), plates as segments cut at
// day boundaries. Plain functions, no React; all times in ms.

import { SCHEDULE_BOUNDS, minutesOfDay, type ScheduleSettings, type ScheduledPlateDto } from '@printforge/types';
import { dayStartOf, formatDateOnly, formatDay, ms, nextDayStart, wallToInstant, zonedParts } from './schedule-time';

/** A shaded part of a day: no plate is started in it. */
export interface Band {
  leftPct: number;
  widthPct: number;
  kind: 'night' | 'off';
}

export interface DayBlock {
  /** Midnight (shop time) and the next midnight: 23 or 25 h on a clock-change day. */
  start: number;
  end: number;
  /** "Thu 4 Dec" */
  label: string;
  off: boolean;
  bands: Band[];
  /** Where "now" falls in this day, or null. */
  nowPct: number | null;
}

/** A plate's part inside one day. */
export interface Segment {
  plate: ScheduledPlateDto;
  leftPct: number;
  widthPct: number;
  /** The plate began on an earlier day / runs into the next one. */
  contLeft: boolean;
  contRight: boolean;
}

/** More day blocks than this are cut off (a note says so). */
export const MAX_DAYS = 21;

/** Hour ticks over a day. */
export const TICK_HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24] as const;

const pct = (x: number, day: { start: number; end: number }) =>
  Math.min(100, Math.max(0, ((x - day.start) / (day.end - day.start)) * 100));

/** The shaded bands of one day from the week settings. */
export function bandsFor(dayStart: number, dayEnd: number, settings: ScheduleSettings): { off: boolean; bands: Band[] } {
  const tz = settings.timeZone;
  const p = zonedParts(dayStart + 6 * 3_600_000, tz);
  const wd = settings.week?.[p.weekday];
  const day = { start: dayStart, end: dayEnd };
  if (!wd || wd.off) return { off: true, bands: [{ leftPct: 0, widthPct: 100, kind: 'off' }] };
  const from = minutesOfDay(wd.start);
  const to = minutesOfDay(wd.end);
  if (from === null || to === null || to <= from) return { off: true, bands: [{ leftPct: 0, widthPct: 100, kind: 'off' }] };
  const open = pct(wallToInstant(p.year, p.month, p.day, from, tz), day);
  const close = pct(wallToInstant(p.year, p.month, p.day, to, tz), day);
  const bands: Band[] = [];
  if (open > 0) bands.push({ leftPct: 0, widthPct: open, kind: 'night' });
  if (close < 100) bands.push({ leftPct: close, widthPct: 100 - close, kind: 'night' });
  return { off: false, bands };
}

/**
 * The day blocks from the day holding `from` to the day holding `to` (at most
 * MAX_DAYS; `truncated` says more were left out).
 */
export function buildDays(from: number, to: number, now: number, settings: ScheduleSettings): { days: DayBlock[]; truncated: boolean } {
  const tz = settings.timeZone;
  const days: DayBlock[] = [];
  if (!Number.isFinite(from) || !Number.isFinite(to)) return { days, truncated: false };
  let start = dayStartOf(Math.min(from, to), tz);
  const last = Math.max(from, to);
  while (start <= last && days.length < MAX_DAYS) {
    const end = nextDayStart(start, tz);
    if (!(end > start)) break;
    const { off, bands } = bandsFor(start, end, settings);
    days.push({
      start, end, label: formatDay(start, tz), off, bands,
      nowPct: now >= start && now < end ? pct(now, { start, end }) : null,
    });
    start = end;
  }
  return { days, truncated: start <= last };
}

/** The plates of one printer inside one day, cut at the day's edges. */
export function segmentsFor(plates: ReadonlyArray<ScheduledPlateDto>, printerId: string, day: DayBlock): Segment[] {
  const out: Segment[] = [];
  for (const plate of plates) {
    if (plate.printerId !== printerId) continue;
    const s = ms(plate.start);
    const e = ms(plate.end);
    if (!(e > s) || e <= day.start || s >= day.end) continue;
    const left = pct(Math.max(s, day.start), day);
    const right = pct(Math.min(e, day.end), day);
    out.push({ plate, leftPct: left, widthPct: Math.max(0.4, right - left), contLeft: s < day.start, contRight: e > day.end });
  }
  return out;
}

/** The time the timeline covers: from now (or the earliest plate) to the last plate's end. */
export function timelineSpan(plates: ReadonlyArray<ScheduledPlateDto>, now: number): { from: number; to: number } | null {
  let from = now;
  let to = -Infinity;
  for (const p of plates) {
    const s = ms(p.start);
    const e = ms(p.end);
    if (Number.isFinite(s)) from = Math.min(from, s);
    if (Number.isFinite(e)) to = Math.max(to, e);
  }
  if (!Number.isFinite(to)) return null;
  return { from, to: Math.max(to - 1, from) };
}

/** Segment colours, from colours the app already uses; white text reads on each. */
export const ORDER_FILLS: readonly string[] = [
  'bg-brand-600', 'bg-green-600', 'bg-purple-600', 'bg-amber-600', 'bg-brand-800',
  'bg-green-800', 'bg-purple-800', 'bg-amber-800', 'bg-gray-600', 'bg-brand-400',
];
/** Plates of no order (stock jobs). */
export const NO_ORDER_FILL = 'bg-gray-500';
/** Other orders' plates behind one order's timeline. */
export const OTHER_ORDER_FILL = 'bg-gray-300 text-gray-700 dark:bg-gray-600 dark:text-gray-200';

/** A colour per order, by when its first plate starts, so neighbours differ. */
export function orderColours(plates: ReadonlyArray<ScheduledPlateDto>): Map<string, string> {
  const firsts = new Map<string, number>();
  for (const p of plates) {
    if (!p.orderId) continue;
    const s = ms(p.start);
    const prev = firsts.get(p.orderId);
    if (prev === undefined || s < prev) firsts.set(p.orderId, s);
  }
  const ids = [...firsts.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(e => e[0]);
  return new Map(ids.map((id, i) => [id, ORDER_FILLS[i % ORDER_FILLS.length]]));
}

export const fillOf = (colours: Map<string, string>, p: ScheduledPlateDto): string =>
  (p.orderId && colours.get(p.orderId)) || NO_ORDER_FILL;

/** The printers that have a plate in the list, in the given printer order. */
export function printersWithPlates<P extends { id: string }>(printers: ReadonlyArray<P>, plates: ReadonlyArray<ScheduledPlateDto>): P[] {
  const used = new Set(plates.map(p => p.printerId));
  return printers.filter(p => used.has(p.id));
}

/** Plates sorted as the table lists them: by printer order, then start. */
export function sortForTable(plates: ReadonlyArray<ScheduledPlateDto>, printerOrder: ReadonlyArray<string>): ScheduledPlateDto[] {
  const rank = new Map(printerOrder.map((id, i) => [id, i]));
  return [...plates].sort((a, b) =>
    (rank.get(a.printerId) ?? 1e9) - (rank.get(b.printerId) ?? 1e9) || ms(a.start) - ms(b.start));
}

/** The text on a segment: "Dress ×10 2/3". */
export const segmentText = (p: ScheduledPlateDto) => (p.of > 1 ? `${p.label} ${p.seq}/${p.of}` : p.label);

/** "Takes 112% of the slicer time (from 14 prints)" / "(standard setting)". */
export function factorText(p: { timeFactor: number; timeFactorSource: 'HISTORY' | 'DEFAULT'; timeSamples: number }): string {
  const v = `Takes ${Math.round(p.timeFactor * 100)}% of the slicer time`;
  if (p.timeFactorSource === 'HISTORY') return `${v} (from ${p.timeSamples} ${p.timeSamples === 1 ? 'print' : 'prints'})`;
  return `${v} (standard setting — ${Math.min(p.timeSamples, SCHEDULE_BOUNDS.minTimeSamples)} of ${SCHEDULE_BOUNDS.minTimeSamples} prints needed so far)`;
}

/** "Fails 4% (from 52)" / "(standard setting)". */
export function failureText(p: { failureRate: number; failureSource: 'HISTORY' | 'DEFAULT'; failureSamples: number }): string {
  const v = `Fails ${Math.round(p.failureRate * 100)}%`;
  if (p.failureSource === 'HISTORY') return `${v} (from ${p.failureSamples})`;
  return `${v} (standard setting — ${Math.min(p.failureSamples, SCHEDULE_BOUNDS.minFailureSamples)} of ${SCHEDULE_BOUNDS.minFailureSamples} finished prints so far)`;
}

/** How an order stands against its due date: on target, inside the safety margin, late. */
export type ReadyTone = 'ok' | 'warn' | 'late';

/** "2 days", "1 day", "20 h", "40 min". */
export function spanText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m >= 24 * 60) { const d = Math.floor(m / (24 * 60)); return `${d} ${d === 1 ? 'day' : 'days'}`; }
  if (m >= 60) return `${Math.floor(m / 60)} h`;
  return `${m} min`;
}

/**
 * The status line under "Ready by": null without a due date or a ready time.
 * `marginHours` is settings.finishBeforeDueHours.
 */
export function readyStatus(
  o: { dueDate: string | null; deadline: string | null; readyBy: string | null; pastTarget: boolean; late: boolean },
  marginHours: number,
): { tone: ReadyTone; text: string } | null {
  const due = ms(o.dueDate);
  const ready = ms(o.readyBy);
  if (!Number.isFinite(due) || !Number.isFinite(ready)) return null;
  // The state is the API's; the due DATE is date-only (00:00 UTC), so it is read in UTC.
  if (o.late) return { tone: 'late', text: `Late — due ${formatDateOnly(due)}` };
  const deadline = ms(o.deadline);
  if (!Number.isFinite(deadline)) return null;
  const before = spanText((deadline - ready) / 60_000);
  if (o.pastTarget) return { tone: 'warn', text: `Inside the ${marginHours}-hour margin — ready ${before} before it's due` };
  return { tone: 'ok', text: `On target — ${before} before it's due` };
}

/** Text colours for a tone, from the app's existing success / warning / danger colours. */
export const TONE_TEXT: Record<ReadyTone, string> = {
  ok: 'text-gray-600 dark:text-gray-300',
  warn: 'font-medium text-amber-700 dark:text-amber-300',
  late: 'font-medium text-red-600 dark:text-red-400',
};

/** Order id → its tone when it is not on target (for outlines on the timeline). */
export function orderTones(orders: ReadonlyArray<{ orderId: string; pastTarget: boolean; late: boolean }>): Map<string, ReadyTone> {
  const out = new Map<string, ReadyTone>();
  for (const o of orders) if (o.late) out.set(o.orderId, 'late'); else if (o.pastTarget) out.set(o.orderId, 'warn');
  return out;
}

/** The outline of a plate: red when it or its order is late, amber when its order is past target. */
export function outlineOf(p: ScheduledPlateDto, tones?: Map<string, ReadyTone>): string {
  const t = p.late ? 'late' : p.orderId ? tones?.get(p.orderId) : undefined;
  if (t === 'late') return 'ring-2 ring-inset ring-red-600 dark:ring-red-400';
  if (t === 'warn') return 'ring-2 ring-inset ring-amber-500 dark:ring-amber-300';
  return '';
}
