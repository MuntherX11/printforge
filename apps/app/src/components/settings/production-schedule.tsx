'use client';

import { useEffect, useState } from 'react';
import { SCHEDULE_BOUNDS, minutesOfDay, type ScheduleSettings, type WorkingDay } from '@printforge/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { cn } from '@/lib/utils';
import { factorText, failureText } from '@/lib/schedule/schedule-layout';
import { COMMON_TIME_ZONES, WEEKDAY_LONG, isValidTimeZone } from '@/lib/schedule/schedule-time';
import { useSchedule, useScheduleSettings } from '@/lib/schedule/use-schedule';

/** The number fields, edited as text and checked on save. */
const NUMBERS = [
  { key: 'changeoverMinutes', label: 'Time to clear a bed and start the next plate (min)', bounds: SCHEDULE_BOUNDS.changeoverMinutes },
  { key: 'defaultTimeFactorPct', label: 'Real print time vs slicer (%)', bounds: SCHEDULE_BOUNDS.timeFactorPct },
  { key: 'defaultFailurePct', label: 'Plates that fail and print again (%)', bounds: SCHEDULE_BOUNDS.failurePct },
  { key: 'finishBeforeDueHours', label: 'Have orders ready before the due date (hours)', bounds: SCHEDULE_BOUNDS.finishBeforeDueHours },
  { key: 'assemblyMinutesPerUnit', label: 'Hand work per unit for products with parts (min)', bounds: SCHEDULE_BOUNDS.assemblyMinutesPerUnit },
  {
    key: 'assemblyChargePerUnit', label: 'Charge for hand work, per unit (OMR)', bounds: SCHEDULE_BOUNDS.assemblyChargePerUnit,
    step: '0.001', decimals: 3, hint: 'Added to the price of products with parts, not marked up. 0.010 = OMR 1 per 100 units.',
  },
] as const;
type NumberField = { key: string; label: string; bounds: { min: number; max: number }; step?: string; decimals?: number; hint?: string };
const shown = (n: NumberField, v: number | undefined) =>
  v === undefined || v === null ? '' : n.decimals !== undefined ? Number(v).toFixed(n.decimals) : String(v);
type NumberKey = (typeof NUMBERS)[number]['key'];

interface Draft {
  timeZone: string;
  week: WorkingDay[];
  numbers: Record<NumberKey, string>;
}

const toDraft = (s: ScheduleSettings): Draft => ({
  timeZone: s.timeZone,
  week: s.week.map(d => ({ ...d })),
  numbers: Object.fromEntries(NUMBERS.map(n => [n.key, shown(n, s[n.key])])) as Record<NumberKey, string>,
});

/** The settings to send, or the first thing that is wrong in plain words. */
function fromDraft(d: Draft): { settings: ScheduleSettings } | { error: string } {
  const tz = d.timeZone.trim();
  if (!isValidTimeZone(tz)) return { error: `"${tz}" is not a time zone this browser knows (for example Asia/Muscat).` };
  for (let i = 0; i < 7; i++) {
    const day = d.week[i];
    if (day.off) continue;
    const a = minutesOfDay(day.start);
    const b = minutesOfDay(day.end);
    if (a === null || b === null) return { error: `${WEEKDAY_LONG[i]}: enter both times as HH:MM.` };
    if (b <= a) return { error: `${WEEKDAY_LONG[i]}: the last start must be after the first.` };
  }
  if (d.week.every(day => day.off)) return { error: 'At least one day must be a working day.' };
  const out: Partial<Record<NumberKey, number>> = {};
  for (const n of NUMBERS) {
    const v = Number(d.numbers[n.key]);
    if (d.numbers[n.key].trim() === '' || !Number.isFinite(v) || v < n.bounds.min || v > n.bounds.max) {
      return { error: `${n.label}: enter a number from ${n.bounds.min} to ${n.bounds.max}.` };
    }
    out[n.key] = v;
  }
  // An off day keeps valid times (the server checks every day's times): its own when they are good, else 07:00–23:00.
  const week = d.week.map(x => {
    const a = minutesOfDay(x.start);
    const b = minutesOfDay(x.end);
    return x.off && (a === null || b === null || b <= a) ? { off: true, start: '07:00', end: '23:00' } : { off: x.off, start: x.start, end: x.end };
  });
  return { settings: { timeZone: tz, week, ...(out as Record<NumberKey, number>) } };
}

const timeClass = 'h-9 w-full min-w-0 rounded-md border border-gray-300 bg-white px-2 text-sm dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-40';

/**
 * Settings → Production (ADMIN): the shop's time zone, when plates may be
 * started on each day of the week, and the numbers the schedule plans with.
 * Below, what each printer's own history taught the schedule (read only).
 * Shows nothing when the API has no such setting.
 */
