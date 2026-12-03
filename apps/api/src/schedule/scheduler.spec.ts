import { DEFAULT_SCHEDULE_SETTINGS, type ScheduleSettings } from '@printforge/types';
import { HORIZON_DAYS, MAX_PLATES, REASONS, schedule, type QueueItem, type SchedPrinter } from './scheduler';

/**
 * The production schedule (v2.20.0). Muscat (UTC+4), every day 07:00–23:00,
 * changeover 10 minutes; printers at factor 1 and no failure margin unless a
 * test says otherwise. "Now" is Thursday 3 Dec 2026, 10:00 in the shop.
 */

const L = (local: string) => Date.parse(`${local}:00+04:00`);
const NOW = L('2026-12-03T10:00');
const settings = (o: Partial<ScheduleSettings> = {}): ScheduleSettings => ({ ...DEFAULT_SCHEDULE_SETTINGS, changeoverMinutes: 10, ...o });
const printer = (id: string, o: Partial<SchedPrinter> = {}): SchedPrinter => ({ id, name: id.toUpperCase(), available: true, note: null, timeFactor: 1, failureRate: 0, ...o });

let n = 0;
const item = (o: Partial<QueueItem> = {}): QueueItem => {
  const id = `job${++n}`;
  return {
    keyBase: `${id}:jp`, group: `job:${id}`, jobId: id, jobIds: [id], orderPlateId: null, orderId: 'o1', orderNumber: 'ORD-1', label: 'Box x12',
    printerId: 'k1', printerLocked: false, slicerMinutes: 60, count: 1, unitsPerPlate: 12, status: 'QUEUED', startedAt: null,
    dueDate: null, createdAt: L('2026-12-01T09:00') + n, ...o,
  };
};
const run = (items: QueueItem[], printers: SchedPrinter[] = [printer('k1')], s: ScheduleSettings = settings(), now = NOW) =>
  schedule({ now, settings: s, printers, items });
const times = (r: ReturnType<typeof run>) => r.plates.map((p) => [p.key.split(':')[0], p.start, p.end]);
const at = (local: string) => new Date(L(local)).toISOString();

describe('placing plates in time', () => {
  it('back to back on one printer, a changeover between plates', () => {
    const r = run([item({ count: 3 })]);
    expect(r.plates.map((p) => [p.seq, p.of, p.start, p.end, p.waitMinutes])).toEqual([
      [1, 3, at('2026-12-03T10:00'), at('2026-12-03T11:00'), 0],
      [2, 3, at('2026-12-03T11:10'), at('2026-12-03T12:10'), 0],
      [3, 3, at('2026-12-03T12:20'), at('2026-12-03T13:20'), 0],
    ]);
    expect(r.plates[0].key).toMatch(/^job\d+:jp:1$/);
    expect(r.busyUntil.get('k1')).toBe(L('2026-12-03T13:20'));
  });

  it('a plate may print through the night, but the next one only starts when hours open (+ changeover)', () => {
    const r = run([item({ slicerMinutes: 13 * 60, count: 2 })]);
    // 10:00 + 13 h = 23:00: past the last start, so the bed waits until 07:00, then 10 minutes changeover.
    expect(r.plates[0]).toMatchObject({ end: at('2026-12-03T23:00'), nextStart: at('2026-12-04T07:10'), waitMinutes: 480 });
    expect(r.plates[1].start).toBe(at('2026-12-04T07:10'));
  });

  it('nothing starts before the day opens', () => {
    const r = run([item()], undefined, undefined, L('2026-12-03T05:00'));
    expect(r.plates[0].start).toBe(at('2026-12-03T07:00'));
  });

  it('a changeover that runs past the last start of the day pushes the next plate to the morning', () => {
    const r = run([item({ slicerMinutes: 12 * 60 + 55, count: 2 })]);
    // Ends 22:55; changeover to 23:05 is after hours.
    expect(r.plates[1].start).toBe(at('2026-12-04T07:00'));
  });

  it('days off: no plate is started on them, a plate already printing keeps printing', () => {
    const week = DEFAULT_SCHEDULE_SETTINGS.week.map((d, i) => (i === 5 || i === 6 ? { ...d, off: true } : d));
    const r = run([item({ slicerMinutes: 14 * 60, count: 2 })], undefined, settings({ week }));
    expect(r.plates[0].end).toBe(at('2026-12-04T00:00'));
    expect(r.plates[1].start).toBe(at('2026-12-06T07:10'));
  });

  it('the printer factor and failure margin stretch every plate', () => {
    const r = run([item({ slicerMinutes: 100 })], [printer('k1', { timeFactor: 1.2, failureRate: 0.05 })]);
    expect(r.plates[0]).toMatchObject({ slicerMinutes: 100, plannedMinutes: 126, end: at('2026-12-03T12:06') });
  });

  it('times are the shop zone, not UTC: a UTC-evening "now" is already the next shop day', () => {
    // 19:30 UTC = 23:30 in Muscat: the first start is 07:00 on Friday.
    const r = run([item()], undefined, undefined, Date.parse('2026-12-03T19:30:00Z'));
    expect(r.plates[0].start).toBe(at('2026-12-04T07:00'));
  });
});

