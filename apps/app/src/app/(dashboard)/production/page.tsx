'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { StatusBadge } from '@/components/ui/status-badge';
import { Loading } from '@/components/ui/loading';
import { EmptyState } from '@/components/ui/empty-state';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/utils';
import { useFormatCurrency } from '@/lib/locale-context';
import { useToast } from '@/components/ui/toast';
import { Pagination } from '@/components/ui/pagination';
import type { ApiPaginatedResponse, ApiProductionJob, ApiJobQueue, ApiJobFailureStats } from '@/lib/types/api';
import { Plus, AlertTriangle, Shuffle, LayoutList, ListChecks, Hammer, CalendarClock } from 'lucide-react';
import { CameraViewer } from '@/components/camera-viewer';
import { SharedPlateNote } from '@/components/production/SharedPlateNote';

const statusFilters = ['ALL', 'QUEUED', 'IN_PROGRESS', 'PAUSED', 'COMPLETED', 'FAILED', 'CANCELLED'];

export default function ProductionPage() {
  const formatCurrency = useFormatCurrency();
  const { toast } = useToast();
  const [data, setData] = useState<ApiPaginatedResponse<ApiProductionJob> | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('ALL');
  const [failStats, setFailStats] = useState<ApiJobFailureStats | null>(null);
  const [view, setView] = useState<'list' | 'queue'>('list');
  const [queue, setQueue] = useState<ApiJobQueue | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [page, setPage] = useState(1);

  useEffect(() => {
    api.get<ApiJobFailureStats>('/jobs/stats/failures').then(setFailStats).catch(() => {});
  }, []);

  useEffect(() => {
    if (view === 'list') {
      setLoading(true);
      setData(null);
      const params = new URLSearchParams({ page: String(page), limit: '25' });
      if (filter !== 'ALL') params.set('status', filter);
      api.get<ApiPaginatedResponse<ApiProductionJob>>(`/jobs?${params}`).then(setData).catch((err: any) => toast('error', err?.message || 'Failed to load')).finally(() => setLoading(false));
    } else {
      setLoading(true);
      setQueue(null);
      api.get<ApiJobQueue>('/jobs/queue').then(setQueue).catch((err: any) => toast('error', err?.message || 'Failed to load')).finally(() => setLoading(false));
    }
  }, [filter, view, page]);

  async function handleAutoAssign() {
    setAssigning(true);
    try {
      const result = await api.post<{ assigned: number; reason?: string }>('/jobs/auto-assign');
      if (result.assigned > 0) {
        toast('success', `Assigned ${result.assigned} job(s) to printers`);
      } else {
        toast('warning', result.reason || 'No unassigned jobs to distribute');
      }
      // Refresh current view
      if (view === 'list') {
        const params = new URLSearchParams({ page: String(page), limit: '25' });
        if (filter !== 'ALL') params.set('status', filter);
        api.get<ApiPaginatedResponse<ApiProductionJob>>(`/jobs?${params}`).then(setData);
      } else {
        api.get<ApiJobQueue>('/jobs/queue').then(setQueue);
      }
    } catch (err: any) {
      toast('error', err.message);
    } finally {
      setAssigning(false);
    }
  }

  if (loading) return <Loading />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Production</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/production/schedule"><Button variant="outline"><CalendarClock className="h-4 w-4 mr-2" /> Schedule</Button></Link>
          <Button variant="outline" onClick={handleAutoAssign} disabled={assigning}>
            <Shuffle className="h-4 w-4 mr-2" /> {assigning ? 'Assigning...' : 'Auto-Assign'}
          </Button>
          <Link href="/production/new"><Button><Plus className="h-4 w-4 mr-2" /> New Job</Button></Link>
        </div>
      </div>

      {/* Failure Stats — inline callout strip, not hero cards */}
      {failStats && failStats.failedJobs > 0 && (
        <div className="rounded-lg border border-red-200 dark:border-red-800 bg-red-50/60 dark:bg-red-950/20 px-4 py-3 flex flex-wrap gap-x-8 gap-y-3 items-center" role="status" aria-label="Failure summary">
          <div className="flex items-center gap-2 text-red-600 dark:text-red-400 text-sm font-medium">
            <AlertTriangle className="h-4 w-4 flex-shrink-0" aria-hidden="true" />
            <span>Job failures detected</span>
          </div>
          <dl className="flex flex-wrap gap-x-8 gap-y-2">
            <div className="flex flex-col">
              <dt className="text-[11px] font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Total Jobs</dt>
              <dd className="text-base font-semibold tabular-nums text-gray-900 dark:text-gray-100">{failStats.totalJobs}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-[11px] font-medium text-red-600 dark:text-red-400 uppercase tracking-wider">Failed</dt>
              <dd className="text-base font-semibold tabular-nums text-red-600 dark:text-red-400">{failStats.failedJobs}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-[11px] font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Failure Rate</dt>
              <dd className="text-base font-semibold tabular-nums text-gray-900 dark:text-gray-100">{failStats.failureRate}%</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-[11px] font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Wasted Filament</dt>
              <dd className="text-base font-semibold tabular-nums text-gray-900 dark:text-gray-100">{Math.round(failStats.totalWasteGrams)}g</dd>
            </div>
          </dl>
        </div>
      )}

      {/* View toggle + Filters */}
      <div className="flex items-center justify-between">
        <div className="flex gap-2 flex-wrap">
          {view === 'list' && statusFilters.map(s => (
            <button key={s} onClick={() => { setFilter(s); setPage(1); }}
              aria-pressed={filter === s}
              className={`px-3 py-2 min-h-[36px] text-xs rounded-full border transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 ${filter === s ? 'bg-brand-600 text-white border-brand-600' : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700'}`}>
              {s === 'ALL' ? 'All' : s.replace(/_/g, ' ').toLowerCase().replace(/\b\w/, c => c.toUpperCase())}
            </button>
          ))}
        </div>
        <div className="flex gap-1 border rounded-lg p-0.5 dark:border-gray-600" role="group" aria-label="View mode">
          <button onClick={() => { setView('list'); setFilter('ALL'); setPage(1); }} aria-pressed={view === 'list'} className={`px-3 py-2 min-h-[36px] text-xs rounded-md flex items-center gap-1 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 ${view === 'list' ? 'bg-brand-600 text-white' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
            <LayoutList className="h-3.5 w-3.5" aria-hidden="true" /> List
          </button>
          <button onClick={() => setView('queue')} aria-pressed={view === 'queue'} className={`px-3 py-2 min-h-[36px] text-xs rounded-md flex items-center gap-1 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 ${view === 'queue' ? 'bg-brand-600 text-white' : 'text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700'}`}>
            <ListChecks className="h-3.5 w-3.5" aria-hidden="true" /> Queue
          </button>
        </div>
      </div>

      {/* List View */}
      {view === 'list' && (() => {
        const jobs: ApiProductionJob[] = data?.data || [];
        return (
          <Card>
            <CardContent className="p-0">
              {jobs.length === 0 ? (
                <EmptyState
                  icon={<Hammer className="h-12 w-12" />}
                  title="No jobs found"
                  description={filter === 'ALL' ? 'Create your first production job to get started' : `no jobs with status "${filter.replace(/_/g, ' ')}"`}
                  action={filter === 'ALL' ? <Link href="/production/new"><Button size="sm"><Plus className="h-4 w-4 mr-1" /> New Job</Button></Link> : undefined}
                />
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Job Name</TableHead>
                      <TableHead>Printer</TableHead>
                      <TableHead>Assigned To</TableHead>
                      <TableHead>Order</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead>Cost</TableHead>
                      <TableHead>Created</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {jobs.map((j) => (
                      <TableRow key={j.id}>
                        <TableCell>
                          <Link href={`/production/${j.id}`} className="font-medium text-brand-600 hover:underline">{j.name}</Link>
                          <SharedPlateNote sharedWith={j.sharedWith} />
                        </TableCell>
                        <TableCell>{j.printer?.name || <span className="text-amber-500 text-xs font-medium">Unassigned</span>}</TableCell>
                        <TableCell>{j.assignedTo?.name || '-'}</TableCell>
                        <TableCell>{j.order ? <Link href={`/orders/${j.order.id}`} className="text-brand-600 hover:underline">{j.order.orderNumber}</Link> : '-'}</TableCell>
                        <TableCell><StatusBadge status={j.status} /></TableCell>
                        <TableCell>{j.totalCost ? formatCurrency(j.totalCost) : '-'}</TableCell>
                        <TableCell>{formatDate(j.createdAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        );
      })()}
      {view === 'list' && <Pagination page={page} totalPages={data?.totalPages ?? 1} onPageChange={setPage} />}

      {/* Queue View */}
      {view === 'queue' && queue && (
        <div className="space-y-4">
          {/* Unassigned jobs */}
          {queue.unassigned?.length > 0 && (
            <Card className="border-amber-200 dark:border-amber-800">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                    <Shuffle className="h-4 w-4" /> Unassigned ({queue.unassigned.length})
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Job</TableHead><TableHead>Order</TableHead><TableHead>Qty</TableHead><TableHead>Created</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {queue.unassigned.map((j, i) => (
                      <TableRow key={j.id}>
                        <TableCell className="text-gray-400 text-xs">{i + 1}</TableCell>
                        <TableCell><Link href={`/production/${j.id}`} className="text-brand-600 hover:underline text-sm">{j.name}</Link><SharedPlateNote sharedWith={j.sharedWith} /></TableCell>
                        <TableCell>{j.order ? <Link href={`/orders/${j.order.id}`} className="text-brand-600 hover:underline text-xs">{j.order.orderNumber}</Link> : '-'}</TableCell>
                        <TableCell className="text-sm">{j.quantityToProduce}</TableCell>
                        <TableCell className="text-xs text-gray-500">{formatDate(j.createdAt)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          )}

          {/* Per-printer queues */}
          {queue.printers?.map((p) => (
            <Card key={p.id}>
              <CardHeader className="pb-2">
                <CardTitle className="text-sm flex items-center justify-between">
                  <Link href={`/printers/${p.id}`} className="hover:underline flex items-center gap-2">
                    {p.name}
                    {p.model && <span className="text-xs text-gray-400 font-normal">{p.model}</span>}
                  </Link>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-gray-500">{p.productionJobs?.length ?? 0} in queue</span>
                    <StatusBadge status={p.status} />
                  </div>
                </CardTitle>
              </CardHeader>
              {/* Camera thumbnail — only shown if printer has a cameraUrl */}
              {p.cameraUrl && (
                <CardContent className="pb-2 pt-0">
                  <CameraViewer printerId={p.id} printerName={p.name} variant="compact" />
                </CardContent>
              )}
              {(p.productionJobs?.length ?? 0) > 0 ? (
                <CardContent className="p-0">
                  <Table>
                    <TableHeader><TableRow><TableHead>#</TableHead><TableHead>Job</TableHead><TableHead>Status</TableHead><TableHead>Order</TableHead><TableHead>Qty</TableHead></TableRow></TableHeader>
                    <TableBody>
                      {p.productionJobs.map((j, i) => (
                        <TableRow key={j.id}>
                          <TableCell className="text-gray-400 text-xs">{i + 1}</TableCell>
                          <TableCell><Link href={`/production/${j.id}`} className="text-brand-600 hover:underline text-sm">{j.name}</Link><SharedPlateNote sharedWith={j.sharedWith} /></TableCell>
                          <TableCell><StatusBadge status={j.status} /></TableCell>
                          <TableCell>{j.order ? <Link href={`/orders/${j.order.id}`} className="text-brand-600 hover:underline text-xs">{j.order.orderNumber}</Link> : '-'}</TableCell>
                          <TableCell className="text-sm">{j.quantityToProduce}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              ) : (
                <CardContent><p className="text-xs text-gray-400">No jobs queued</p></CardContent>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
