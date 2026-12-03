import { plannedPlateMinutes, type ScheduledPlateDto, type ScheduleSettings } from '@printforge/types';
import { dueDeadline, hasWorkingHours, MINUTE, nextStartable } from './shop-time';

/**
 * The production schedule (v2.20.0): every queued plate placed in time on its
 * printer. Pure: the service gathers the printers and the queue, this decides
 * the times. The rule comes from the owner's order-time calculator:
 *
 *   a printer may run through the night, but nobody STARTS a plate outside
 *   working hours. A plate that ends at 02:00 waits on the bed until hours
 *   open; then the bed is cleared (changeover) and the next plate starts.
 *
 *   start = max(printer free, next startable moment)
 *   end   = start + slicer minutes × printer factor × (1 + failure rate)
 *   next  = nextStartable(nextStartable(end) + changeover)
 *
 * Order of work: a group that is printing first (it is never moved), then the
 * earliest due date, then the oldest; work without a due date after all dated
 * work. A group (one job, or the jobs of one shared plate) stays on one
 * printer, its plates back to back.
 */

export const MAX_PLATES = 2000;
export const HORIZON_DAYS = 60;
/** A running plate already past its planned end is taken to end this soon. */
export const OVERRUN_MINUTES = 5;

export const REASONS = {
  noHours: 'No working hours are set — open Settings › Production and mark at least one working day',
  noPrinterLocked: 'No printer chosen — multi-colour work prints only on its own printer, so choose that printer on the job',
  noPrinterAvailable: 'No printer is available to print it',
  runningNoPrinter: 'It is printing, but the job has no printer set',
  unknownPrinter: 'Its printer is no longer in the list of printers',
  noTime: 'It has no print time — its plates were never sliced or have no time',
  tooFar: `Too far ahead — the schedule looks ${HORIZON_DAYS} days ahead and at most ${MAX_PLATES} plates`,
  unavailable: (name: string, why: string | null) => `${name} is not available${why ? ` (${why})` : ''} — nothing is scheduled on it`,
} as const;

export interface SchedPrinter {
  id: string;
  name: string;
  /** False: inactive or in maintenance — nothing is placed on it. */
  available: boolean;
  note: string | null;
  timeFactor: number;
  failureRate: number;
}

/** One physical plate, or a run of identical plates, waiting to print. */
export interface QueueItem {
  /** Plate n of the item gets the key `${keyBase}:${n}`. */
  keyBase: string;
  /** Items of one group stay on one printer, back to back, in the order given. */
  group: string;
  /** The job shown for the plate (the first job of a shared plate); null for a preview. */
  jobId: string | null;
  /** Every job the plate stands for (the jobs of a shared plate), for the list of unscheduled jobs. */
  jobIds: string[];
  orderPlateId: string | null;
  orderId: string | null;
  orderNumber: string | null;
  label: string;
  printerId: string | null;
  /** Multi-colour work: only `printerId` may print it; without one it is not scheduled. */
  printerLocked: boolean;
  /** Slicer minutes of ONE plate. */
  slicerMinutes: number;
  /** Physical plates (a plate row with plateCount k is k plates). */
  count: number;
  unitsPerPlate: number;
  /** RUNNING: part of a job that is printing (the scheduler finds the plate printing now). */
  status: 'RUNNING' | 'QUEUED' | 'PREVIEW';
  /** RUNNING: when the job started. */
  startedAt: number | null;
  dueDate: number | null;
  createdAt: number;
}

/** Plates of an item that could not be placed, and why. */
export interface UnplacedItem {
  item: QueueItem;
  plates: number;
  reason: string;
}

export interface ScheduleInput {
  now: number;
  settings: ScheduleSettings;
  printers: ReadonlyArray<SchedPrinter>;
  items: ReadonlyArray<QueueItem>;
}

export interface ScheduleResult {
  plates: ScheduledPlateDto[];
  unplaced: UnplacedItem[];
  /** End of the last plate on each printer that has any. */
  busyUntil: Map<string, number>;
}

interface Group {
  id: string;
  items: QueueItem[];
  running: boolean;
  startedAt: number;
  dueDate: number | null;
  createdAt: number;
  jobId: string;
}

function groupsOf(items: ReadonlyArray<QueueItem>): Group[] {
  const byId = new Map<string, Group>();
  for (const it of items) {
    let g = byId.get(it.group);
    if (!g) {
      g = { id: it.group, items: [], running: false, startedAt: Infinity, dueDate: null, createdAt: Infinity, jobId: it.jobId ?? it.keyBase };
      byId.set(it.group, g);
    }
    g.items.push(it);
    if (it.status === 'RUNNING') {
      g.running = true;
      g.startedAt = Math.min(g.startedAt, it.startedAt ?? Infinity);
    }
    if (it.dueDate !== null && Number.isFinite(it.dueDate)) g.dueDate = g.dueDate === null ? it.dueDate : Math.min(g.dueDate, it.dueDate);
    g.createdAt = Math.min(g.createdAt, it.createdAt);
  }
  // A printing group never moves; then earliest due date (none = last), oldest, and the job id to keep it stable.
  return [...byId.values()].sort((a, b) =>
    Number(b.running) - Number(a.running)
    || (a.running && b.running ? a.startedAt - b.startedAt : 0)
    || (a.dueDate ?? Infinity) - (b.dueDate ?? Infinity)
    || a.createdAt - b.createdAt
    || (a.jobId < b.jobId ? -1 : a.jobId > b.jobId ? 1 : 0));
}

