import { itemUnits, liveJobsOf, storedItemsOf, type PlateJob } from '../order-plates/order-plate-model';
import { plateLabel } from '../order-plates/order-plate-view';
import type { QueueItem } from './scheduler';

/**
 * The queue the scheduler places (v2.20.0), built from database rows. Pure.
 *
 *  - A job is a group: its plate rows in their order, each row k plates.
 *  - Jobs made from one shared order plate (v2.19 `orderPlateId`) are ONE
 *    physical plate: one group, their plate rows added up (each row holds its
 *    part's share of the plate's minutes), the label lists the parts.
 *  - Every plate row of an IN_PROGRESS job is RUNNING from the job's start; the
 *    scheduler works out from the time passed which plate is printing now.
 *  - PAUSED jobs wait like queued ones; the label says they are paused.
 *  - Preview: plates of an order's print plan that no live job was made from.
 */

export interface QueueJobRow {
  id: string;
  name: string;
  status: string;
  printerId: string | null;
  orderId: string | null;
  orderPlateId: string | null;
  createdAt: Date;
  startedAt: Date | null;
  order: { id: string; orderNumber: string; dueDate: Date | null } | null;
  plates: Array<{
    id: string;
    label: string;
    unitsPerPlate: number;
    plateCount: number;
    plateMinutes: number;
    slots: unknown;
    sortOrder: number;
    layout?: { printerId: string | null } | null;
    component?: { description: string } | null;
  }>;
}

export interface QueuePlanPlateRow {
  id: string;
  orderId: string;
  kind: string;
  status: string;
  printerId: string | null;
  printerName: string | null;
  sortOrder: number;
  plateCount: number;
  minutes: number | null;
  estMinutes: number;
  items: unknown;
}

const multiColour = (slots: unknown) => Array.isArray(slots) && slots.length > 1;
const positive = (n: unknown): number => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);
const PAUSED = ' — paused';

/**
 * Queue items of the open jobs. `lockedPrinterOf` gives the printer a
 * multi-colour job without one must print on (its plate's or its project's),
 * or null when none is known.
 */
export function jobQueueItems(jobs: ReadonlyArray<QueueJobRow>, now: number, lockedPrinterOf: (job: QueueJobRow) => string | null = () => null): QueueItem[] {
  const shared = new Map<string, QueueJobRow[]>();
  for (const j of jobs) if (j.orderPlateId) shared.set(j.orderPlateId, [...(shared.get(j.orderPlateId) ?? []), j]);

  const out: QueueItem[] = [];
  const done = new Set<string>();
  for (const job of jobs) {
    if (done.has(job.id)) continue;
    const siblings = job.orderPlateId ? shared.get(job.orderPlateId)! : [job];
    if (siblings.length > 1) {
      for (const s of siblings) done.add(s.id);
      out.push(sharedPlateItem(siblings, now, lockedPrinterOf));
      continue;
    }
    done.add(job.id);
    out.push(...ownJobItems(job, now, lockedPrinterOf));
  }
  return out;
}

const base = (job: QueueJobRow) => ({
  orderId: job.order?.id ?? job.orderId ?? null,
  orderNumber: job.order?.orderNumber ?? null,
  dueDate: job.order?.dueDate ? job.order.dueDate.getTime() : null,
  createdAt: job.createdAt.getTime(),
});

function ownJobItems(job: QueueJobRow, now: number, lockedPrinterOf: (job: QueueJobRow) => string | null): QueueItem[] {
  const locked = job.plates.some((p) => multiColour(p.slots));
  const printerId = job.printerId ?? (locked ? lockedPrinterOf(job) : null);
  const running = job.status === 'IN_PROGRESS';
  const suffix = job.status === 'PAUSED' ? PAUSED : '';
  const common = {
    ...base(job), group: `job:${job.id}`, jobId: job.id, jobIds: [job.id], orderPlateId: job.orderPlateId, printerId, printerLocked: locked,
  };
  if (!job.plates.length) {
    // A job without plate rows (made before v2.12) has no plate time: listed as unscheduled.
    return [{ ...common, keyBase: `${job.id}:none`, label: job.name + suffix, slicerMinutes: 0, count: 1, unitsPerPlate: 0, status: running ? 'RUNNING' : 'QUEUED', startedAt: running ? (job.startedAt?.getTime() ?? now) : null }];
  }
  return [...job.plates]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((p) => ({
      ...common,
      keyBase: `${job.id}:${p.id}`,
      label: (p.label || job.name) + suffix,
      slicerMinutes: positive(p.plateMinutes),
      count: Math.max(1, Math.floor(p.plateCount || 1)),
      unitsPerPlate: Math.max(0, Math.floor(p.unitsPerPlate || 0)),
      status: running ? 'RUNNING' : 'QUEUED',
      startedAt: running ? (job.startedAt?.getTime() ?? now) : null,
    }));
}

