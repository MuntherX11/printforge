import { DEFAULT_SCHEDULE_SETTINGS, type ScheduledPlateDto } from '@printforge/types';
import { assemblyOf, orderReady, unscheduledJobs, type OrderInfo } from './order-ready';
import type { QueueItem, UnplacedItem } from './scheduler';

/** When an order is ready (v2.20.0): printed, assembled in working hours, against its target and due date. */

const L = (local: string) => new Date(Date.parse(`${local}:00+04:00`)).toISOString();
const S = { ...DEFAULT_SCHEDULE_SETTINGS }; // Muscat, 07:00–23:00, 48 h before due, 5 min assembly a unit

const plate = (end: string, o: Partial<ScheduledPlateDto> = {}): ScheduledPlateDto => ({
  key: `k:${end}`, printerId: 'k1', jobId: 'j1', orderPlateId: null, orderId: 'o1', orderNumber: 'ORD-1', label: 'Box', seq: 1, of: 1, units: 1,
  status: 'QUEUED', start: L('2026-12-03T07:00'), end: L(end), nextStart: L(end), waitMinutes: 0, slicerMinutes: 60, plannedMinutes: 60, dueDate: null, late: false, ...o,
});
const order = (o: Partial<OrderInfo> = {}): OrderInfo => ({ id: 'o1', orderNumber: 'ORD-1', dueDate: new Date('2026-12-06T00:00:00Z'), assemblyLines: [], ...o });
const unplaced = (o: Partial<QueueItem> = {}, reason = 'Too far ahead', plates = 2): UnplacedItem => ({
  item: { keyBase: 'x', group: 'g', jobId: 'j9', jobIds: ['j9'], orderPlateId: null, orderId: 'o1', orderNumber: 'ORD-1', label: 'Lid', printerId: null, printerLocked: false, slicerMinutes: 1, count: plates, unitsPerPlate: 1, status: 'QUEUED', startedAt: null, dueDate: null, createdAt: 0, ...o },
  plates, reason,
});

describe('assembly', () => {
  it('line quantity × minutes a unit, for lines whose product needs parts; names once each', () => {
    expect(assemblyOf({ assemblyLines: [{ productName: 'Keychain', quantity: 40 }, { productName: 'Keychain', quantity: 10 }, { productName: 'Clicker', quantity: 3 }] }, 5))
      .toEqual({ minutes: 265, products: ['Keychain', 'Clicker'] });
  });

  it('nothing to assemble, or 0 minutes a unit: none', () => {
    expect(assemblyOf({ assemblyLines: [] }, 5)).toEqual({ minutes: 0, products: [] });
    expect(assemblyOf({ assemblyLines: [{ productName: 'Keychain', quantity: 40 }] }, 0)).toEqual({ minutes: 0, products: [] });
  });
});

describe('ready by', () => {
  it('without assembly: ready when the last plate is printed; on time and inside the target', () => {
    const r = orderReady(order(), [plate('2026-12-03T12:00'), plate('2026-12-03T15:30')], [], S);
    expect(r).toMatchObject({
      printedBy: L('2026-12-03T15:30'), readyBy: L('2026-12-03T15:30'), assemblyMinutes: 0, assemblyFor: [],
      plateCount: 2, late: false, pastTarget: false, missing: [], preview: false, dueDate: '2026-12-06T00:00:00.000Z',
    });
  });

  it('the deadline is the end of the due day in the shop; the target is that less finishBeforeDueHours', () => {
    // Due "6 Dec" = end of 6 Dec in Muscat; 48 h before = end of 4 Dec.
    expect(orderReady(order(), [plate('2026-12-03T12:00')], [], S)).toMatchObject({ deadline: '2026-12-06T19:59:59.999Z', targetDate: '2026-12-04T19:59:59.999Z' });
    expect(orderReady(order(), [plate('2026-12-03T12:00')], [], { ...S, finishBeforeDueHours: 0 }).targetDate).toBe('2026-12-06T19:59:59.999Z');
  });

  it('assembly is done in working hours after printing: a plate done at night is assembled from the morning', () => {
    const r = orderReady(order({ assemblyLines: [{ productName: 'Keychain', quantity: 12 }] }), [plate('2026-12-04T02:00')], [], S);
    expect(r).toMatchObject({ printedBy: L('2026-12-04T02:00'), assemblyMinutes: 60, assemblyFor: ['Keychain'], readyBy: L('2026-12-04T08:00') });
  });

  it('past the target but before the due date; and late', () => {
    expect(orderReady(order(), [plate('2026-12-05T10:00')], [], S)).toMatchObject({ pastTarget: true, late: false });
    expect(orderReady(order(), [plate('2026-12-07T10:00')], [], S)).toMatchObject({ pastTarget: true, late: true });
  });

  it('no due date: no target, never late', () => {
    expect(orderReady(order({ dueDate: null }), [plate('2027-01-07T10:00')], [], S)).toMatchObject({ deadline: null, targetDate: null, late: false, pastTarget: false });
  });

  it('nothing scheduled: no dates; the missing plates say why', () => {
    const r = orderReady(order(), [], [unplaced()], S);
    expect(r).toMatchObject({ printedBy: null, readyBy: null, late: false, plateCount: 0, missing: ['Lid ×2: Too far ahead'] });
  });

  it('only its own plates count, and a preview anywhere marks the answer a preview', () => {
    const r = orderReady(order(), [plate('2026-12-03T12:00', { status: 'PREVIEW' }), plate('2026-12-09T12:00', { orderId: 'o2' })], [], S);
    expect(r).toMatchObject({ readyBy: L('2026-12-03T12:00'), plateCount: 1, preview: true });
  });
});

describe('the list of unscheduled jobs', () => {
  it('one entry per job, every job of a shared plate, the first reason', () => {
    const list = unscheduledJobs(
      [unplaced({ jobIds: ['a', 'b'] }, 'No printer'), unplaced({ jobIds: ['a'] }, 'Too far'), unplaced({ jobIds: [], orderId: 'o1', status: 'PREVIEW' })],
      new Map([['a', 'Job A']]),
    );
    expect(list).toEqual([
      { jobId: 'a', name: 'Job A', orderId: 'o1', orderNumber: 'ORD-1', reason: 'No printer' },
      { jobId: 'b', name: 'Lid', orderId: 'o1', orderNumber: 'ORD-1', reason: 'No printer' },
    ]);
  });
});
