'use client';

import { useMemo } from 'react';
import type { OrderReadyDetailDto } from '@printforge/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatMinutes } from '@/lib/product-format';
import {
  TONE_TEXT, buildDays, orderColours, orderTones, printersWithPlates, readyStatus, timelineSpan,
} from '@/lib/schedule/schedule-layout';
import { formatWhen, ms } from '@/lib/schedule/schedule-time';
import { ScheduleTimeline } from './ScheduleTimeline';

/** There is something to say: plates on the schedule, or plates that could not be placed. */
export const hasReadyBy = (r: OrderReadyDetailDto | null): r is OrderReadyDetailDto =>
  !!r && (r.plates.length > 0 || r.missing.length > 0);

/**
 * "Ready by Thu 4 Dec, 14:30", then printing + hand work, then how it stands
 * against the due date (on target / inside the margin / late), whether it is a
 * preview, and the plates left out — in one short block.
 */
export function ReadySummary({ ready }: { ready: OrderReadyDetailDto }) {
  const now = ms(ready.now);
  const tz = ready.settings.timeZone;
  const readyBy = ms(ready.readyBy);
  const printedBy = ms(ready.printedBy);
  const status = readyStatus(ready, ready.settings.finishBeforeDueHours);

  return (
    <div className="space-y-0.5 text-sm">
      <p className="text-base font-semibold text-gray-900 dark:text-gray-100">
        {Number.isFinite(readyBy) ? `Ready by ${formatWhen(readyBy, now, tz)}` : 'Not on the schedule yet'}
      </p>
      {ready.assemblyMinutes > 0 && Number.isFinite(printedBy) && (
        <p className="text-gray-600 dark:text-gray-300">
          Printing done {formatWhen(printedBy, now, tz)} · then {formatMinutes(ready.assemblyMinutes)} of hand work
          {ready.assemblyFor.length > 0 ? ` (${ready.assemblyFor.join(', ')})` : ''}
        </p>
      )}
      {status && <p className={TONE_TEXT[status.tone]}>{status.text}</p>}
      {ready.preview && <p className="text-xs text-gray-500 dark:text-gray-400">Preview — jobs not created yet</p>}
      {ready.missing.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-300">Not counted: {ready.missing.join('; ')}</p>
      )}
    </div>
  );
}

/** The order's plates on its printers over its own time span; other orders' plates in grey behind. */
export function ReadyTimeline({ ready }: { ready: OrderReadyDetailDto }) {
  const now = ms(ready.now);
  const layout = useMemo(() => {
    const span = timelineSpan(ready.plates, now);
    if (!span) return null;
    const printers = printersWithPlates(ready.printers, ready.plates);
    const others = ready.otherPlates.filter(p => ms(p.end) > span.from && ms(p.start) <= span.to);
    return { ...buildDays(span.from, span.to, now, ready.settings), printers, others };
  }, [ready, now]);
  const colours = useMemo(() => orderColours(ready.plates), [ready.plates]);
  const tones = useMemo(() => orderTones([ready]), [ready]);
  if (!layout) return null;

  return (
    <ScheduleTimeline
      days={layout.days}
      truncated={layout.truncated}
      printers={layout.printers}
      plates={ready.plates}
      others={layout.others}
      colours={colours}
      tones={tones}
      timeZone={ready.settings.timeZone}
      now={now}
      label={`When this order's plates print: ${ready.plates.length} plates on ${layout.printers.length} printers`}
    />
  );
}

/** For an order with jobs but no print files card: the same answer as a small card of its own. */
export function ReadyByCard({ ready }: { ready: OrderReadyDetailDto }) {
  return (
    <Card>
      <CardHeader className="pb-3"><CardTitle>When it's ready</CardTitle></CardHeader>
      <CardContent className="space-y-4">
        <ReadySummary ready={ready} />
        <ReadyTimeline ready={ready} />
      </CardContent>
    </Card>
  );
}
