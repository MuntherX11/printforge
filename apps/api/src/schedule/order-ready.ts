import type { OrderReadyDto, ScheduledPlateDto, ScheduleSettings, UnscheduledJobDto } from '@printforge/types';
import type { QueueItem, UnplacedItem } from './scheduler';
import { addWorkingMinutes, dueDeadline } from './shop-time';

/**
 * When each order is ready (v2.20.0). Pure.
 *
 *   printedBy = end of the order's last scheduled plate
 *   readyBy   = printedBy + assembly, counted in working hours only
 *   targetDate = due date − finishBeforeDueHours (the owner wants 48 h spare)
 *
 * Assembly is hand work for products that need parts (rings, mechanisms):
 * line quantity × assemblyMinutesPerUnit for every order line whose product
 * has parts. One person is assumed, and the assembly of different orders does
 * not queue against each other — each order's starts when its printing ends.
 *
 * A due date entered as a date (00:00 UTC) means the end of that day in the
 * shop; the target is counted back from that moment.
 */

export interface OrderInfo {
  id: string;
  orderNumber: string;
  dueDate: Date | null;
  /** Lines of the order whose product needs parts. */
  assemblyLines: ReadonlyArray<{ productName: string; quantity: number }>;
}

const HOUR = 3_600_000;
const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());

/**
 * Assembly minutes of an order and the products they are for. Every ordered
 * unit of a line whose product has parts counts — also units filled from
 * printed stock, which still need their ring or mechanism put on.
 */
export function assemblyOf(order: Pick<OrderInfo, 'assemblyLines'>, minutesPerUnit: number): { minutes: number; products: string[] } {
  const per = Number.isFinite(minutesPerUnit) && minutesPerUnit > 0 ? minutesPerUnit : 0;
  const lines = order.assemblyLines.filter((l) => Number.isFinite(l.quantity) && l.quantity > 0);
  const minutes = per * lines.reduce((t, l) => t + Math.floor(l.quantity), 0);
  return { minutes: Math.round(minutes * 10) / 10, products: minutes > 0 ? [...new Set(lines.map((l) => l.productName))] : [] };
}

/** One sentence per unplaced item, for an order's "missing" line. */
export const missingLine = (u: UnplacedItem) => `${u.item.label}${u.plates > 1 ? ` ×${u.plates}` : ''}: ${u.reason}`;

export function orderReady(
  order: OrderInfo,
  plates: ReadonlyArray<ScheduledPlateDto>,
  unplaced: ReadonlyArray<UnplacedItem>,
  settings: ScheduleSettings,
): OrderReadyDto {
  const own = plates.filter((p) => p.orderId === order.id);
  const missing = unplaced.filter((u) => u.item.orderId === order.id);
  const printedBy = own.length ? Math.max(...own.map((p) => Date.parse(p.end))) : null;
  const assembly = assemblyOf(order, settings.assemblyMinutesPerUnit);
  const readyBy = printedBy === null ? null : addWorkingMinutes(printedBy, assembly.minutes, settings);
  const deadline = dueDeadline(order.dueDate ? order.dueDate.getTime() : null, settings.timeZone);
  const target = deadline === null ? null : deadline - Math.max(0, settings.finishBeforeDueHours) * HOUR;
  return {
    orderId: order.id,
    orderNumber: order.orderNumber,
    dueDate: order.dueDate ? order.dueDate.toISOString() : null,
    deadline: iso(deadline),
    targetDate: iso(target),
    printedBy: iso(printedBy),
    assemblyMinutes: assembly.minutes,
    assemblyFor: assembly.products,
    readyBy: iso(readyBy),
    pastTarget: readyBy !== null && target !== null && readyBy > target,
    late: readyBy !== null && deadline !== null && readyBy > deadline,
    missing: missing.map(missingLine),
    plateCount: own.length,
    preview: own.some((p) => p.status === 'PREVIEW') || missing.some((u) => u.item.status === 'PREVIEW'),
  };
}

/** The jobs that could not be placed (in full or in part), one entry per job, the first reason given. */
export function unscheduledJobs(unplaced: ReadonlyArray<UnplacedItem>, jobNames: ReadonlyMap<string, string>): UnscheduledJobDto[] {
  const out = new Map<string, UnscheduledJobDto>();
  for (const u of unplaced) {
    for (const jobId of u.item.jobIds) {
      if (out.has(jobId)) continue;
      out.set(jobId, { jobId, name: jobNames.get(jobId) ?? u.item.label, orderId: u.item.orderId, orderNumber: u.item.orderNumber, reason: u.reason });
    }
  }
  return [...out.values()];
}

/** Orders that have anything in the queue, in the order of their first item. */
export function ordersOf(items: ReadonlyArray<QueueItem>): string[] {
  return [...new Set(items.map((i) => i.orderId).filter((x): x is string => !!x))];
}
