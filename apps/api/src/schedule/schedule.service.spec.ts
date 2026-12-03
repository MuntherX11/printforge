import { NotFoundException } from '@nestjs/common';
import { DEFAULT_SCHEDULE_SETTINGS } from '@printforge/types';
import { ASSEMBLY_PRICED_KEY, ScheduleService } from './schedule.service';
import { SCHEDULE_SETTINGS_KEY } from './schedule-settings';

/**
 * The schedule service (v2.20.0) over a mocked database: what it reads, how it
 * puts the pure parts together, and the reprice on a new hand-work charge.
 * "Now" is Thursday 3 Dec 2026, 10:00 in Muscat.
 */

const NOW = Date.parse('2026-12-03T06:00:00Z');
const L = (local: string) => new Date(Date.parse(`${local}:00+04:00`)).toISOString();

const ORDER = { id: 'o1', orderNumber: 'ORD-1', dueDate: new Date('2026-12-05T00:00:00Z'), items: [{ productId: 'keychain', quantity: 12 }] };
const plateRow = (o: Record<string, unknown> = {}) => ({
  id: 'jp1', label: 'Box x12', unitsPerPlate: 12, plateCount: 2, plateMinutes: 60, slots: [{ colorIndex: 0 }], sortOrder: 0, layout: null, component: { description: 'Box', sourceAttachmentId: null, sourceKind: 'STL' }, ...o,
});
const jobRow = (o: Record<string, unknown> = {}) => ({
  id: 'j1', name: 'Keychain — Box (×24)', status: 'QUEUED', printerId: 'k1', orderId: 'o1', orderPlateId: null,
  createdAt: new Date('2026-12-01T08:00:00Z'), startedAt: null, order: ORDER, plates: [plateRow()], ...o,
});

function setup(opts: { jobs?: any[]; printers?: any[]; stored?: string; priced?: string; order?: any; history?: any[]; withParts?: any[] } = {}) {
  const store = new Map<string, string>(opts.stored ? [[SCHEDULE_SETTINGS_KEY, opts.stored]] : []);
  if (opts.priced !== undefined) store.set(ASSEMBLY_PRICED_KEY, opts.priced);
  const settings: any = {
    get: jest.fn(async (k: string, d?: string) => store.get(k) ?? d ?? ''),
    set: jest.fn(async (k: string, v: string) => { store.set(k, v); }),
  };
  const prisma: any = {
    printer: { findMany: jest.fn(async () => opts.printers ?? [{ id: 'k1', name: 'K1', model: 'K1', isActive: true, status: 'IDLE' }, { id: 'hi', name: 'Hi', model: 'Hi', isActive: true, status: 'OFFLINE' }]) },
    productionJob: { findMany: jest.fn(async (args: any) => (args.where.OR ? opts.history ?? [] : opts.jobs ?? [jobRow()])) },
    product: { findMany: jest.fn(async () => opts.withParts ?? [{ id: 'keychain', name: 'Keychain' }]) },
    order: { findUnique: jest.fn(async () => opts.order ?? null) },
    attachment: { findMany: jest.fn(async () => []) },
  };
  const pricing: any = { recalcPricing: jest.fn(async () => []) };
  return { svc: new ScheduleService(prisma, settings, pricing), prisma, settings, pricing, store };
}

beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(NOW));
afterEach(() => jest.restoreAllMocks());

describe('settings', () => {
  it('nothing stored: the defaults', async () => {
    expect(await setup().svc.getSettings()).toEqual(DEFAULT_SCHEDULE_SETTINGS);
  });

  it('a save is stored as JSON and read back', async () => {
    const s = setup({ priced: '0.01' });
    const saved = await s.svc.updateSettings({ changeoverMinutes: 15 });
    expect(saved.changeoverMinutes).toBe(15);
    expect(JSON.parse(s.store.get(SCHEDULE_SETTINGS_KEY)!)).toMatchObject({ changeoverMinutes: 15, timeZone: 'Asia/Muscat' });
    await s.svc.syncAssemblyPricing();
    expect(s.pricing.recalcPricing).not.toHaveBeenCalled();
  });
});