describe('the order of work', () => {
  it('earliest due date first, then the oldest; no due date after every dated one', () => {
    const r = run([
      item({ keyBase: 'none-old', createdAt: L('2026-11-01T09:00') }),
      item({ keyBase: 'due-late', dueDate: L('2026-12-20T00:00') }),
      item({ keyBase: 'due-soon-new', dueDate: L('2026-12-05T00:00'), createdAt: L('2026-12-02T09:00') }),
      item({ keyBase: 'due-soon-old', dueDate: L('2026-12-05T00:00'), createdAt: L('2026-12-01T08:00') }),
    ]);
    expect(r.plates.map((p) => p.key.replace(/:1$/, ''))).toEqual(['due-soon-old', 'due-soon-new', 'due-late', 'none-old']);
  });

  it('a running plate is never moved: it keeps its real start, and dated work waits behind it', () => {
    const r = run([
      item({ keyBase: 'urgent', dueDate: L('2026-12-03T00:00') }),
      item({ keyBase: 'printing', status: 'RUNNING', startedAt: L('2026-12-03T09:30') }),
    ]);
    expect(times(r)).toEqual([
      ['printing', at('2026-12-03T09:30'), at('2026-12-03T10:30')],
      ['urgent', at('2026-12-03T10:40'), at('2026-12-03T11:40')],
    ]);
    expect(r.plates[0].status).toBe('RUNNING');
  });

  it('a running plate already past its planned end ends in 5 minutes', () => {
    const r = run([item({ status: 'RUNNING', startedAt: L('2026-12-03T08:00') })]);
    expect(r.plates[0]).toMatchObject({ start: at('2026-12-03T08:00'), end: at('2026-12-03T10:05'), status: 'RUNNING' });
  });

  it('a running job of several plates: plates that must be done by now are not shown again', () => {
    // 60 + 10 changeover a plate; started 07:30, at 10:00 two whole cycles (140 min) have passed.
    const r = run([item({ count: 4, status: 'RUNNING', startedAt: L('2026-12-03T07:30') })]);
    expect(r.plates.map((p) => [p.seq, p.status, p.start, p.end])).toEqual([
      [3, 'RUNNING', at('2026-12-03T09:50'), at('2026-12-03T10:50')],
      [4, 'QUEUED', at('2026-12-03T11:00'), at('2026-12-03T12:00')],
    ]);
  });

  it('a running job of several plate rows: the plate printing now is found across the rows', () => {
    // Row A: 2 plates of 60 min; row B: 3 plates of 30 min; changeover 10. Started 06:50:
    // A1 06:50, A2 08:00, B1 09:10, B2 09:50 (printing at 10:00), B3 queued after it.
    const started = L('2026-12-03T06:50');
    const r = run([
      item({ keyBase: 'A', group: 'job:R', jobId: 'R', count: 2, status: 'RUNNING', startedAt: started }),
      item({ keyBase: 'B', group: 'job:R', jobId: 'R', count: 3, slicerMinutes: 30, status: 'RUNNING', startedAt: started }),
    ]);
    expect(r.plates.map((p) => [p.key, p.status, p.start, p.end])).toEqual([
      ['B:2', 'RUNNING', at('2026-12-03T09:50'), at('2026-12-03T10:20')],
      ['B:3', 'QUEUED', at('2026-12-03T10:30'), at('2026-12-03T11:00')],
    ]);
  });

  it('a running job whose time is all used up keeps its last plate printing, 5 minutes to go', () => {
    const r = run([
      item({ keyBase: 'A', group: 'job:R', jobId: 'R', count: 1, status: 'RUNNING', startedAt: L('2026-12-03T06:00') }),
      item({ keyBase: 'B', group: 'job:R', jobId: 'R', count: 1, status: 'RUNNING', startedAt: L('2026-12-03T06:00') }),
    ]);
    expect(r.plates.map((p) => [p.key, p.status, p.end])).toEqual([['B:1', 'RUNNING', at('2026-12-03T10:05')]]);
  });

  it('the plates of one job stay together on its printer, in their order', () => {
    const r = run([
      item({ keyBase: 'a1', group: 'job:A', jobId: 'A', dueDate: L('2026-12-05T00:00') }),
      item({ keyBase: 'b', dueDate: L('2026-12-06T00:00') }),
      item({ keyBase: 'a2', group: 'job:A', jobId: 'A', dueDate: L('2026-12-05T00:00') }),
    ]);
    expect(r.plates.map((p) => p.key.replace(/:1$/, ''))).toEqual(['a1', 'a2', 'b']);
  });
});

