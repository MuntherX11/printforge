'use client';

import { useCallback, useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useFormatCurrency } from '@/lib/locale-context';
import { bandLabel, formatAmount, formatPct } from '@/lib/product-format';
import type { BulkFloor, ProductDetail } from '@/lib/types/api';
import { errorText } from './options-ui';
import { HowThisWorks, SectionHead } from './section-ui';
import { STANDARD_KEY } from './options-model';
import { scopeLabel, scopeOptions } from './bom-model';
import {
  basisLine, checkTiers, marginTone, newDraft, sameTiers, sortDrafts, tiersBody, type TierDraft,
} from './bulk-pricing-model';
import type { BulkTiersState } from './useBulkTiers';

interface Props {
  product: ProductDetail;
  /** The size being edited and its tiers as typed: page state (useBulkTiers), so unsaved tiers outlive this section. */
  tiers: BulkTiersState;
  costVersion: string | null;
  /** Hand-work charge per unit (products with parts), already inside the floor's costs and never marked up. */
  assemblyCharge?: number;
  canEdit: boolean;
  onSaved: () => void;
  /** Heading drawn by the tabs layout; the folded layout's row already says it. */
  title?: string;
}

const TONE = { below: 'text-red-600 dark:text-red-400', thin: 'text-amber-700 dark:text-amber-300', ok: 'text-green-700 dark:text-green-400' };
const cellInput = 'h-8 w-24 rounded-md border bg-white px-2 text-sm tabular-nums dark:bg-gray-800 dark:text-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

