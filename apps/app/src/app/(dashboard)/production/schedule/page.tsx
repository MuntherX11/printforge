'use client';

import { useMemo } from 'react';
import Link from 'next/link';
import { CalendarClock } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Loading } from '@/components/ui/loading';
import { EmptyState } from '@/components/ui/empty-state';
import { ScheduleTimeline } from '@/components/schedule/ScheduleTimeline';
import { OrdersList, PlatesTable, PrinterCards, UnscheduledList } from '@/components/schedule/SchedulePanels';
import { useSchedule } from '@/lib/schedule/use-schedule';
import { buildDays, orderColours, orderTones, printersWithPlates, sortForTable, timelineSpan } from '@/lib/schedule/schedule-layout';
import { ms } from '@/lib/schedule/schedule-time';

/**
 * Production → Schedule (v2.20.0): when every queued plate prints on each
 * printer, earliest due date first. Printer cards, the timeline (a block per
 * day, a row per printer), each order's ready time, the plates as a table, and
 * the jobs that could not be placed.
 */
export default function SchedulePage() {
  const { data, loading, error, unavailable, reload } = useSchedule();

  const view = useMemo(() => {
    if (!data) return null;
    const now = ms(data.now);
    const printerOrder = data.printers.map(p => p.id);
    const plates = sortForTable(data.plates, printerOrder);
    const colours = orderColours(data.plates);
    const span = timelineSpan(data.plates, now);
    const layout = span ? buildDays(span.from, span.to, now, data.settings) : { days: [], truncated: false };
    const printers = printersWithPlates(data.printers, data.plates);
    const legendOrders = [...colours.keys()].map(id => ({
      id, number: data.plates.find(p => p.orderId === id)?.orderNumber ?? '',
    }));
    return { now, plates, colours, layout, printers, legendOrders, tones: orderTones(data.orders) };
  }, [data]);

  const header = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Schedule</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400">When each plate prints, earliest due date first. No plate is started outside working hours.</p>
      </div>
      <Link href="/production"><Button variant="outline">Back to production</Button></Link>
    </div>
  );

  if (loading) return <Loading />;
  if (unavailable) {
    return <div className="space-y-6">{header}<Card><CardContent className="pt-6"><EmptyState icon={<CalendarClock className="h-12 w-12" />} title="The schedule is not available" /></CardContent></Card></div>;
  }
  if (!data || !view) {
    return (
      <div className="space-y-6">
        {header}
        <Card>
          <CardContent className="flex flex-wrap items-center gap-3 pt-6">
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error ?? 'Couldn\'t load the schedule'}</p>
            <Button size="sm" variant="outline" onClick={() => void reload()}>Try again</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-w-0 space-y-6">
      {header}

      <PrinterCards schedule={data} />

      {data.plates.length === 0 ? (
        <Card>
          <CardContent className="pt-6">
            <EmptyState icon={<CalendarClock className="h-12 w-12" />} title="Nothing is waiting to print" description="Queued jobs show up here with the time each plate prints." />
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader className="pb-3"><CardTitle>Timeline</CardTitle></CardHeader>
            <CardContent>
              <ScheduleTimeline
                days={view.layout.days}
                truncated={view.layout.truncated}
                printers={view.printers}
                plates={data.plates}
                colours={view.colours}
                tones={view.tones}
                timeZone={data.settings.timeZone}
                now={view.now}
                legendOrders={view.legendOrders}
                label={`Timeline of ${data.plates.length} plates on ${view.printers.length} printers; the plates table below lists the same`}
              />
            </CardContent>
          </Card>
          <OrdersList schedule={data} colours={view.colours} />
          <PlatesTable schedule={data} plates={view.plates} colours={view.colours} />
        </>
      )}

      <UnscheduledList schedule={data} />
    </div>
  );
}
