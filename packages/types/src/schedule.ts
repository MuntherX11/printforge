// Production schedule (v2.20.0): when every queued plate will print on each printer,
// and when an order will be ready. Pure types and helpers only.
//
//  queued / running jobs + their plates ──▶ per-printer queue (earliest due date first)
//    ──▶ placed in time: working hours per weekday decide when a plate may START,
//        printers run through the night, changeover after each plate,
//        real-vs-slicer factor and failure margin learned per printer
//    ──▶ Schedule page (every printer) and "Ready by" on each order

/** Days as JavaScript numbers them: 0 = Sunday … 6 = Saturday. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const WEEKDAYS: readonly Weekday[] = [0, 1, 2, 3, 4, 5, 6];

/** When someone is there to start a plate on one day of the week. "HH:MM", 24 h, shop local time. */
export interface WorkingDay {
  /** No plate is started on this day (a plate already printing keeps printing). */
  off: boolean;
  start: string;
  /** Last moment a plate may be started; after "start". */
  end: string;
}

/** Settings → Production. Stored as one SystemSetting (key `production.schedule`). */
export interface ScheduleSettings {
  /** IANA time zone of the shop, e.g. "Asia/Muscat". The server runs in UTC. */
  timeZone: string;
  /** Indexed by Weekday (0 = Sunday). */
  week: WorkingDay[];
  /** Minutes to clear a finished bed and start the next plate (0..240). */
  changeoverMinutes: number;
  /** Used for a printer until it has enough history: real time / slicer time, in percent (50..300). */
  defaultTimeFactorPct: number;
  /** Used for a printer until it has enough history: share of plates that fail, in percent (0..50). */
  defaultFailurePct: number;
  /** An order should be ready this many hours before its due date (0..336). Owner: 48. */
  finishBeforeDueHours: number;
  /**
   * Minutes of hand work per unit of a product that needs parts (keychain rings, clicker
   * mechanisms…: products with Parts on them), 0..120. Done in working hours after the
   * order's last plate. Owner: 5.
   */
  assemblyMinutesPerUnit: number;
  /**
   * What a customer pays for that hand work, per unit, in OMR (0..10), added to the unit
   * price of a product with parts as it is (not marked up). Owner: about OMR 1 per 100 units.
   */
  assemblyChargePerUnit: number;
}

export const DEFAULT_SCHEDULE_SETTINGS: ScheduleSettings = {
  timeZone: 'Asia/Muscat',
  week: [0, 1, 2, 3, 4, 5, 6].map(() => ({ off: false, start: '07:00', end: '23:00' })),
  changeoverMinutes: 10,
  defaultTimeFactorPct: 100,
  defaultFailurePct: 5,
  finishBeforeDueHours: 48,
  assemblyMinutesPerUnit: 5,
  assemblyChargePerUnit: 0.01,
};

/** Bounds every reader and the settings form share. */
export const SCHEDULE_BOUNDS = {
  changeoverMinutes: { min: 0, max: 240 },
  timeFactorPct: { min: 50, max: 300 },
  failurePct: { min: 0, max: 50 },
  finishBeforeDueHours: { min: 0, max: 336 },
  assemblyMinutesPerUnit: { min: 0, max: 120 },
  assemblyChargePerUnit: { min: 0, max: 10 },
  /** Completed jobs with a printer-reported time needed before a printer's own factor is used. */
  minTimeSamples: 5,
  /** Finished (completed + failed) plates needed before a printer's own failure rate is used. */
  minFailureSamples: 10,
  /** How far back history is read, in days. */
  historyDays: 90,
} as const;

/** How a printer's numbers were found. */
export type MarginSource = 'HISTORY' | 'DEFAULT';

export interface SchedulePrinterDto {
  id: string;
  name: string;
  /** False: inactive or in maintenance — nothing is scheduled on it; its jobs are listed as waiting. */
  available: boolean;
  /** Why it is not available, or a note (e.g. "offline — assumed back by the next start"); null when fine. */
  note: string | null;
  /** Real print time / slicer time, e.g. 1.12. */
  timeFactor: number;
  timeFactorSource: MarginSource;
  /** Samples behind a HISTORY factor. */
  timeSamples: number;
  /** Share of plates expected to fail and be printed again, e.g. 0.05. */
  failureRate: number;
  failureSource: MarginSource;
  failureSamples: number;
  /** When the printer finishes everything scheduled on it (ISO); null when nothing is. */
  busyUntil: string | null;
}

