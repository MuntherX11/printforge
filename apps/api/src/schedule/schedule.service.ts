import { Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from '@nestjs/common';
import {
  PLANNABLE_ORDER_STATUSES, SCHEDULE_BOUNDS,
  type OrderReadyDetailDto, type ScheduleDto, type SchedulePrinterDto, type ScheduleSettings,
} from '@printforge/types';
import { PricingService } from '../catalog-core/pricing.service';
import { projectPrinterOf } from '../catalog-core/project-printer';
import { PrismaService } from '../common/prisma/prisma.service';
import { sourceMetaOf } from '../products/product-sources';
import { SettingsService } from '../settings/settings.service';
import { orderReady, ordersOf, unscheduledJobs, type OrderInfo } from './order-ready';
import { marginsByPrinter, type HistoryJob, type PrinterMargins } from './printer-history';
import { jobQueueItems, previewQueueItems, type QueueJobRow } from './schedule-queue';
import { parseScheduleSettings, readScheduleSettings, SCHEDULE_SETTINGS_KEY } from './schedule-settings';
import { schedule, type QueueItem, type SchedPrinter, type ScheduleResult } from './scheduler';

/**
 * The production schedule and an order's "Ready by" (v2.20.0). Computed on
 * every request — no table, no cron: one query for the open jobs with their
 * plates and orders, one for the printers, and the printers' history (kept
 * 5 minutes in memory). The placing itself is the pure scheduler.ts.
 */

const HISTORY_TTL_MS = 5 * 60_000;
/** The hand-work charge the stored prices of products with parts were last computed with. */
export const ASSEMBLY_PRICED_KEY = 'production.assemblyChargePriced';
/** Open jobs read at most; the scheduler places at most MAX_PLATES plates anyway. */
const MAX_OPEN_JOBS = 5000;
const MAX_HISTORY_JOBS = 20_000;
const OPEN_STATUSES = ['QUEUED', 'IN_PROGRESS', 'PAUSED'] as const;

const ORDER_SELECT = { id: true, orderNumber: true, dueDate: true, items: { select: { productId: true, quantity: true } } } as const;

interface PrinterRow {
  id: string;
  name: string;
  model: string | null;
  isActive: boolean;
  status: string;
}

type OrderRow = { id: string; orderNumber: string; dueDate: Date | null; items: Array<{ productId: string | null; quantity: number }> };

/** Why a printer cannot take work, or what to keep in mind about it. */
function availabilityOf(p: PrinterRow): { available: boolean; note: string | null } {
  if (!p.isActive) return { available: false, note: 'switched off in Printers' };
  if (p.status === 'MAINTENANCE') return { available: false, note: 'in maintenance' };
  if (p.status === 'ERROR') return { available: true, note: 'reports an error — assumed fixed by its next plate' };
  if (p.status === 'OFFLINE') return { available: true, note: 'offline — assumed back by its next plate' };
  return { available: true, note: null };
}

@Injectable()
export class ScheduleService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ScheduleService.name);
  private history: { at: number; jobs: HistoryJob[] } | null = null;
  private repricing: Promise<void> | null = null;
  private repriceAgain = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly settingsService: SettingsService,
    private readonly pricing: PricingService,
  ) {}

  // ------------------------------------------------------------------ settings

  async getSettings(): Promise<ScheduleSettings> {
    return readScheduleSettings(await this.settingsService.get(SCHEDULE_SETTINGS_KEY, ''));
  }

  async updateSettings(body: unknown): Promise<ScheduleSettings> {
    const next = parseScheduleSettings(body, await this.getSettings());
    await this.settingsService.set(SCHEDULE_SETTINGS_KEY, JSON.stringify(next));
    // Answer first: repricing many products must never time the save out.
    void this.syncAssemblyPricing();
    return next;
  }

  /** On start, in the background: stored prices catch up with the charge (e.g. the first start after v2.20.0). */
  onApplicationBootstrap(): void {
    void this.syncAssemblyPricing();
  }

  /**
   * The hand-work charge is in the stored price of every product with parts.
   * When the charge differs from the one the prices were last computed with
   * (the marker `production.assemblyChargePriced`; none = prices without a
   * charge), every product with parts is repriced as any cost change does
   * (PricingService.recalcPricing) and the marker is written — only when all
   * of them were repriced, so a failure is tried again on the next start or
   * save. One run at a time; a trigger during a run runs it once more after.
   * Never throws: errors are logged.
   */
  syncAssemblyPricing(): Promise<void> {
    if (this.repricing) {
      this.repriceAgain = true;
      return this.repricing;
    }
    this.repricing = (async () => {
      try {
        do {
          this.repriceAgain = false;
          await this.syncAssemblyPricingOnce();
        } while (this.repriceAgain);
      } catch (e) {
        this.logger.warn(`Repricing products with parts for the hand-work charge failed: ${(e as Error)?.message}`);
      } finally {
        this.repricing = null;
      }
    })();
    return this.repricing;
  }

  private async syncAssemblyPricingOnce(): Promise<void> {
    const charge = (await this.getSettings()).assemblyChargePerUnit;
    const raw = await this.settingsService.get(ASSEMBLY_PRICED_KEY, '');
    const priced = raw === '' ? 0 : Number(raw);
    if (Number.isFinite(priced) && Math.abs(priced - charge) < 0.0005) {
      if (raw === '') await this.settingsService.set(ASSEMBLY_PRICED_KEY, String(charge));
      return;
    }
    const products = await this.prisma.product.findMany({ where: { parts: { some: {} } }, select: { id: true } });
    let failed = 0;
    for (const p of products) {
      try {
        await this.pricing.recalcPricing(p.id);
      } catch (e) {
        failed++;
        this.logger.warn(`Repricing ${p.id} for the hand-work charge failed: ${(e as Error)?.message}`);
      }
    }
    if (failed) {
      this.logger.warn(`${failed} of ${products.length} products with parts were not repriced — tried again on the next start or settings save`);
      return;
    }
    await this.settingsService.set(ASSEMBLY_PRICED_KEY, String(charge));
    this.logger.log(`Repriced ${products.length} products with parts for a hand-work charge of ${charge}`);
  }

  // ------------------------------------------------------------------ reads

  async getSchedule(): Promise<ScheduleDto> {
    const now = Date.now();
    const ctx = await this.load(now);
    const result = schedule({ now, settings: ctx.settings, printers: ctx.sched, items: ctx.items });
    const orders = await this.orderInfos(ctx.orderRows);
    return {
      now: new Date(now).toISOString(),
      settings: ctx.settings,
      printers: this.printerDtos(ctx, result),
      plates: result.plates,
      unscheduled: unscheduledJobs(result.unplaced, ctx.jobNames),
      orders: ordersOf(ctx.items).map((id) => orders.get(id)).filter((o): o is OrderInfo => !!o).map((o) => orderReady(o, result.plates, result.unplaced, ctx.settings)),
    };
  }

  /** The order's own answer on the shared schedule, with its print plan's unjobbed plates as a preview. */
  async getOrderReady(orderId: string): Promise<OrderReadyDetailDto> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: {
        ...ORDER_SELECT, status: true,
        orderPlates: {
          select: {
            id: true, orderId: true, kind: true, status: true, printerId: true, sortOrder: true, plateCount: true,
            minutes: true, estMinutes: true, items: true, printer: { select: { name: true } },
          },
        },
        productionJobs: {
          where: { orderPlateId: { not: null } },
          select: { id: true, status: true, orderPlateId: true, orderItemId: true, componentId: true, quantityToProduce: true },
        },
      },
    });
    if (!order) throw new NotFoundException('Order not found');
    const now = Date.now();
    const ctx = await this.load(now);
    // A preview only for an order production can still be planned for.
    const previews = (PLANNABLE_ORDER_STATUSES as ReadonlyArray<string>).includes(order.status)
      ? previewQueueItems(
          order,
          order.orderPlates.map((p) => ({ ...p, printerName: p.printer?.name ?? null })),
          order.productionJobs.map((j) => ({ ...j, orderPlateId: j.orderPlateId! })),
          now,
        )
      : [];
    const items: QueueItem[] = [...ctx.items, ...previews];
    const result = schedule({ now, settings: ctx.settings, printers: ctx.sched, items });
    const info = (await this.orderInfos([order])).get(order.id)!;
    const ready = orderReady(info, result.plates, result.unplaced, ctx.settings);

    const own = result.plates.filter((p) => p.orderId === order.id);
    const printerIds = new Set(own.map((p) => p.printerId));
    // The timeline runs from now to the order's last plate: the work ahead of it shows why it waits.
    const from = own.length ? Math.min(now, ...own.map((p) => Date.parse(p.start))) : 0;
    const to = own.length ? Math.max(...own.map((p) => Date.parse(p.end))) : 0;
    const otherPlates = result.plates.filter((p) =>
      p.orderId !== order.id && printerIds.has(p.printerId) && Date.parse(p.end) > from && Date.parse(p.start) < to);
    return {
      ...ready,
      now: new Date(now).toISOString(),
      printers: this.printerDtos(ctx, result).filter((p) => printerIds.has(p.id)),
      plates: own,
      otherPlates,
      settings: ctx.settings,
    };
  }

  // ------------------------------------------------------------------ loading

  private async load(now: number) {
    const [settings, printers, jobs] = await Promise.all([
      this.getSettings(),
      this.prisma.printer.findMany({ select: { id: true, name: true, model: true, isActive: true, status: true }, orderBy: { name: 'asc' } }) as Promise<PrinterRow[]>,
      this.prisma.productionJob.findMany({
        where: { status: { in: [...OPEN_STATUSES] } },
        orderBy: { createdAt: 'asc' },
        take: MAX_OPEN_JOBS,
        select: {
          id: true, name: true, status: true, printerId: true, orderId: true, orderPlateId: true, createdAt: true, startedAt: true,
          order: { select: ORDER_SELECT },
          plates: {
            select: {
              id: true, label: true, unitsPerPlate: true, plateCount: true, plateMinutes: true, slots: true, sortOrder: true,
              layout: { select: { printerId: true } },
              component: { select: { description: true, sourceAttachmentId: true, sourceKind: true } },
            },
          },
        },
      }),
    ]);
    // The scheduler knows every printer, so work on a switched-off one reads "not available";
    // the answer lists an inactive printer only while work still waits on it.
    const waitingOn = new Set(jobs.map((j) => j.printerId).filter(Boolean));
    const listed = new Set(printers.filter((p) => p.isActive || waitingOn.has(p.id)).map((p) => p.id));
    const margins = marginsByPrinter(printers.map((p) => p.id), await this.historyJobs(now), settings);
    const sched: SchedPrinter[] = printers.map((p) => ({ id: p.id, name: p.name, ...availabilityOf(p), ...margins.get(p.id)! }));

    const lockedPrinterOf = await this.lockedPrinters(jobs as unknown as QueueJobRow[], printers);
    const items = jobQueueItems(jobs as unknown as QueueJobRow[], now, (j) => lockedPrinterOf.get(j.id) ?? null);
    const orderRows = new Map<string, OrderRow>();
    for (const j of jobs) if (j.order) orderRows.set(j.order.id, j.order);
    return { settings, listed, sched, margins, items, orderRows: [...orderRows.values()], jobNames: new Map(jobs.map((j) => [j.id, j.name])) };
  }

  /**
   * The printer a multi-colour job without one must print on: the printer its
   * plate was sliced for, else the printer its 3MF project names. One query,
   * only when such a job exists.
   */
  private async lockedPrinters(jobs: QueueJobRow[], printers: PrinterRow[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const needProject: Array<{ jobId: string; attachmentId: string }> = [];
    for (const j of jobs) {
      if (j.printerId || !j.plates.some((p) => Array.isArray(p.slots) && p.slots.length > 1)) continue;
      const fromLayout = j.plates.find((p) => p.layout?.printerId)?.layout?.printerId;
      if (fromLayout) {
        out.set(j.id, fromLayout);
        continue;
      }
      const source = j.plates.map((p) => p.component as { sourceAttachmentId?: string | null; sourceKind?: string | null } | null | undefined)
        .find((c) => c?.sourceKind === 'THREEMF' && c.sourceAttachmentId);
      if (source?.sourceAttachmentId) needProject.push({ jobId: j.id, attachmentId: source.sourceAttachmentId });
    }
    if (!needProject.length) return out;
    const sources = await this.prisma.attachment.findMany({
      where: { id: { in: [...new Set(needProject.map((n) => n.attachmentId))] } },
      select: { id: true, parsedMetadata: true },
    });
    const metaOf = new Map(sources.map((a) => [a.id, sourceMetaOf(a.parsedMetadata)]));
    for (const n of needProject) {
      const meta = metaOf.get(n.attachmentId);
      const p = meta ? projectPrinterOf(meta, printers) : null;
      if (p) out.set(n.jobId, p.id);
    }
    return out;
  }

  /** Finished jobs of the last `historyDays` that ran on a printer; cached 5 minutes. */
  private async historyJobs(now: number): Promise<HistoryJob[]> {
    if (this.history && now - this.history.at < HISTORY_TTL_MS) return this.history.jobs;
    const since = new Date(now - SCHEDULE_BOUNDS.historyDays * 24 * 3_600_000);
    const rows = await this.prisma.productionJob.findMany({
      where: {
        printerId: { not: null },
        OR: [{ status: 'COMPLETED', completedAt: { gte: since } }, { status: 'FAILED', failedAt: { gte: since } }],
      },
      orderBy: { updatedAt: 'desc' },
      take: MAX_HISTORY_JOBS,
      select: {
        id: true, printerId: true, status: true, printDuration: true, orderPlateId: true, completedAt: true, failedAt: true,
        plates: { select: { plateMinutes: true, plateCount: true } },
      },
    });
    const jobs: HistoryJob[] = rows.map((r) => ({
      id: r.id, printerId: r.printerId!, status: r.status as 'COMPLETED' | 'FAILED', printDuration: r.printDuration,
      orderPlateId: r.orderPlateId, finishedAt: r.completedAt ?? r.failedAt, plates: r.plates,
    }));
    this.history = { at: now, jobs };
    return jobs;
  }

  /** Orders with the lines whose product needs parts (assembly). One query for the products. */
  private async orderInfos(orders: ReadonlyArray<OrderRow>): Promise<Map<string, OrderInfo>> {
    const productIds = [...new Set(orders.flatMap((o) => o.items.map((i) => i.productId)).filter((x): x is string => !!x))];
    const withParts = productIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: productIds }, parts: { some: {} } }, select: { id: true, name: true } })
      : [];
    const nameOf = new Map(withParts.map((p) => [p.id, p.name]));
    return new Map(orders.map((o) => [o.id, {
      id: o.id, orderNumber: o.orderNumber, dueDate: o.dueDate,
      assemblyLines: o.items.filter((i) => i.productId && nameOf.has(i.productId)).map((i) => ({ productName: nameOf.get(i.productId!)!, quantity: i.quantity })),
    }]));
  }

  private printerDtos(ctx: { sched: SchedPrinter[]; listed: Set<string>; margins: Map<string, PrinterMargins> }, result: ScheduleResult): SchedulePrinterDto[] {
    return ctx.sched.filter((p) => ctx.listed.has(p.id)).map((p) => {
      const m = ctx.margins.get(p.id)!;
      const busy = result.busyUntil.get(p.id);
      return {
        id: p.id, name: p.name, available: p.available, note: p.note,
        timeFactor: m.timeFactor, timeFactorSource: m.timeFactorSource, timeSamples: m.timeSamples,
        failureRate: m.failureRate, failureSource: m.failureSource, failureSamples: m.failureSamples,
        busyUntil: busy ? new Date(busy).toISOString() : null,
      };
    });
  }
}
