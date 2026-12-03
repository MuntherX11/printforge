import { SCHEDULE_BOUNDS, type MarginSource, type ScheduleSettings } from '@printforge/types';

/**
 * What each printer's own history says about it (v2.20.0): how much longer
 * than the slicer it really takes, and how often a plate fails. Pure; the
 * service reads the finished jobs of the last `historyDays`.
 *
 *  - Time factor: per finished job, real minutes (printDuration, seconds, set
 *    by the printer bridges) over planned minutes (Σ plateMinutes × plateCount);
 *    the median of the latest 30, clamped to [0.5, 3.0].
 *  - Failure rate: failed / (completed + failed), clamped to [0, 0.5].
 *
 * Jobs made from one shared order plate (v2.19 `orderPlateId`) are one
 * physical print: they count once. The bridges share the printer's measured
 * time out over the jobs of the plate, and their plate rows hold each part's
 * share of the plate's minutes, so both are added up.
 *
 * A job that prints more than one plate (Σ plateCount > 1) is never finished
 * by a bridge — the bridges match a job by its single G-code file name, and
 * such a job has none — so any time on it was typed by hand and may be per
 * plate or per job. It is left out of the time factor; it still counts for
 * the failure rate. Until a printer has enough samples the Settings defaults
 * are used.
 */

export interface HistoryJob {
  id: string;
  printerId: string;
  status: 'COMPLETED' | 'FAILED';
  /** Seconds the printer reported; null when no bridge reported it. */
  printDuration: number | null;
  orderPlateId: string | null;
  /** completedAt or failedAt. */
  finishedAt: Date | null;
  plates: ReadonlyArray<{ plateMinutes: number; plateCount: number }>;
}

export interface PrinterMargins {
  timeFactor: number;
  timeFactorSource: MarginSource;
  timeSamples: number;
  failureRate: number;
  failureSource: MarginSource;
  failureSamples: number;
}

export const TIME_SAMPLE_LIMIT = 30;
export const MIN_PLANNED_MINUTES = 5;
const FACTOR_RANGE = { min: 0.5, max: 3 };
const FAILURE_MAX = 0.5;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function median(values: ReadonlyArray<number>): number {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const platesOf = (j: HistoryJob) => j.plates.reduce((t, p) => t + Math.max(1, p.plateCount || 1), 0);

const plannedOf = (j: HistoryJob) =>
  j.plates.reduce((t, p) => t + (Number.isFinite(p.plateMinutes) ? Math.max(0, p.plateMinutes) : 0) * Math.max(1, p.plateCount || 1), 0);

interface Print {
  status: 'COMPLETED' | 'FAILED';
  /** Null when the time cannot be used: not reported by every job of the print, or a job of several plates. */
  actualMinutes: number | null;
  plannedMinutes: number;
  finishedAt: number;
}

/** One entry per physical print: siblings of a shared plate with the same outcome are merged. */
function printsOf(jobs: ReadonlyArray<HistoryJob>): Print[] {
  const groups = new Map<string, Print>();
  for (const j of jobs) {
    const key = j.orderPlateId ? `plate:${j.orderPlateId}:${j.status}` : `job:${j.id}`;
    const reported = j.printDuration !== null && Number.isFinite(j.printDuration) && j.printDuration > 0 ? j.printDuration / 60 : null;
    const actual = platesOf(j) > 1 ? null : reported;
    const at = j.finishedAt?.getTime() ?? 0;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { status: j.status, actualMinutes: actual, plannedMinutes: plannedOf(j), finishedAt: at });
      continue;
    }
    // The plate ran once: each job holds its share of the time and of the plan.
    g.plannedMinutes += plannedOf(j);
    g.actualMinutes = g.actualMinutes === null || actual === null ? null : g.actualMinutes + actual;
    g.finishedAt = Math.max(g.finishedAt, at);
  }
  return [...groups.values()];
}

/** One printer's margins from its finished jobs, or the defaults where there are too few. */
export function marginsOf(jobs: ReadonlyArray<HistoryJob>, settings: Pick<ScheduleSettings, 'defaultTimeFactorPct' | 'defaultFailurePct'>): PrinterMargins {
  const prints = printsOf(jobs);

  const ratios = prints
    .filter((p) => p.status === 'COMPLETED' && p.actualMinutes !== null && p.plannedMinutes >= MIN_PLANNED_MINUTES)
    .sort((a, b) => b.finishedAt - a.finishedAt)
    .slice(0, TIME_SAMPLE_LIMIT)
    .map((p) => p.actualMinutes! / p.plannedMinutes);
  const ownFactor = ratios.length >= SCHEDULE_BOUNDS.minTimeSamples;

  const failed = prints.filter((p) => p.status === 'FAILED').length;
  const ownFailure = prints.length >= SCHEDULE_BOUNDS.minFailureSamples;

  return {
    timeFactor: round3(ownFactor ? clamp(median(ratios), FACTOR_RANGE.min, FACTOR_RANGE.max) : settings.defaultTimeFactorPct / 100),
    timeFactorSource: ownFactor ? 'HISTORY' : 'DEFAULT',
    timeSamples: ratios.length,
    failureRate: round3(ownFailure ? clamp(failed / prints.length, 0, FAILURE_MAX) : settings.defaultFailurePct / 100),
    failureSource: ownFailure ? 'HISTORY' : 'DEFAULT',
    failureSamples: prints.length,
  };
}

/** Margins of every printer named; a printer without history gets the defaults. */
export function marginsByPrinter(
  printerIds: ReadonlyArray<string>,
  jobs: ReadonlyArray<HistoryJob>,
  settings: Pick<ScheduleSettings, 'defaultTimeFactorPct' | 'defaultFailurePct'>,
): Map<string, PrinterMargins> {
  const byPrinter = new Map<string, HistoryJob[]>();
  for (const j of jobs) {
    const list = byPrinter.get(j.printerId);
    if (list) list.push(j);
    else byPrinter.set(j.printerId, [j]);
  }
  return new Map(printerIds.map((id) => [id, marginsOf(byPrinter.get(id) ?? [], settings)]));
}