function sharedPlateItem(siblings: QueueJobRow[], now: number, lockedPrinterOf: (job: QueueJobRow) => string | null): QueueItem {
  const jobs = [...siblings].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const first = jobs[0];
  const rows = jobs.flatMap((j) => j.plates);
  const locked = rows.some((p) => multiColour(p.slots));
  const printerId = jobs.find((j) => j.printerId)?.printerId ?? (locked ? (jobs.map(lockedPrinterOf).find(Boolean) ?? null) : null);
  const runningJobs = jobs.filter((j) => j.status === 'IN_PROGRESS');
  const parts = [...new Set(rows.map((p) => p.component?.description).filter((d): d is string => !!d))];
  const label = (rows[0]?.label || first.name) + (parts.length ? `: ${parts.join(', ')}` : '') + (jobs.every((j) => j.status === 'PAUSED') ? PAUSED : '');
  return {
    ...base(first),
    keyBase: `${first.id}:${rows[0]?.id ?? 'none'}`,
    group: `plate:${first.orderPlateId}`,
    jobId: first.id,
    jobIds: jobs.map((j) => j.id),
    orderPlateId: first.orderPlateId,
    printerId,
    printerLocked: locked,
    label,
    // Each job's row holds its part's share of one plate: together they are the plate.
    slicerMinutes: jobs.reduce((t, j) => t + j.plates.reduce((s, p) => s + positive(p.plateMinutes), 0), 0),
    count: Math.max(1, ...rows.map((p) => Math.floor(p.plateCount || 1))),
    unitsPerPlate: rows.reduce((t, p) => t + Math.max(0, Math.floor(p.unitsPerPlate || 0)), 0),
    status: runningJobs.length ? 'RUNNING' : 'QUEUED',
    startedAt: runningJobs.length ? Math.min(...runningJobs.map((j) => j.startedAt?.getTime() ?? now)) : null,
  };
}

/** Plan statuses a preview is made from: everything but a plate whose slicing failed. */
const PREVIEW_STATUSES = new Set(['DRAFT', 'QUEUED', 'RUNNING', 'DONE']);

/**
 * Preview items of an order's print plan: its plates that no live job was
 * made from, placed as if jobs existed — due date of the order, created now.
 * A PROJECT plate prints on its project's printer only.
 */
export function previewQueueItems(
  order: { id: string; orderNumber: string; dueDate: Date | null },
  plates: ReadonlyArray<QueuePlanPlateRow>,
  planJobs: ReadonlyArray<PlateJob>,
  now: number,
): QueueItem[] {
  return [...plates]
    .filter((p) => PREVIEW_STATUSES.has(p.status) && !liveJobsOf(planJobs, p.id).length)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((p) => ({
      keyBase: p.id,
      group: `preview:${p.id}`,
      jobId: null,
      jobIds: [],
      orderPlateId: p.id,
      orderId: order.id,
      orderNumber: order.orderNumber,
      label: plateLabel(p.sortOrder, p.printerName),
      printerId: p.printerId,
      printerLocked: p.kind === 'PROJECT',
      // The sliced minutes of one plate once known, else the estimate.
      slicerMinutes: positive(p.minutes) || positive(p.estMinutes),
      count: Math.max(1, Math.floor(p.plateCount || 1)),
      unitsPerPlate: storedItemsOf(p.items).reduce((t, i) => t + itemUnits(i, 1), 0),
      status: 'PREVIEW' as const,
      startedAt: null,
      dueDate: order.dueDate ? order.dueDate.getTime() : null,
      createdAt: now,
    }));
}
