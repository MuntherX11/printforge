import { jobQueueItems, previewQueueItems, type QueueJobRow, type QueuePlanPlateRow } from './schedule-queue';

/** From database rows to the scheduler's queue (v2.20.0). */

const NOW = Date.parse('2026-12-03T06:00:00Z');
const ORDER = { id: 'o1', orderNumber: 'ORD-1', dueDate: new Date('2026-12-05T00:00:00Z') };
const slot = { colorIndex: 0 };

const plate = (o: Partial<QueueJobRow['plates'][number]> = {}): QueueJobRow['plates'][number] => ({
  id: 'jp1', label: 'Box x12', unitsPerPlate: 12, plateCount: 1, plateMinutes: 90, slots: [slot], sortOrder: 0, layout: null, component: { description: 'Box' }, ...o,
});
const job = (o: Partial<QueueJobRow> = {}): QueueJobRow => ({
  id: 'j1', name: 'Gift box — Box (×12)', status: 'QUEUED', printerId: 'k1', orderId: 'o1', orderPlateId: null,
  createdAt: new Date('2026-12-01T08:00:00Z'), startedAt: null, order: ORDER, plates: [plate()], ...o,
});

describe('jobs', () => {
  it('a plate row with plateCount k is k plates of the job, carrying the order and its due date', () => {
    const [it] = jobQueueItems([job({ plates: [plate({ plateCount: 3 })] })], NOW);
    expect(it).toMatchObject({
      keyBase: 'j1:jp1', group: 'job:j1', jobId: 'j1', jobIds: ['j1'], count: 3, slicerMinutes: 90, unitsPerPlate: 12,
      printerId: 'k1', printerLocked: false, status: 'QUEUED', orderId: 'o1', orderNumber: 'ORD-1', dueDate: ORDER.dueDate.getTime(),
    });
  });

  it('several plate rows stay one group, in their order', () => {
    const items = jobQueueItems([job({ plates: [plate({ id: 'b', sortOrder: 1 }), plate({ id: 'a', sortOrder: 0 })] })], NOW);
    expect(items.map((i) => [i.keyBase, i.group])).toEqual([['j1:a', 'job:j1'], ['j1:b', 'job:j1']]);
  });

  it('an IN_PROGRESS job: every plate row is part of the running job, from when it started', () => {
    const started = new Date('2026-12-03T05:00:00Z');
    const items = jobQueueItems([job({ status: 'IN_PROGRESS', startedAt: started, plates: [plate({ id: 'a' }), plate({ id: 'b', sortOrder: 1 })] })], NOW);
    expect(items.map((i) => [i.status, i.startedAt])).toEqual([['RUNNING', started.getTime()], ['RUNNING', started.getTime()]]);
  });

  it('a PAUSED job waits like a queued one and says it is paused', () => {
    expect(jobQueueItems([job({ status: 'PAUSED' })], NOW)[0]).toMatchObject({ status: 'QUEUED', label: 'Box x12 — paused' });
  });

  it('a job without plate rows has no time (it will be listed as unscheduled)', () => {
    expect(jobQueueItems([job({ plates: [] })], NOW)[0]).toMatchObject({ slicerMinutes: 0, count: 1, label: 'Gift box — Box (×12)' });
  });

  it('multi-colour plates lock the job to a printer: its own, else the one given for it', () => {
    const mc = plate({ slots: [slot, { colorIndex: 1 }] });
    expect(jobQueueItems([job({ plates: [mc] })], NOW)[0]).toMatchObject({ printerId: 'k1', printerLocked: true });
    expect(jobQueueItems([job({ printerId: null, plates: [mc] })], NOW, () => 'hi')[0]).toMatchObject({ printerId: 'hi', printerLocked: true });
    expect(jobQueueItems([job({ printerId: null, plates: [mc] })], NOW)[0]).toMatchObject({ printerId: null, printerLocked: true });
    // A one-colour job without a printer is free to go anywhere.
    expect(jobQueueItems([job({ printerId: null })], NOW, () => 'hi')[0].printerId).toBeNull();
  });
});

