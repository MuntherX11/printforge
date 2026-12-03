import { DEFAULT_SCHEDULE_SETTINGS } from '@printforge/types';
import { marginsByPrinter, marginsOf, median, type HistoryJob } from './printer-history';

/** What a printer's own history says (v2.20.0), and the defaults until it says enough. */

let seq = 0;
const job = (o: Partial<HistoryJob> = {}): HistoryJob => ({
  id: `j${++seq}`, printerId: 'p1', status: 'COMPLETED', printDuration: 60 * 60, orderPlateId: null,
  finishedAt: new Date(Date.UTC(2026, 10, 1) + seq * 60_000), plates: [{ plateMinutes: 60, plateCount: 1 }], ...o,
});
const S = DEFAULT_SCHEDULE_SETTINGS;

describe('the time factor', () => {
  it('too few samples: the default from Settings', () => {
    const m = marginsOf([job(), job()], { ...S, defaultTimeFactorPct: 110 });
    expect(m).toMatchObject({ timeFactor: 1.1, timeFactorSource: 'DEFAULT', timeSamples: 2 });
  });

  it('enough samples: the median of real over planned (an outlier does not move it)', () => {
    const jobs = [72, 66, 70, 300, 69].map((min) => job({ printDuration: min * 60 }));
    expect(marginsOf(jobs, S)).toMatchObject({ timeFactor: 1.167, timeFactorSource: 'HISTORY', timeSamples: 5 });
  });

  it('real minutes over the slicer minutes of the plate', () => {
    const jobs = Array.from({ length: 5 }, () => job({ printDuration: 99 * 60, plates: [{ plateMinutes: 90, plateCount: 1 }] }));
    expect(marginsOf(jobs, S).timeFactor).toBe(1.1);
  });

  it('a job of several plates is never finished by a bridge: its hand-typed time is left out of the factor', () => {
    const jobs = [
      ...Array.from({ length: 3 }, () => job({ printDuration: 60 * 60, plates: [{ plateMinutes: 60, plateCount: 4 }] })),
      ...Array.from({ length: 2 }, () => job({ printDuration: 60 * 60, plates: [{ plateMinutes: 30, plateCount: 1 }, { plateMinutes: 30, plateCount: 1 }] })),
    ];
    expect(marginsOf(jobs, S)).toMatchObject({ timeFactorSource: 'DEFAULT', timeSamples: 0, failureSamples: 5 });
  });

  it('skips jobs without a reported time, without plates, or planned under 5 minutes', () => {
    const jobs = [
      ...Array.from({ length: 4 }, () => job()),
      job({ printDuration: null }), job({ printDuration: 0 }), job({ plates: [] }), job({ plates: [{ plateMinutes: 4, plateCount: 1 }] }),
    ];
    expect(marginsOf(jobs, S)).toMatchObject({ timeFactorSource: 'DEFAULT', timeSamples: 4 });
  });

  it('uses only the latest 30', () => {
    const old = Array.from({ length: 30 }, (_, i) => job({ printDuration: 120 * 60, finishedAt: new Date(Date.UTC(2026, 8, 1, 0, i)) }));
    const recent = Array.from({ length: 30 }, (_, i) => job({ printDuration: 60 * 60, finishedAt: new Date(Date.UTC(2026, 10, 1, 0, i)) }));
    expect(marginsOf([...old, ...recent], S)).toMatchObject({ timeFactor: 1, timeSamples: 30 });
  });

  it('is clamped to 0.5 .. 3', () => {
    expect(marginsOf(Array.from({ length: 5 }, () => job({ printDuration: 10 * 60 })), S).timeFactor).toBe(0.5);
    expect(marginsOf(Array.from({ length: 5 }, () => job({ printDuration: 600 * 60 })), S).timeFactor).toBe(3);
  });

  it('jobs of one shared plate are one print: their shares of the time and of the plan added up', () => {
    // Two parts share a 90-minute plate (60 + 30); the printer took 99 minutes, shared 66 + 33 by the bridge.
    const jobs = Array.from({ length: 5 }, (_, i) => [
      job({ orderPlateId: `op${i}`, printDuration: 66 * 60, plates: [{ plateMinutes: 60, plateCount: 1 }] }),
      job({ orderPlateId: `op${i}`, printDuration: 33 * 60, plates: [{ plateMinutes: 30, plateCount: 1 }] }),
    ]).flat();
    expect(marginsOf(jobs, S)).toMatchObject({ timeFactor: 1.1, timeSamples: 5, failureSamples: 5 });
  });

  it('a shared plate where one job has no time reported is not a time sample', () => {
    const jobs = Array.from({ length: 5 }, (_, i) => [
      job({ orderPlateId: `op${i}`, printDuration: 66 * 60 }),
      job({ orderPlateId: `op${i}`, printDuration: null }),
    ]).flat();
    expect(marginsOf(jobs, S).timeSamples).toBe(0);
  });
});

describe('the failure rate', () => {
  it('too few finished prints: the default', () => {
    expect(marginsOf([job({ status: 'FAILED' })], S)).toMatchObject({ failureRate: 0.05, failureSource: 'DEFAULT', failureSamples: 1 });
  });

  it('failed over completed + failed, once there are 10', () => {
    const jobs = [...Array.from({ length: 9 }, () => job()), job({ status: 'FAILED', printDuration: null })];
    expect(marginsOf(jobs, S)).toMatchObject({ failureRate: 0.1, failureSource: 'HISTORY', failureSamples: 10 });
  });

  it('is clamped to 0.5', () => {
    const jobs = Array.from({ length: 10 }, () => job({ status: 'FAILED' }));
    expect(marginsOf(jobs, S).failureRate).toBe(0.5);
  });

  it('a shared plate that failed counts once; its reprint that worked counts too', () => {
    const jobs = [
      job({ orderPlateId: 'op', status: 'FAILED' }), job({ orderPlateId: 'op', status: 'FAILED' }),
      job({ orderPlateId: 'op', status: 'COMPLETED' }), job({ orderPlateId: 'op', status: 'COMPLETED' }),
    ];
    expect(marginsOf(jobs, S).failureSamples).toBe(2);
  });
});

describe('per printer', () => {
  it('each printer reads its own jobs; one without history gets the defaults', () => {
    const jobs = [...Array.from({ length: 5 }, () => job({ printDuration: 66 * 60 })), job({ printerId: 'p2' })];
    const m = marginsByPrinter(['p1', 'p2', 'p3'], jobs, S);
    expect(m.get('p1')).toMatchObject({ timeFactor: 1.1, timeFactorSource: 'HISTORY' });
    expect(m.get('p2')).toMatchObject({ timeFactor: 1, timeFactorSource: 'DEFAULT', timeSamples: 1 });
    expect(m.get('p3')).toMatchObject({ timeFactorSource: 'DEFAULT', failureSource: 'DEFAULT', timeSamples: 0, failureSamples: 0 });
  });

  it('median of an even count is the middle pair', () => {
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});