describe('stored prices follow the hand-work charge', () => {
  it('first start after the upgrade (no marker, default charge): every product with parts is repriced, then the marker written', async () => {
    const s = setup({ withParts: [{ id: 'a' }, { id: 'b' }] });
    await s.svc.syncAssemblyPricing();
    expect(s.prisma.product.findMany).toHaveBeenCalledWith({ where: { parts: { some: {} } }, select: { id: true } });
    expect(s.pricing.recalcPricing.mock.calls.map((c: any[]) => c[0])).toEqual(['a', 'b']);
    expect(s.store.get(ASSEMBLY_PRICED_KEY)).toBe('0.01');
  });

  it('start-up runs it in the background and never blocks or throws', async () => {
    const s = setup();
    s.settings.get.mockRejectedValue(new Error('database down'));
    const warn = jest.spyOn((s.svc as any).logger, 'warn').mockImplementation(() => undefined);
    expect(s.svc.onApplicationBootstrap()).toBeUndefined();
    await s.svc.syncAssemblyPricing();
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/database down/));
  });

  it('prices already carry the charge: nothing is repriced', async () => {
    const s = setup({ priced: '0.01' });
    await s.svc.syncAssemblyPricing();
    expect(s.pricing.recalcPricing).not.toHaveBeenCalled();
  });

  it('no marker and no charge: prices are right as they are, only the marker is written', async () => {
    const s = setup({ stored: JSON.stringify({ assemblyChargePerUnit: 0 }) });
    await s.svc.syncAssemblyPricing();
    expect(s.pricing.recalcPricing).not.toHaveBeenCalled();
    expect(s.store.get(ASSEMBLY_PRICED_KEY)).toBe('0');
  });

  it('a new charge saved: the answer comes first, the repricing follows in the background', async () => {
    const s = setup({ priced: '0.01', withParts: [{ id: 'a' }] });
    let release!: () => void;
    s.pricing.recalcPricing.mockImplementation(() => new Promise<void>((res) => { release = res; }));
    const saved = await s.svc.updateSettings({ assemblyChargePerUnit: 0.02 });
    expect(saved.assemblyChargePerUnit).toBe(0.02);
    expect(s.store.get(ASSEMBLY_PRICED_KEY)).toBe('0.01');
    await new Promise((r) => setImmediate(r));
    release();
    await s.svc.syncAssemblyPricing();
    expect(s.pricing.recalcPricing).toHaveBeenCalledWith('a');
    expect(s.store.get(ASSEMBLY_PRICED_KEY)).toBe('0.02');
  });

  it('a product that fails is logged, the others are repriced, and the marker waits for the next try', async () => {
    const s = setup({ priced: '0.01', stored: JSON.stringify({ assemblyChargePerUnit: 0.05 }), withParts: [{ id: 'a' }, { id: 'b' }] });
    s.pricing.recalcPricing.mockRejectedValueOnce(new Error('boom'));
    const warn = jest.spyOn((s.svc as any).logger, 'warn').mockImplementation(() => undefined);
    await s.svc.syncAssemblyPricing();
    expect(s.pricing.recalcPricing.mock.calls.map((c: any[]) => c[0])).toEqual(['a', 'b']);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/Repricing a .*boom/));
    expect(s.store.get(ASSEMBLY_PRICED_KEY)).toBe('0.01');
  });

  it('a save during a run runs it once more after', async () => {
    const s = setup({ priced: '0.01', withParts: [{ id: 'a' }] });
    s.store.set(SCHEDULE_SETTINGS_KEY, JSON.stringify({ assemblyChargePerUnit: 0.02 }));
    const first = s.svc.syncAssemblyPricing();
    s.store.set(SCHEDULE_SETTINGS_KEY, JSON.stringify({ assemblyChargePerUnit: 0.03 }));
    void s.svc.syncAssemblyPricing();
    await first;
    expect(s.pricing.recalcPricing).toHaveBeenCalledTimes(2);
    expect(s.store.get(ASSEMBLY_PRICED_KEY)).toBe('0.03');
  });
});

describe('GET /schedule', () => {
  it('places the plates, names the printers, and says when each order is ready (with its assembly)', async () => {
    const s = setup();
    const r = await s.svc.getSchedule();
    expect(r.now).toBe(new Date(NOW).toISOString());
    expect(r.plates.map((p) => [p.key, p.printerId, p.start, p.end])).toEqual([
      ['j1:jp1:1', 'k1', L('2026-12-03T10:00'), L('2026-12-03T11:03')],
      ['j1:jp1:2', 'k1', L('2026-12-03T11:13'), L('2026-12-03T12:16')],
    ]);
    // The default factor 100 % and failure 5 %: 60 × 1.05 = 63 minutes.
    expect(r.plates[0].plannedMinutes).toBe(63);
    expect(r.printers.find((p) => p.id === 'hi')).toMatchObject({ available: true, note: expect.stringMatching(/^offline/), busyUntil: null, timeFactorSource: 'DEFAULT' });
    expect(r.orders).toEqual([expect.objectContaining({
      orderId: 'o1', plateCount: 2, assemblyMinutes: 60, assemblyFor: ['Keychain'], late: false, preview: false,
    })]);
    expect(r.unscheduled).toEqual([]);
  });

  it('a printer in maintenance gets nothing; its jobs are listed with the reason', async () => {
    const s = setup({ printers: [{ id: 'k1', name: 'K1', model: null, isActive: true, status: 'MAINTENANCE' }] });
    const r = await s.svc.getSchedule();
    expect(r.plates).toEqual([]);
    expect(r.unscheduled).toEqual([{ jobId: 'j1', name: 'Keychain — Box (×24)', orderId: 'o1', orderNumber: 'ORD-1', reason: expect.stringMatching(/^K1 is not available \(in maintenance\)/) }]);
  });

  it('an inactive printer is listed only while work still waits on it', async () => {
    const off = { id: 'old', name: 'Old', model: null, isActive: false, status: 'IDLE' };
    const k1 = { id: 'k1', name: 'K1', model: null, isActive: true, status: 'IDLE' };
    expect((await setup({ printers: [k1, off] }).svc.getSchedule()).printers.map((p) => p.id)).toEqual(['k1']);
    const r = await setup({ printers: [k1, off], jobs: [jobRow({ printerId: 'old' })] }).svc.getSchedule();
    expect(r.printers.find((p) => p.id === 'old')).toMatchObject({ available: false, note: 'switched off in Printers' });
  });

  it('history is read once and kept for five minutes', async () => {
    const s = setup();
    await s.svc.getSchedule();
    await s.svc.getSchedule();
    const historyReads = s.prisma.productionJob.findMany.mock.calls.filter((c: any[]) => c[0].where.OR);
    expect(historyReads).toHaveLength(1);
  });
});