const iso = (t: number) => new Date(t).toISOString();
const round1 = (n: number) => Math.round(n * 10) / 10;

export function schedule(input: ScheduleInput): ScheduleResult {
  const { now, settings } = input;
  const result: ScheduleResult = { plates: [], unplaced: [], busyUntil: new Map() };
  const skip = (item: QueueItem, plates: number, reason: string) => {
    if (plates > 0) result.unplaced.push({ item, plates, reason });
  };
  const plateCountOf = (it: QueueItem) => Math.max(0, Math.floor(Number.isFinite(it.count) ? it.count : 0));

  if (!hasWorkingHours(settings)) {
    for (const it of input.items) skip(it, plateCountOf(it), REASONS.noHours);
    return result;
  }

  const changeover = Math.max(0, settings.changeoverMinutes) * MINUTE;
  const horizon = now + HORIZON_DAYS * 24 * 60 * MINUTE;
  const printers = new Map(input.printers.map((p) => [p.id, p]));
  const firstStart = nextStartable(now, settings);
  /** When each printer may start its next plate. */
  const free = new Map(input.printers.filter((p) => p.available).map((p) => [p.id, firstStart]));
  let placed = 0;

  const after = (end: number) => nextStartable(nextStartable(end, settings) + changeover, settings);

  for (const g of groupsOf(input.items)) {
    // ---- which printer
    const named = g.items.find((it) => it.printerId)?.printerId ?? null;
    let printer: SchedPrinter | undefined;
    let refusal: string | null = null;
    if (named) {
      printer = printers.get(named);
      if (!printer) refusal = REASONS.unknownPrinter;
      else if (!printer.available) refusal = REASONS.unavailable(printer.name, printer.note);
    } else if (g.running) {
      refusal = REASONS.runningNoPrinter;
    } else if (g.items.some((it) => it.printerLocked)) {
      refusal = REASONS.noPrinterLocked;
    } else {
      // The available printer that is free earliest (ties: the order printers are listed in).
      for (const p of input.printers) {
        if (p.available && (!printer || free.get(p.id)! < free.get(printer.id)!)) printer = p;
      }
      if (!printer) refusal = REASONS.noPrinterAvailable;
    }
    if (refusal || !printer) {
      for (const it of g.items) skip(it, plateCountOf(it), refusal ?? REASONS.noPrinterAvailable);
      continue;
    }

    // ---- its plates, back to back. A printing group is walked from when it
    // started, plate after plate (changeover between), across all its plate
    // rows: plates that must be done by now (by plan) are not shown again, and
    // the one printing now keeps its real start. The last plate is never
    // taken as done — only staff or a bridge finish a job.
    const timed = g.items.filter((it) => it.slicerMinutes > 0 && Number.isFinite(it.slicerMinutes) && plateCountOf(it) > 0);
    const lastTimed = timed[timed.length - 1];
    let cursor: number | null = g.running ? Math.min(Number.isFinite(g.startedAt) ? g.startedAt : now, now) : null;
    let tooFar = false;
    for (const it of g.items) {
      const count = plateCountOf(it);
      if (tooFar) {
        skip(it, count, REASONS.tooFar);
        continue;
      }
      if (!(it.slicerMinutes > 0) || !Number.isFinite(it.slicerMinutes)) {
        skip(it, count, REASONS.noTime);
        continue;
      }
      const minutes = plannedPlateMinutes(it.slicerMinutes, printer.timeFactor, printer.failureRate);
      const duration = minutes * MINUTE;

      for (let n = 1; n <= count; n++) {
        let running = false;
        let start: number;
        if (cursor !== null) {
          const last = it === lastTimed && n === count;
          if (!last && cursor + duration + changeover <= now) {
            cursor += duration + changeover;
            continue;
          }
          running = true;
          start = cursor;
          cursor = null;
        } else {
          start = Math.max(free.get(printer.id)!, firstStart);
        }
        if (placed >= MAX_PLATES || (!running && start > horizon)) {
          skip(it, count - n + 1, REASONS.tooFar);
          tooFar = true;
          break;
        }
        let end = start + duration;
        if (running && end <= now) end = now + OVERRUN_MINUTES * MINUTE;
        const next = after(end);
        free.set(printer.id, Math.max(free.get(printer.id)!, next));
        result.busyUntil.set(printer.id, Math.max(result.busyUntil.get(printer.id) ?? 0, end));
        const deadline = dueDeadline(it.dueDate, settings.timeZone);
        result.plates.push({
          key: `${it.keyBase}:${n}`,
          printerId: printer.id,
          jobId: it.jobId,
          orderPlateId: it.orderPlateId,
          orderId: it.orderId,
          orderNumber: it.orderNumber,
          label: it.label,
          seq: n,
          of: count,
          units: it.unitsPerPlate,
          status: running ? 'RUNNING' : it.status === 'PREVIEW' ? 'PREVIEW' : 'QUEUED',
          start: iso(start),
          end: iso(end),
          nextStart: iso(next),
          waitMinutes: Math.max(0, Math.round((next - end - changeover) / MINUTE)),
          slicerMinutes: round1(it.slicerMinutes),
          plannedMinutes: round1(minutes),
          dueDate: it.dueDate !== null && Number.isFinite(it.dueDate) ? iso(it.dueDate) : null,
          late: deadline !== null && end > deadline,
        });
        placed++;
      }
    }
  }

  result.plates.sort((a, b) => a.start.localeCompare(b.start) || a.printerId.localeCompare(b.printerId) || a.key.localeCompare(b.key));
  return result;
}
