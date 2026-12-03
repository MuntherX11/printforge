'use client';

import type { ScheduledPlateDto } from '@printforge/types';
import { cn } from '@/lib/utils';
import {
  OTHER_ORDER_FILL, TICK_HOURS, fillOf, outlineOf, segmentText, segmentsFor, type DayBlock, type ReadyTone, type Segment,
} from '@/lib/schedule/schedule-layout';
import { formatWhen, ms } from '@/lib/schedule/schedule-time';

interface Props {
  days: DayBlock[];
  /** More days than shown. */
  truncated: boolean;
  printers: ReadonlyArray<{ id: string; name: string }>;
  /** Plates drawn in their order's colour. */
  plates: ReadonlyArray<ScheduledPlateDto>;
  /** Plates drawn grey behind (other orders on the same printers). */
  others?: ReadonlyArray<ScheduledPlateDto>;
  colours: Map<string, string>;
  timeZone: string;
  now: number;
  /** Read out instead of the drawing; the table or the summary says the same in words. */
  label: string;
  /** Order swatches in the legend (the schedule page). */
  legendOrders?: ReadonlyArray<{ id: string; number: string }>;
  /** Orders past their target (amber outline) or late (red outline). */
  tones?: Map<string, ReadyTone>;
}

const pad = (n: number) => String(n % 24).padStart(2, '0');

/**
 * The calculator's timeline in PrintForge's look: a block per shop day, a row
 * per printer, shaded where no plate is started, each plate a segment in its
 * order's colour (late ones outlined red), and a line at "now". It scrolls
 * sideways inside its own box so the page never does.
 */
export function ScheduleTimeline({ days, truncated, printers, plates, others = [], colours, timeZone, now, label, legendOrders, tones }: Props) {
  if (days.length === 0 || printers.length === 0) return null;
  const title = (p: ScheduledPlateDto) =>
    `${p.orderNumber ?? 'Stock'} · ${segmentText(p)} · ${formatWhen(ms(p.start), now, timeZone)} – ${formatWhen(ms(p.end), now, timeZone)}${p.late || tones?.get(p.orderId ?? '') === 'late' ? ' · late' : tones?.get(p.orderId ?? '') === 'warn' ? ' · inside the margin' : ''}`;

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto rounded-md border border-gray-200 dark:border-gray-700" role="img" aria-label={label}>
        <div className="min-w-[560px] text-xs">
          <div className="grid grid-cols-[7rem_1fr] border-b border-gray-200 dark:border-gray-700">
            <div />
            <div className="relative h-5 text-[10px] text-gray-500 dark:text-gray-400">
              {TICK_HOURS.map(h => (
                <span key={h} className={cn('absolute top-1', h === 0 ? '' : h === 24 ? '-translate-x-full' : '-translate-x-1/2')}
                  style={{ left: `${(h / 24) * 100}%` }}>
                  {pad(h)}
                </span>
              ))}
            </div>
          </div>
          {days.map(day => printers.map((pr, i) => (
            <div key={`${day.start}:${pr.id}`}
              className={cn('grid grid-cols-[7rem_1fr] items-center',
                i === 0 ? 'border-t border-gray-200 first:border-t-0 dark:border-gray-700' : 'border-t border-gray-100 dark:border-gray-800')}>
              <div className="truncate px-2 py-1 text-gray-500 dark:text-gray-400">
                {i === 0 && <span className="font-semibold text-gray-800 dark:text-gray-200">{day.label}</span>}
                {i === 0 && day.off && <span> · day off</span>}
                {printers.length > 1 && <span className={cn('block truncate', i === 0 ? '' : 'pt-0')}>{pr.name}</span>}
              </div>
              <div className="relative h-7 border-l border-gray-200 bg-white dark:border-gray-700 dark:bg-gray-900">
                {day.bands.map((b, k) => (
                  <div key={k} aria-hidden="true"
                    className={cn('absolute inset-y-0', b.kind === 'off' ? 'bg-gray-200/80 dark:bg-gray-700/60' : 'bg-gray-100 dark:bg-gray-800')}
                    style={{ left: `${b.leftPct}%`, width: `${b.widthPct}%` }} />
                ))}
                {segmentsFor(others, pr.id, day).map(s => (
                  <Bar key={`o:${s.plate.key}`} seg={s} fill={OTHER_ORDER_FILL} title={title(s.plate)} />
                ))}
                {segmentsFor(plates, pr.id, day).map(s => (
                  <Bar key={s.plate.key} seg={s} fill={cn(fillOf(colours, s.plate), 'text-white', outlineOf(s.plate, tones))} title={title(s.plate)} />
                ))}
                {day.nowPct !== null && (
                  <div aria-hidden="true" title="Now" className="absolute -inset-y-px w-0.5 bg-gray-900 dark:bg-gray-100"
                    style={{ left: `${day.nowPct}%` }} />
                )}
              </div>
            </div>
          )))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
        <span className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="h-3 w-3 rounded-sm border border-gray-200 bg-gray-100 dark:border-gray-700 dark:bg-gray-800" /> No new plates started</span>
        {tones && [...tones.values()].includes('warn') && (
          <span className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="h-3 w-3 rounded-sm ring-2 ring-inset ring-amber-500 dark:ring-amber-300" /> Inside the margin</span>
        )}
        <span className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="h-3 w-3 rounded-sm ring-2 ring-inset ring-red-600 dark:ring-red-400" /> Late</span>
        <span className="inline-flex items-center gap-1.5"><i aria-hidden="true" className="h-3 w-0.5 bg-gray-900 dark:bg-gray-100" /> Now</span>
        {others.length > 0 && <span className="inline-flex items-center gap-1.5"><i aria-hidden="true" className={cn('h-3 w-3 rounded-sm', OTHER_ORDER_FILL)} /> Other orders</span>}
        {legendOrders?.map(o => (
          <span key={o.id} className="inline-flex items-center gap-1.5">
            <i aria-hidden="true" className={cn('h-3 w-3 rounded-sm', colours.get(o.id))} /> {o.number}
          </span>
        ))}
      </div>
      {truncated && <p className="text-xs text-gray-500 dark:text-gray-400">Only the first {days.length} days are drawn; the table lists every plate.</p>}
    </div>
  );
}

function Bar({ seg, fill, title }: { seg: Segment; fill: string; title: string }) {
  return (
    <div title={title}
      className={cn('absolute inset-y-1 overflow-hidden whitespace-nowrap rounded px-1 text-[10px] leading-5', fill,
        seg.contLeft && 'rounded-l-none', seg.contRight && 'rounded-r-none')}
      style={{ left: `${seg.leftPct}%`, width: `${seg.widthPct}%` }}>
      {segmentText(seg.plate)}
    </div>
  );
}