describe('GET /orders/:id/ready-by', () => {
  const planPlate = (o: Record<string, unknown> = {}) => ({
    id: 'op1', orderId: 'o2', kind: 'MIXED', status: 'DONE', printerId: 'hi', sortOrder: 0, plateCount: 1, minutes: 120, estMinutes: 100,
    items: [{ rowKey: 'r', orderItemId: 'i', componentId: 'c', units: 6, unitsSliced: 6, minutes: 120, grams: 20 }], printer: { name: 'Hi' }, ...o,
  });
  const order2 = (o: Record<string, unknown> = {}) => ({
    id: 'o2', orderNumber: 'ORD-2', dueDate: null, status: 'CONFIRMED', items: [{ productId: 'other', quantity: 6 }],
    orderPlates: [planPlate()], productionJobs: [], ...o,
  });

  it('an order without jobs: its print plan as a preview on the shared schedule', async () => {
    const r = await setup({ order: order2(), withParts: [] }).svc.getOrderReady('o2');
    expect(r).toMatchObject({ orderId: 'o2', preview: true, plateCount: 1, readyBy: L('2026-12-03T12:06'), assemblyMinutes: 0 });
    expect(r.plates.map((p) => [p.key, p.status, p.printerId])).toEqual([['op1:1', 'PREVIEW', 'hi']]);
    expect(r.printers.map((p) => p.id)).toEqual(['hi']);
    expect(r.otherPlates).toEqual([]);
  });

  it('other orders on the same printers in the same span are the background', async () => {
    const r = await setup({ order: order2({ orderPlates: [planPlate({ printerId: 'k1', printer: { name: 'K1' } })] }), withParts: [] }).svc.getOrderReady('o2');
    // ORD-1 has a due date, so it goes first on K1; ORD-2's plate follows it, and the timeline shows why.
    expect(r.otherPlates.map((p) => p.orderId)).toEqual(['o1', 'o1']);
    expect(r.plates[0].start).toBe(L('2026-12-03T12:26'));
  });

  it('a plate with a live job is not previewed again; a cancelled order gets no preview', async () => {
    const live = [{ id: 'j9', status: 'QUEUED', orderPlateId: 'op1', orderItemId: 'i', componentId: 'c', quantityToProduce: 6 }];
    expect((await setup({ order: order2({ productionJobs: live }), withParts: [] }).svc.getOrderReady('o2')).plates).toEqual([]);
    expect((await setup({ order: order2({ status: 'CANCELLED' }), withParts: [] }).svc.getOrderReady('o2')).preview).toBe(false);
  });

  it('a plate on a switched-off printer with no open jobs says the printer is not available', async () => {
    const printers = [{ id: 'k1', name: 'K1', model: null, isActive: true, status: 'IDLE' }, { id: 'old', name: 'Old', model: null, isActive: false, status: 'IDLE' }];
    const r = await setup({ printers, order: order2({ orderPlates: [planPlate({ kind: 'PROJECT', printerId: 'old', printer: { name: 'Old' } })] }), withParts: [] }).svc.getOrderReady('o2');
    expect(r.missing).toEqual([expect.stringMatching(/Old is not available \(switched off in Printers\)/)]);
    expect(r.printers).toEqual([]);
  });

  it('an unknown order is a 404', async () => {
    await expect(setup().svc.getOrderReady('nope')).rejects.toBeInstanceOf(NotFoundException);
  });
});