export function ProductionScheduleSettings() {
  const { toast } = useToast();
  const res = useScheduleSettings();
  const schedule = useSchedule(!!res.data);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (res.data) setDraft(toDraft(res.data)); }, [res.data]);

  if (res.unavailable || (!res.data && !res.error)) return null;
  if (!draft) {
    return (
      <Card>
        <CardHeader><CardTitle>Production</CardTitle></CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">{res.error}</p>
          <Button size="sm" variant="outline" onClick={() => void res.reload()}>Try again</Button>
        </CardContent>
      </Card>
    );
  }

  const setDay = (i: number, patch: Partial<WorkingDay>) =>
    setDraft(d => (d ? { ...d, week: d.week.map((x, k) => (k === i ? { ...x, ...patch } : x)) } : d));

  async function save() {
    if (!draft) return;
    const r = fromDraft(draft);
    if ('error' in r) { setError(r.error); return; }
    setError(null);
    try {
      await res.save(r.settings);
      toast('success', 'Production settings saved');
      void schedule.reload();
    } catch (err) {
      toast('error', (err instanceof Error && err.message) || 'Couldn\'t save the production settings');
    }
  }

  const printers = schedule.data?.printers ?? [];

  return (
    <Card>
      <CardHeader><CardTitle>Production</CardTitle></CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Printers may run through the night, but a plate is only started inside these hours. The schedule and each order&apos;s &quot;Ready by&quot; use them.
        </p>

        <div className="max-w-sm">
          <Input label="Shop time zone" list="pf-time-zones" value={draft.timeZone}
            onChange={e => setDraft({ ...draft, timeZone: e.target.value })} autoComplete="off" />
          <datalist id="pf-time-zones">{COMMON_TIME_ZONES.map(z => <option key={z} value={z} />)}</datalist>
        </div>

        <div className="relative overflow-x-auto">
          <table className="w-full min-w-[320px] text-sm">
            <caption className="sr-only">When plates may be started on each day</caption>
            <thead>
              <tr className="border-b text-left text-xs font-medium text-gray-500 dark:border-gray-700 dark:text-gray-400">
                <th scope="col" className="py-1.5 pr-3 font-medium">Day</th>
                <th scope="col" className="py-1.5 pr-3 font-medium">Day off</th>
                <th scope="col" className="py-1.5 pr-3 font-medium">First start</th>
                <th scope="col" className="py-1.5 font-medium">Last start</th>
              </tr>
            </thead>
            <tbody>
              {draft.week.map((d, i) => (
                <tr key={WEEKDAY_LONG[i]} className="border-b last:border-0 dark:border-gray-800">
                  <th scope="row" className={cn('py-2 pr-3 text-left font-medium', d.off ? 'text-gray-400' : 'text-gray-800 dark:text-gray-200')}>{WEEKDAY_LONG[i]}</th>
                  <td className="py-2 pr-3">
                    <input type="checkbox" checked={d.off} onChange={e => setDay(i, { off: e.target.checked })}
                      aria-label={`${WEEKDAY_LONG[i]} is a day off`} className="h-4 w-4 rounded border-gray-300 text-brand-600 focus-visible:ring-brand-500" />
                  </td>
                  <td className="py-2 pr-3">
                    <input type="time" value={d.start} disabled={d.off} onChange={e => setDay(i, { start: e.target.value })}
                      aria-label={`${WEEKDAY_LONG[i]} first start`} className={timeClass} />
                  </td>
                  <td className="py-2">
                    <input type="time" value={d.end} disabled={d.off} onChange={e => setDay(i, { end: e.target.value })}
                      aria-label={`${WEEKDAY_LONG[i]} last start`} className={timeClass} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          {(NUMBERS as ReadonlyArray<NumberField & { key: NumberKey }>).map(n => (
            <div key={n.key}>
              <Input label={n.label} type="number" inputMode="decimal" min={n.bounds.min} max={n.bounds.max} step={n.step ?? 'any'}
                value={draft.numbers[n.key]}
                onChange={e => setDraft({ ...draft, numbers: { ...draft.numbers, [n.key]: e.target.value } })} />
              {n.hint && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">{n.hint}</p>}
            </div>
          ))}
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400">
          The time and failure numbers are used for a printer until it has enough finished prints of its own.
        </p>

        {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <Button onClick={() => void save()} disabled={res.saving}>{res.saving ? 'Saving…' : 'Save production settings'}</Button>

        {printers.length > 0 && (
          <div className="space-y-1 border-t pt-4 dark:border-gray-700">
            <h4 className="text-sm font-semibold text-gray-700 dark:text-gray-200">What each printer&apos;s history shows</h4>
            <ul className="space-y-1 text-sm text-gray-600 dark:text-gray-300">
              {printers.map(p => (
                <li key={p.id}><span className="font-medium text-gray-800 dark:text-gray-200">{p.name}:</span> {factorText(p).replace(/^Takes/, 'takes')}, {failureText(p).replace(/^Fails/, 'fails')}</li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
