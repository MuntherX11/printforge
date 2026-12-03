'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { OrderReadyDetailDto, ScheduleDto, ScheduleSettings } from '@printforge/types';
import { ApiError, api } from '@/lib/api';

export interface Resource<T> {
  data: T | null;
  /** The first load is running. */
  loading: boolean;
  /** Why it could not be loaded; null when it was, or when the route is not there. */
  error: string | null;
  /** The API has no such route (404) or this user may not read it (403): show nothing. */
  unavailable: boolean;
  reload: () => Promise<void>;
}

const errorText = (err: unknown, fallback: string) => (err instanceof Error && err.message) || fallback;

/**
 * GET `path` into state. A 404/403 is "not available" (render nothing), not an
 * error. A late answer never replaces a newer one. `refreshKey` changing loads
 * again; `pollMs` reloads quietly on a timer.
 */
function useResource<T>(path: string | null, valid: (x: unknown) => x is T, refreshKey?: unknown, pollMs?: number): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(path !== null);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try {
      const res = await api.get<unknown>(path);
      if (n !== seq.current) return;
      if (valid(res)) { setData(res); setUnavailable(false); } else { setData(null); setUnavailable(true); }
      setError(null);
    } catch (err) {
      if (n !== seq.current) return;
      if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
        setData(null); setUnavailable(true); setError(null);
      } else {
        setError(errorText(err, 'Couldn\'t load the schedule'));
      }
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [path, valid]);

  useEffect(() => { void reload(); }, [reload, refreshKey]);

  useEffect(() => {
    if (!pollMs || !path) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') void reload(); }, pollMs);
    return () => clearInterval(t);
  }, [pollMs, path, reload]);

  return { data, loading, error, unavailable, reload };
}

const isSettings = (x: unknown): x is ScheduleSettings =>
  !!x && typeof x === 'object' && typeof (x as ScheduleSettings).timeZone === 'string' && Array.isArray((x as ScheduleSettings).week)
  && (x as ScheduleSettings).week.length === 7;

const isSchedule = (x: unknown): x is ScheduleDto =>
  !!x && typeof x === 'object' && Array.isArray((x as ScheduleDto).plates) && Array.isArray((x as ScheduleDto).printers)
  && isSettings((x as ScheduleDto).settings);

const isReady = (x: unknown): x is OrderReadyDetailDto =>
  !!x && typeof x === 'object' && Array.isArray((x as OrderReadyDetailDto).plates)
  && Array.isArray((x as OrderReadyDetailDto).printers) && isSettings((x as OrderReadyDetailDto).settings);

/** Reload the schedule page every 5 minutes: plates move as time passes. */
const SCHEDULE_POLL_MS = 5 * 60_000;

/** GET /schedule: every printer's queue. */
export function useSchedule(enabled = true): Resource<ScheduleDto> {
  return useResource(enabled ? '/schedule' : null, isSchedule, undefined, SCHEDULE_POLL_MS);
}

/** GET /orders/:id/ready-by, loaded again whenever `refreshKey` changes (plates or jobs changed). */
export function useOrderReadyBy(orderId: string, refreshKey?: unknown): Resource<OrderReadyDetailDto> {
  return useResource(`/orders/${encodeURIComponent(orderId)}/ready-by`, isReady, refreshKey);
}

export interface ScheduleSettingsResource extends Resource<ScheduleSettings> {
  saving: boolean;
  /** PUT (ADMIN); resolves to the stored settings, rejects with the server's sentence. */
  save: (next: ScheduleSettings) => Promise<ScheduleSettings>;
}

/** GET / PUT /settings/production-schedule. */
export function useScheduleSettings(): ScheduleSettingsResource {
  const r = useResource('/settings/production-schedule', isSettings);
  const [saving, setSaving] = useState(false);
  const { reload } = r;
  const save = useCallback(async (next: ScheduleSettings) => {
    setSaving(true);
    try {
      const res = await api.put<unknown>('/settings/production-schedule', next);
      await reload();
      return isSettings(res) ? res : next;
    } finally {
      setSaving(false);
    }
  }, [reload]);
  return { ...r, saving, save };
}