describe('printers', () => {
  it('work without a printer goes to the available printer free earliest, and the whole job follows it', () => {
    const r = run([
      item({ keyBase: 'busy', printerId: 'k1', slicerMinutes: 300, dueDate: L('2026-12-04T00:00') }),
      item({ keyBase: 'free1', group: 'job:F', printerId: null, dueDate: L('2026-12-09T00:00') }),
      item({ keyBase: 'free2', group: 'job:F', printerId: null, dueDate: L('2026-12-09T00:00') }),
    ], [printer('k1'), printer('hi')]);
    expect(r.plates.filter((p) => p.key.startsWith('free')).map((p) => p.printerId)).toEqual(['hi', 'hi']);
  });

  it('an unavailable printer gets nothing; its work is listed with the reason', () => {
    const r = run([item({ printerId: 'k1' }), item({ printerId: null })], [printer('k1', { available: false, note: 'in maintenance' }), printer('hi')]);
    expect(r.plates.map((p) => p.printerId)).toEqual(['hi']);
    expect(r.unplaced).toEqual([expect.objectContaining({ plates: 1, reason: REASONS.unavailable('K1', 'in maintenance') })]);
    expect(r.unplaced[0].reason).toBe('K1 is not available (in maintenance) — nothing is scheduled on it');
  });

  it('no printer available at all', () => {
    const r = run([item({ printerId: null })], [printer('k1', { available: false, note: null })]);
    expect(r.unplaced[0].reason).toBe(REASONS.noPrinterAvailable);
  });

  it('a printer that is not in the list', () => {
    expect(run([item({ printerId: 'gone' })]).unplaced[0].reason).toBe(REASONS.unknownPrinter);
  });

  it('multi-colour work goes only to its own printer, never to a free one', () => {
    const r = run([
      item({ keyBase: 'mc', printerId: 'hi', printerLocked: true }),
      item({ keyBase: 'mc-none', printerId: null, printerLocked: true }),
    ], [printer('k1'), printer('hi')]);
    expect(r.plates.map((p) => [p.key, p.printerId])).toEqual([['mc:1', 'hi']]);
    expect(r.unplaced.map((u) => u.reason)).toEqual([REASONS.noPrinterLocked]);
  });

  it('a printing job without a printer cannot be placed', () => {
    expect(run([item({ printerId: null, status: 'RUNNING', startedAt: NOW })]).unplaced[0].reason).toBe(REASONS.runningNoPrinter);
  });
});

