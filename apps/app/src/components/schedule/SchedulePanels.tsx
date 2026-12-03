'use client';

import Link from 'next/link';
import type { OrderReadyDto, ScheduleDto, ScheduledPlateDto } from '@printforge/types';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { formatMinutes } from '@/lib/product-format';
import { cn } from '@/lib/utils';
import { TONE_TEXT, factorText, failureText, fillOf, readyStatus, type ReadyTone } from '@/lib/schedule/schedule-layout';
import { formatWhen, ms } from '@/lib/schedule/schedule-time';

const tile = 'rounded-lg border border-gray-200 bg-white px-4 py-3 dark:border-gray-700 dark:bg-gray-900';

/** One small card per printer: busy until, and the numbers it is planned with. */
export function PrinterCards({ schedule }: { schedule: ScheduleDto }) {
  const now = ms(schedule.now);
  const tz = schedule.settings.timeZone;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {schedule.printers.map(p => {
        const busy = ms(p.busyUntil);
        return (
          <div key={p.id} className={cn(tile, 'space-y-1')}>
            <div className="flex items-center justify-between gap-2">
              <p className="truncate font-semibold text-gray-900 dark:text-gray-100">{p.name}</p>
              {!p.available && <Badge variant="warning">Not in use</Badge>}
            </div>
            <p className="text-sm text-gray-700 dark:text-gray-300">
              {!p.available ? 'Nothing is planned on it' : Number.isFinite(busy) ? `Busy until ${formatWhen(busy, now, tz)}` : 'Free now'}
            </p>
            {p.note && <p className="text-xs text-amber-700 dark:text-amber-300">{p.note}</p>}
            <p className="text-xs text-gray-500 dark:text-gray-400">{factorText(p)}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400">{failureText(p)}</p>
          </div>
        );
      })}
    </div>
  );
}

const toneOf = (o: OrderReadyDto): ReadyTone | null => (o.late ? 'late' : o.pastTarget ? 'warn' : null);

/** Every order with plates on the schedule, when it will be ready, and how it stands against its due date. */
export function OrdersList({ schedule, colours }: { schedule: ScheduleDto; colours: Map<string, string> }) {
  if (schedule.orders.length === 0) return null;
  const now = ms(schedule.now);
  const tz = schedule.settings.timeZone;
  const orders = [...schedule.orders].sort((a, b) => (ms(a.readyBy) || Infinity) - (ms(b.readyBy) || Infinity));
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle>Orders</CardTitle></CardHeader>
      <CardContent className="p-0">
        <ul className="divide-y divide-gray-100 dark:divide-gray-800">
          {orders.map(o => {
            const status = readyStatus(o, schedule.settings.finishBeforeDueHours);
            const tone = toneOf(o);
            const readyBy = ms(o.readyBy);
            return (
              <li key={o.orderId} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2.5 text-sm sm:px-6">
                <span aria-hidden="true" className={cn('inline-block h-2.5 w-2.5 flex-shrink-0 rounded-full', colours.get(o.orderId) ?? 'bg-gray-500')} />
                <Link href={`/orders/${o.orderId}`} className="font-medium text-brand-600 hover:underline dark:text-brand-400">{o.orderNumber}</Link>
                <span className={cn(tone ? TONE_TEXT[tone] : 'text-gray-700 dark:text-gray-300')}>
                  {Number.isFinite(readyBy) ? `Ready by ${formatWhen(readyBy, now, tz)}` : 'Not on the schedule yet'}
                </span>
                {status && <span className={cn('text-xs', TONE_TEXT[status.tone])}>{status.text}</span>}
                {o.missing.length > 0 && <span className="text-xs text-amber-700 dark:text-amber-300">{o.missing.length} not counted</span>}
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}

/** Every placed plate, as the calculator's table: printer, order, plate, units, start, done, waits, late. */
export function PlatesTable({ schedule, plates, colours }: { schedule: ScheduleDto; plates: ScheduledPlateDto[]; colours: Map<string, string> }) {
  const now = ms(schedule.now);
  const tz = schedule.settings.timeZone;
  const names = new Map(schedule.printers.map(p => [p.id, p.name]));
  // The last plate on a printer has nothing to wait for.
  const lastKey = new Map<string, string>();
  for (const p of plates) lastKey.set(p.printerId, p.key);
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle>Plates</CardTitle></CardHeader>
      <CardContent className="p-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Printer</TableHead>
              <TableHead>Order</TableHead>
              <TableHead>Plate</TableHead>
              <TableHead className="text-right">Units</TableHead>
              <TableHead>Start</TableHead>
              <TableHead>Done</TableHead>
              <TableHead className="relative"><span className="sr-only">Waits and late</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {plates.map(p => (
              <TableRow key={p.key}>
                <TableCell className="whitespace-nowrap">{names.get(p.printerId) ?? '—'}</TableCell>
                <TableCell className="whitespace-nowrap">
                  <span aria-hidden="true" className={cn('mr-2 inline-block h-2.5 w-2.5 rounded-full', fillOf(colours, p))} />
                  {p.orderId ? <Link href={`/orders/${p.orderId}`} className="text-brand-600 hover:underline dark:text-brand-400">{p.orderNumber}</Link> : 'Stock'}
                </TableCell>
                <TableCell>
                  <span className="break-words">{p.label}</span>
                  {p.of > 1 && <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">{p.seq}/{p.of}</span>}
                  {p.status === 'RUNNING' && <span className="ml-1 text-xs text-green-700 dark:text-green-400">printing</span>}
                  {p.status === 'PREVIEW' && <span className="ml-1 text-xs text-gray-500 dark:text-gray-400">no job yet</span>}
                </TableCell>
                <TableCell className="text-right font-mono tabular-nums">{p.units}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{formatWhen(ms(p.start), now, tz)}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{formatWhen(ms(p.end), now, tz)}</TableCell>
                <TableCell className="whitespace-nowrap text-xs">
                  {lastKey.get(p.printerId) !== p.key && p.waitMinutes >= 1 && (
                    <span className="text-gray-500 dark:text-gray-400">waits {formatMinutes(p.waitMinutes)}</span>
                  )}
                  {p.late && <Badge variant="error" className="ml-2">Late</Badge>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

/** Jobs that could not be placed, each with why. */
export function UnscheduledList({ schedule }: { schedule: ScheduleDto }) {
  if (schedule.unscheduled.length === 0) return null;
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle>Not on the schedule</CardTitle></CardHeader>
      <CardContent>
        <ul className="space-y-2 text-sm">
          {schedule.unscheduled.map(u => (
            <li key={u.jobId} className="flex flex-wrap gap-x-2">
              <Link href={`/production/${u.jobId}`} className="font-medium text-brand-600 hover:underline dark:text-brand-400">{u.name}</Link>
              {u.orderNumber && <span className="text-gray-500 dark:text-gray-400">({u.orderNumber})</span>}
              <span className="text-amber-700 dark:text-amber-300">{u.reason}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