/** Bulk pricing (spec §5.2 H): fixed unit prices per quantity band, per size; margins warn, never block. */
export function BulkPricingBody({ product, tiers, costVersion, assemblyCharge = 0, canEdit, onSaved, title }: Props) {
  const charge = Number.isFinite(assemblyCharge) && assemblyCharge > 0 ? assemblyCharge : 0;
  const { toast } = useToast();
  const fmt = useFormatCurrency();
  const { sizeKey, setSizeKey, rows, setRows, saved } = tiers;
  const [floor, setFloor] = useState<{ data: BulkFloor | null; error: string | null }>({ data: null, error: null });
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);

  const listPrice = floor.data?.size.listPrice ?? null;
  const checks = checkTiers(rows, listPrice, fmt);
  const body = tiersBody(checks);
  const dirty = !body || !sameTiers(body, saved);
  const qtys = [...new Set(checks.map(c => c.minQty).filter((q): q is number => q !== null))].sort((a, b) => a - b);
  const qtyKey = qtys.slice(0, 20).join(',');

  useEffect(() => {
    let live = true;
    const t = window.setTimeout(() => {
      const q = new URLSearchParams();
      if (sizeKey !== STANDARD_KEY) q.set('sizeOptionId', sizeKey);
      if (qtyKey) q.set('minQtys', qtyKey);
      api.get<BulkFloor>(`/products/${product.id}/bulk-floor?${q}`)
        .then(data => { if (live) setFloor({ data, error: null }); })
        .catch(err => { if (live) setFloor(f => ({ data: f.data, error: errorText(err, 'Couldn\'t load the cost floor') })); });
    }, 400);
    return () => { live = false; window.clearTimeout(t); };
  }, [product.id, sizeKey, qtyKey, costVersion, retry]);

  const update = (key: number, patch: Partial<TierDraft>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...patch } : r)));
  const save = useCallback(async () => {
    if (!body) return;
    setSaving(true);
    try {
      await api.put(`/products/${product.id}/price-tiers`, { sizeOptionId: sizeKey === STANDARD_KEY ? null : sizeKey, tiers: body });
      toast('success', body.length ? `Saved ${body.length} tier${body.length === 1 ? '' : 's'} for ${scopeLabel(product, sizeKey)}` : 'Bulk pricing cleared');
      onSaved();
    } catch (err) {
      toast('error', errorText(err, 'Couldn\'t save the tiers'));
    } finally {
      setSaving(false);
    }
  }, [body, product, sizeKey, toast, onSaved]);

  const f = floor.data;
  const multiColour = (f?.colours.length ?? 0) > 1;
  const unknown = f?.problems.filter(p => p.code === 'COLOUR_COST_UNKNOWN') ?? [];
  const blocking = f && !f.available ? f.problems.filter(p => p.code !== 'COLOUR_COST_UNKNOWN') : [];
  const thin = f?.thinMarginPct ?? 20;

  return (
    <div className="space-y-3">
      <SectionHead title={title}>
        {product.sizes.length > 0 && (
          <select aria-label="Size" value={sizeKey} onChange={e => setSizeKey(e.target.value)}
            className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            {scopeOptions(product).map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        )}
        {canEdit && dirty && <Badge variant="warning">Unsaved changes</Badge>}
        {canEdit && (
          <Button variant="outline" size="sm" onClick={() => setRows(rs => [...rs, newDraft()])} disabled={rows.length >= 20}>
            <Plus className="mr-1 h-4 w-4" aria-hidden="true" /> Add tier
          </Button>
        )}
      </SectionHead>
      <p className="text-sm text-gray-600 dark:text-gray-400">
        Staff only: a lower unit price from a set quantity, applied on New Order and New Quote lines.
      </p>
      <HowThisWorks>
        <p>
          The quantity counts every line of this size on the order, whatever the colour (for example 15 Red + 10 Black = 25).
          Different sizes never count together.{product.sizes.length > 0 && ' Each size has its own tiers.'}
        </p>
        <p>Customers never see tiers; the customer shop always charges the list price.</p>
        <p>Staff can still type a different line price. They see a warning when it is below cost.</p>
      </HowThisWorks>
        {floor.error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            Couldn&apos;t load the cost floor. <button type="button" className="font-medium underline" onClick={() => setRetry(n => n + 1)}>Retry</button>
          </p>
        )}
        {blocking.map((p, i) => <p key={i} className="text-sm text-red-600 dark:text-red-400">{p.message}</p>)}
        {unknown.map((p, i) => (
          <p key={i} className="text-sm text-amber-700 dark:text-amber-300">{p.message}. Set its cost per gram on the Filaments page; it is not in the worst case.</p>
        ))}

        {rows.length === 0 ? (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            No tiers: every quantity of {scopeLabel(product, sizeKey)} pays the list price{listPrice !== null ? ` (${fmt(listPrice)})` : ''}.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs font-medium uppercase tracking-wide text-gray-500 dark:border-gray-700 dark:text-gray-400">
                  <th className="py-2 pr-3">Band</th><th className="pr-3">Min qty</th><th className="pr-3">Price / unit</th>
                  <th className="pr-3">vs list</th><th className="pr-3">Example order</th><th className="pr-3">Cost / unit (worst in band)</th>
                  <th className="pr-3">Profit / unit</th><th className="pr-3">Margin</th><th className="pr-3">Lowest price at {thin} % margin</th>
                  {canEdit && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const c = checks[i];
                  const next = qtys.find(q => c.minQty !== null && q > c.minQty);
                  const band = c.minQty !== null ? f?.bands.find(b => b.minQty === c.minQty) : undefined;
                  const price = c.unitPrice;
                  // The server's rule: the hand-work charge is taken off the price and out of the cost (it is not marked up).
                  const margin = band && price !== null && price - charge > 0 ? ((price - band.worstUnitCost) / (price - charge)) * 100 : null;
                  return (
                    <tr key={r.key} className="border-b align-top last:border-0 dark:border-gray-800">
                      <td className="py-2 pr-3 whitespace-nowrap">{c.minQty !== null ? bandLabel(c.minQty, next) : '—'}</td>
                      <td className="py-2 pr-3">
                        {canEdit ? (
                          <input aria-label={`Tier ${i + 1} minimum quantity`} inputMode="numeric" value={r.minQty}
                            onChange={e => update(r.key, { minQty: e.target.value })} onBlur={() => setRows(sortDrafts)}
                            className={cn(cellInput, c.errors.minQty ? 'border-red-500' : 'border-gray-300 dark:border-gray-600')} />
                        ) : c.minQty}
                        {canEdit && c.errors.minQty && <p className="text-xs text-red-600 dark:text-red-400">{c.errors.minQty}</p>}
                      </td>
                      <td className="py-2 pr-3">
                        {canEdit ? (
                          <input aria-label={`Tier ${i + 1} price per unit`} inputMode="decimal" value={r.unitPrice}
                            onChange={e => update(r.key, { unitPrice: e.target.value })}
                            className={cn(cellInput, c.errors.unitPrice ? 'border-red-500' : 'border-gray-300 dark:border-gray-600')} />
                        ) : price !== null ? fmt(price) : '—'}
                        {canEdit && c.errors.unitPrice && <p className="text-xs text-red-600 dark:text-red-400">{c.errors.unitPrice}</p>}
                        {c.warnings.map(w => <p key={w} className="text-xs text-amber-700 dark:text-amber-300">{w}</p>)}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{price !== null && listPrice ? `${price < listPrice ? '−' : '+'}${Math.abs(Math.round(((price - listPrice) / listPrice) * 100))} %` : '—'}</td>
                      <td className="py-2 pr-3 whitespace-nowrap tabular-nums">
                        {price !== null && c.minQty !== null ? `${c.minQty} × ${formatAmount(price)} = ${formatAmount(Math.round(c.minQty * price * 1000) / 1000)}` : '—'}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">
                        {band ? (
                          <>
                            <span>{fmt(band.worstUnitCost)} at qty {band.worstAtQty}{multiColour ? ` · ${band.worstColour.label}` : ''}</span>
                            {multiColour && <p className="text-xs text-gray-500 dark:text-gray-400">standard colour {fmt(band.standardWorstUnitCost)}</p>}
                            <p className="text-xs text-gray-500 dark:text-gray-400">{basisLine(band)}</p>
                          </>
                        ) : '—'}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{band && price !== null ? fmt(price - band.worstUnitCost) : '—'}</td>
                      <td className={cn('py-2 pr-3 whitespace-nowrap tabular-nums', margin !== null && TONE[marginTone(margin, thin)])}>
                        {margin === null ? '—' : `${formatPct(margin)}${margin < 0 ? ' below cost' : margin < thin ? ' thin' : ''}`}
                      </td>
                      <td className="py-2 pr-3 tabular-nums">{band && thin < 100 ? fmt((band.worstUnitCost - charge) / (1 - thin / 100) + charge) : '—'}</td>
                      {canEdit && (
                        <td className="py-2">
                          <button type="button" aria-label={`Remove tier ${i + 1}`} onClick={() => setRows(rs => rs.filter(x => x.key !== r.key))}
                            className="rounded p-1.5 text-gray-400 hover:bg-gray-100 hover:text-red-600 dark:hover:bg-gray-700">
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          {canEdit && (rows.length > 0 || dirty) && <Button onClick={() => void save()} disabled={saving || !body || !dirty}>{saving ? 'Saving…' : 'Save tiers'}</Button>}
          {f?.unitCostAtOne != null && (
            <span className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
              Cost per unit at qty 1 for {f.size.label}, standard colour: {fmt(f.unitCostAtOne)}{charge > 0 ? `, including hand work ${fmt(charge)} a unit` : sizeKey === STANDARD_KEY ? ' (same as under Pricing)' : ''}
            </span>
          )}
        </div>
    </div>
  );
}