/** One physical plate placed in time. */
export interface ScheduledPlateDto {
  /** Stable within one answer: `${jobId}:${jobPlateId}:${n}` or `${orderPlateId}:${n}` for a preview. */
  key: string;
  printerId: string;
  jobId: string | null;
  /** Set when the plate comes from an order's print plan (a preview before jobs exist, or a job made from it). */
  orderPlateId: string | null;
  orderId: string | null;
  orderNumber: string | null;
  /** "Dress ×10" or the plate label. */
  label: string;
  /** n of `of` for a job that prints the same plate several times. */
  seq: number;
  of: number;
  units: number;
  status: 'RUNNING' | 'QUEUED' | 'PREVIEW';
  /** ISO times. A RUNNING plate starts at its real start. */
  start: string;
  end: string;
  /** When the next plate on this printer can start (after changeover and any wait for working hours). */
  nextStart: string;
  /** Minutes the finished plate waits on the bed for someone to come in (0 when none). */
  waitMinutes: number;
  /** Slicer minutes and the minutes used after the printer's factor and failure margin. */
  slicerMinutes: number;
  plannedMinutes: number;
  dueDate: string | null;
  /** The plate ends after its order's due date. */
  late: boolean;
}

/** A job that could not be placed (no printer, printer unavailable, no plate time). */
export interface UnscheduledJobDto {
  jobId: string;
  name: string;
  orderId: string | null;
  orderNumber: string | null;
  reason: string;
}

/** GET /schedule */
export interface ScheduleDto {
  /** ISO time the schedule was computed from ("now"). */
  now: string;
  settings: ScheduleSettings;
  printers: SchedulePrinterDto[];
  plates: ScheduledPlateDto[];
  unscheduled: UnscheduledJobDto[];
  /** Orders with scheduled plates, when each will be ready. */
  orders: OrderReadyDto[];
}

/** When an order will be ready. */
export interface OrderReadyDto {
  orderId: string;
  orderNumber: string;
  dueDate: string | null;
  /** The moment the order is due: the end of the due day in the shop's time zone (ISO); null without a due date. */
  deadline: string | null;
  /** deadline minus finishBeforeDueHours: when the order should be ready; null without a due date. */
  targetDate: string | null;
  /** When its last plate is printed (ISO); null when nothing of it could be scheduled. */
  printedBy: string | null;
  /** Hand work (assembly) after printing, in minutes, and the products it is for; 0 / [] when none. */
  assemblyMinutes: number;
  assemblyFor: string[];
  /** printedBy plus the assembly, done in working hours (ISO); null when printedBy is. */
  readyBy: string | null;
  /** readyBy is after targetDate (inside the safety margin before the due date). */
  pastTarget: boolean;
  /** readyBy is after dueDate. */
  late: boolean;
  /** Plates of the order that could not be scheduled, with why: the date leaves them out. */
  missing: string[];
  plateCount: number;
  /** True when part of the answer is a preview of plates that have no jobs yet. */
  preview: boolean;
}

/** GET /orders/:id/ready-by: the order's own answer plus its plates on the shared schedule. */
export interface OrderReadyDetailDto extends OrderReadyDto {
  now: string;
  printers: SchedulePrinterDto[];
  /** Only this order's plates. */
  plates: ScheduledPlateDto[];
  /** Plates of other orders on the same printers in the same time span (for the timeline background). */
  otherPlates: ScheduledPlateDto[];
  settings: ScheduleSettings;
}

// ---------- pure helpers ----------

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "07:30" → 450 minutes after midnight; null when not HH:MM. */
export function minutesOfDay(hhmm: string): number | null {
  const m = HHMM.exec(String(hhmm ?? '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** A plate's time on a printer: slicer minutes × time factor, plus the failure margin. */
export function plannedPlateMinutes(slicerMinutes: number, timeFactor: number, failureRate: number): number {
  const base = Math.max(0, Number.isFinite(slicerMinutes) ? slicerMinutes : 0);
  const f = Number.isFinite(timeFactor) && timeFactor > 0 ? timeFactor : 1;
  const r = Number.isFinite(failureRate) && failureRate > 0 ? Math.min(failureRate, 0.5) : 0;
  return base * f * (1 + r);
}