describe('jobs of one shared plate', () => {
  const shared = [
    job({ id: 'j2', orderPlateId: 'op1', createdAt: new Date('2026-12-01T09:00:00Z'), plates: [plate({ id: 'p2', label: 'Plate 1 · K1', plateMinutes: 30, unitsPerPlate: 4, component: { description: 'Lid' } })] }),
    job({ id: 'j1', orderPlateId: 'op1', plates: [plate({ id: 'p1', label: 'Plate 1 · K1', plateMinutes: 60, unitsPerPlate: 6, component: { description: 'Box' } })] }),
  ];

  it('are ONE physical plate: minutes and units added up, the parts in the label, counted once', () => {
    const items = jobQueueItems(shared, NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      keyBase: 'j1:p1', group: 'plate:op1', jobId: 'j1', jobIds: ['j1', 'j2'], orderPlateId: 'op1',
      slicerMinutes: 90, unitsPerPlate: 10, count: 1, label: 'Plate 1 · K1: Box, Lid', status: 'QUEUED',
    });
  });

  it('is running when any of its jobs is', () => {
    const started = new Date('2026-12-03T05:30:00Z');
    const items = jobQueueItems([{ ...shared[0], status: 'IN_PROGRESS', startedAt: started }, shared[1]], NOW);
    expect(items[0]).toMatchObject({ status: 'RUNNING', startedAt: started.getTime() });
  });

  it('a plate with only one open job left is just that job', () => {
    expect(jobQueueItems([shared[0]], NOW)[0]).toMatchObject({ group: 'job:j2', jobIds: ['j2'] });
  });
});

describe('preview plates of a print plan', () => {
  const pp = (o: Partial<QueuePlanPlateRow> = {}): QueuePlanPlateRow => ({
    id: 'op1', orderId: 'o1', kind: 'MIXED', status: 'DONE', printerId: 'k1', printerName: 'K1', sortOrder: 0, plateCount: 1,
    minutes: 80, estMinutes: 75, items: [{ rowKey: 'r', orderItemId: 'i', componentId: 'c', units: 6, unitsSliced: 5, minutes: 80, grams: 10 }], ...o,
  });

  it('a plate without live jobs becomes a preview: the order due date, created now, sliced minutes first', () => {
    const [it] = previewQueueItems(ORDER, [pp()], [], NOW);
    expect(it).toMatchObject({
      keyBase: 'op1', group: 'preview:op1', jobId: null, jobIds: [], orderPlateId: 'op1', status: 'PREVIEW', createdAt: NOW,
      dueDate: ORDER.dueDate.getTime(), slicerMinutes: 80, unitsPerPlate: 5, label: 'Plate 1 · K1', printerId: 'k1', printerLocked: false,
    });
    expect(previewQueueItems(ORDER, [pp({ minutes: null, status: 'DRAFT' })], [], NOW)[0].slicerMinutes).toBe(75);
  });

  it('a plate with a live job is not a preview; one whose jobs all failed is again', () => {
    const live = [{ id: 'j', status: 'QUEUED', orderPlateId: 'op1', orderItemId: 'i', componentId: 'c', quantityToProduce: 5 }];
    expect(previewQueueItems(ORDER, [pp()], live, NOW)).toEqual([]);
    expect(previewQueueItems(ORDER, [pp()], [{ ...live[0], status: 'FAILED' }], NOW)).toHaveLength(1);
  });

  it('a plate whose slicing failed is left out; a LAYOUT plate prints plateCount times; a PROJECT plate is locked', () => {
    expect(previewQueueItems(ORDER, [pp({ status: 'FAILED' })], [], NOW)).toEqual([]);
    expect(previewQueueItems(ORDER, [pp({ kind: 'LAYOUT', plateCount: 4 })], [], NOW)[0].count).toBe(4);
    expect(previewQueueItems(ORDER, [pp({ kind: 'PROJECT' })], [], NOW)[0].printerLocked).toBe(true);
  });
});