describe('due dates', () => {
  it('a plate is late when it ends after the end of its due day in the shop', () => {
    const due = Date.parse('2026-12-03T00:00:00Z'); // entered as "3 Dec"
    const r = run([item({ dueDate: due, slicerMinutes: 13 * 60 }), item({ dueDate: due, slicerMinutes: 60 })]);
    // First ends 23:00 on the 3rd: on time. The second starts on the 4th: late.
    expect(r.plates.map((p) => p.late)).toEqual([false, true]);
    expect(r.plates[0].dueDate).toBe('2026-12-03T00:00:00.000Z');
  });

  it('no due date: never late', () => {
    expect(run([item({ slicerMinutes: 50 * 60 })]).plates[0]).toMatchObject({ late: false, dueDate: null });
  });
});

describe('bounds and things that cannot be placed', () => {
  it('a plate without print time is listed, the rest of the job is placed', () => {
    const r = run([item({ keyBase: 'a', group: 'job:A', slicerMinutes: 0 }), item({ keyBase: 'b', group: 'job:A' })]);
    expect(r.plates.map((p) => p.key)).toEqual(['b:1']);
    expect(r.unplaced[0]).toMatchObject({ reason: REASONS.noTime, plates: 1 });
  });

  it(`stops at ${HORIZON_DAYS} days ahead: the rest is "too far ahead"`, () => {
    // 24 h plates: about one plate a day.
    const r = run([item({ slicerMinutes: 24 * 60, count: 100 })]);
    expect(r.plates.length).toBeLessThan(HORIZON_DAYS + 2);
    expect(r.unplaced).toEqual([expect.objectContaining({ reason: REASONS.tooFar, plates: 100 - r.plates.length })]);
  });

  it(`never places more than ${MAX_PLATES} plates, however many are asked for`, () => {
    const r = run([item({ slicerMinutes: 1, count: 1_000_000 })], [printer('k1'), printer('hi')]);
    expect(r.plates.length).toBeLessThanOrEqual(MAX_PLATES);
    expect(r.unplaced[0].reason).toBe(REASONS.tooFar);
    expect(r.plates.length + r.unplaced[0].plates).toBe(1_000_000);
  });

  it('once a job runs too far ahead, its later plates are too far as well', () => {
    const r = run([item({ group: 'job:A', slicerMinutes: 24 * 60, count: 80 }), item({ keyBase: 'tail', group: 'job:A' })]);
    expect(r.unplaced.map((u) => [u.item.keyBase.startsWith('tail'), u.reason])).toContainEqual([true, REASONS.tooFar]);
  });

  it('no working hours at all: every plate is listed, nothing throws', () => {
    const week = DEFAULT_SCHEDULE_SETTINGS.week.map((d) => ({ ...d, off: true }));
    const r = run([item({ count: 3 })], undefined, settings({ week }));
    expect(r.plates).toEqual([]);
    expect(r.unplaced).toEqual([expect.objectContaining({ plates: 3, reason: REASONS.noHours })]);
  });

  it('preview plates are placed like queued ones and keep their status', () => {
    const r = run([item({ status: 'PREVIEW', jobId: null, jobIds: [] })]);
    expect(r.plates[0]).toMatchObject({ status: 'PREVIEW', jobId: null });
  });
});
