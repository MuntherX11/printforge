'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Select } from '@/components/ui/select';
import { Loading } from '@/components/ui/loading';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { useFormatCurrency } from '@/lib/locale-context';
import { EmptyState } from '@/components/ui/empty-state';
import { Pagination } from '@/components/ui/pagination';
import type { ApiPaginatedResponse, ApiProduct, ApiProductCategoryList } from '@/lib/types/api';
import { Plus, Box, Upload, Tags } from 'lucide-react';
import { CategoriesDialog } from './CategoriesDialog';

/** 'all' (default), 'none' (uncategorised) or a category id. */
type Filter = string;
import { useToast } from '@/components/ui/toast';

export default function ProductsPage() {
  const formatCurrency = useFormatCurrency();
  const { toast } = useToast();
  // Creating a product and the Excel BOM upload are ADMIN or OPERATOR on the
  // API; other roles reach this page only by URL and see the list read-only.
  const { role } = useAuth();
  const canWrite = role === 'ADMIN' || role === 'OPERATOR';
  const [data, setData] = useState<ApiPaginatedResponse<ApiProduct> | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ created: number; updated: number; errors: string[] } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [cats, setCats] = useState<ApiProductCategoryList | null>(null);
  const [manageOpen, setManageOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [moveTo, setMoveTo] = useState('');
  const [moving, setMoving] = useState(false);

  const fetchCategories = useCallback(() => {
    api.get<ApiProductCategoryList>('/product-categories').then(setCats).catch(() => setCats(null));
  }, []);

  // `quiet` keeps the table on screen (no spinner) for refreshes after a move.
  const fetchProducts = useCallback((quiet = false) => {
    if (!quiet) { setLoading(true); setData(null); }
    const q = filter === 'all' ? '' : `&category=${encodeURIComponent(filter)}`;
    api.get<ApiPaginatedResponse<ApiProduct>>(`/products?page=${page}&limit=25${q}`).then(setData).catch((err: any) => toast('error', err?.message || 'Failed to load')).finally(() => setLoading(false));
  }, [page, filter]);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  useEffect(() => {
    fetchCategories();
  }, [fetchCategories]);

  // A filter whose category was deleted falls back to All.
  useEffect(() => {
    if (cats && filter !== 'all' && filter !== 'none' && !cats.categories.some((c) => c.id === filter)) setFilter('all');
  }, [cats, filter]);

  function chooseFilter(f: Filter) {
    setFilter(f);
    setPage(1);
    setSelected(new Set());
  }

  async function moveProducts(productIds: string[], target: string) {
    const categoryId = target === 'none' ? null : target;
    setMoving(true);
    try {
      await api.put('/product-categories/assignments', { categoryId, productIds });
      const name = categoryId ? cats?.categories.find((c) => c.id === categoryId)?.name ?? 'category' : 'Uncategorised';
      toast('success', `Moved ${productIds.length} product${productIds.length === 1 ? '' : 's'} to ${name}`);
      setSelected(new Set());
      setMoveTo('');
      fetchCategories();
      fetchProducts(true);
    } catch (err: any) {
      toast('error', err?.message || 'Move failed');
    } finally {
      setMoving(false);
    }
  }

  function toggle(id: string) {
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  }

  const handleImportClick = () => {
    setImportResult(null);
    fileInputRef.current?.click();
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!e.target.files) return;
    // Reset so the same file can be re-selected after an error
    e.target.value = '';
    if (!file) return;

    const formData = new FormData();
    formData.append('file', file);

    setImporting(true);
    setImportResult(null);
    try {
      const result = await api.postForm<{ created: number; updated: number; errors: string[] }>(
        '/products/upload-bom',
        formData,
      );
      setImportResult(result);
      if (result.created > 0 || result.updated > 0) {
        fetchProducts();
        fetchCategories();
      }
    } catch (err: any) {
      setImportResult({ created: 0, updated: 0, errors: [err?.message ?? 'Import failed'] });
    } finally {
      setImporting(false);
    }
  };

  const products: ApiProduct[] = data?.data || [];
  const categoryOptions = (cats?.categories ?? []).map((c) => ({ value: c.id, label: c.name }));
  const allOnPageSelected = products.length > 0 && products.every((p) => selected.has(p.id));
  const chip = (f: Filter, label: string, count: number | undefined) => (
    <button
      key={f}
      type="button"
      onClick={() => chooseFilter(f)}
      aria-pressed={filter === f}
      className={`rounded-full border px-3 py-1 text-sm transition-colors ${
        filter === f
          ? 'border-brand-600 bg-brand-600 text-white'
          : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-300 dark:hover:bg-gray-700'
      }`}
    >
      {label}{count !== undefined && <span className={`ml-1.5 tabular-nums ${filter === f ? 'text-white/80' : 'text-gray-400'}`}>{count}</span>}
    </button>
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-gray-100">Products</h1>
        {canWrite && (
          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx"
              className="hidden"
              onChange={handleFileChange}
            />
            <Button variant="outline" onClick={() => setManageOpen(true)}>
              <Tags className="h-4 w-4 mr-2" /> Categories
            </Button>
            <Button variant="outline" onClick={handleImportClick} disabled={importing}>
              <Upload className="h-4 w-4 mr-2" />
              {importing ? 'Importing...' : 'Import Excel'}
            </Button>
            <Link href="/products/new">
              <Button><Plus className="h-4 w-4 mr-2" /> Add Product</Button>
            </Link>
          </div>
        )}
      </div>

      {importResult && (
        <div className={`rounded-md px-4 py-3 text-sm ${importResult.errors.length > 0 ? 'bg-red-50 text-red-700 dark:bg-red-900/20 dark:text-red-400' : 'bg-green-50 text-green-700 dark:bg-green-900/20 dark:text-green-400'}`}>
          {importResult.errors.length === 0 || importResult.created > 0 || importResult.updated > 0 ? (
            <p className="font-medium">
              Imported: {importResult.created} created, {importResult.updated} updated
              {importResult.errors.length > 0 ? ` (${importResult.errors.length} row error${importResult.errors.length > 1 ? 's' : ''})` : ''}
            </p>
          ) : null}
          {importResult.errors.length > 0 && (
            <ul className="mt-1 list-disc list-inside space-y-0.5">
              {importResult.errors.map((e, i) => <li key={i}>{e}</li>)}
            </ul>
          )}
        </div>
      )}

      {cats && (cats.categories.length > 0 || canWrite) && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by category">
          {chip('all', 'All', cats.total)}
          {cats.categories.map((c) => chip(c.id, c.name, c.productCount))}
          {cats.categories.length > 0 && chip('none', 'Uncategorised', cats.uncategorised)}
          {canWrite && cats.categories.length === 0 && (
            <button type="button" onClick={() => setManageOpen(true)} className="text-sm text-brand-600 hover:underline">
              + Create categories (Keychain, Bookmark, Frame…)
            </button>
          )}
        </div>
      )}

      {canWrite && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-brand-200 bg-brand-50 px-4 py-2 text-sm dark:border-brand-800 dark:bg-brand-900/20">
          <span className="font-medium text-gray-900 dark:text-gray-100">{selected.size} selected</span>
          <span className="text-gray-600 dark:text-gray-400">Move to</span>
          <div className="w-48">
            <Select
              aria-label="Move selected products to category"
              value={moveTo}
              onChange={(e) => setMoveTo(e.target.value)}
              options={[{ value: '', label: 'Choose a category…' }, ...categoryOptions, { value: 'none', label: 'Uncategorised' }]}
              className="h-9"
            />
          </div>
          <Button size="sm" disabled={!moveTo || moving} onClick={() => moveProducts([...selected], moveTo)}>
            {moving ? 'Moving…' : 'Move'}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>Clear</Button>
        </div>
      )}

      <Card>
        <CardContent className="p-0">
          {loading ? (
            <Loading />
          ) : products.length === 0 && filter !== 'all' ? (
            <EmptyState
              icon={<Box className="h-12 w-12" />}
              title={filter === 'none' ? 'Every product has a category' : 'No products in this category yet'}
              description={canWrite ? 'Tick products under All and use “Move to”, or pick a category in a product’s row.' : undefined}
            />
          ) : products.length === 0 ? (
            <EmptyState
              icon={<Box className="h-12 w-12" />}
              title="No products added yet"
              description={canWrite ? 'Create your first product to link it to orders and production jobs' : 'Products appear here once they are added'}
              action={canWrite ? <Link href="/products/new"><Button size="sm"><Plus className="h-4 w-4 mr-1" /> Add Product</Button></Link> : undefined}
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  {canWrite && (
                    <TableHead className="w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all products on this page"
                        checked={allOnPageSelected}
                        onChange={() => setSelected(allOnPageSelected ? new Set() : new Set(products.map((p) => p.id)))}
                        className="h-4 w-4 rounded border-gray-300"
                      />
                    </TableHead>
                  )}
                  <TableHead className="w-16"></TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>SKU</TableHead>
                  <TableHead>Components</TableHead>
                  <TableHead>Est. Grams</TableHead>
                  <TableHead>Est. Minutes</TableHead>
                  <TableHead>Base Price</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {products.map((p) => (
                  <TableRow key={p.id}>
                    {canWrite && (
                      <TableCell className="w-10">
                        <input
                          type="checkbox"
                          aria-label={`Select ${p.name}`}
                          checked={selected.has(p.id)}
                          onChange={() => toggle(p.id)}
                          className="h-4 w-4 rounded border-gray-300"
                        />
                      </TableCell>
                    )}
                    <TableCell className="w-16">
                      {p.coverImageUrl ? (
                        <Image src={p.coverImageUrl} alt={p.name} width={40} height={40} loading="lazy" className="h-10 w-10 rounded object-cover" unoptimized />
                      ) : (
                        <div className="h-10 w-10 rounded bg-gray-100 dark:bg-gray-800 flex items-center justify-center">
                          <Box className="h-5 w-5 text-gray-400" />
                        </div>
                      )}
                    </TableCell>
                    <TableCell>
                      <Link href={`/products/${p.id}`} className="font-medium text-brand-600 hover:underline">
                        {p.name}
                      </Link>
                      {p.description && <p className="text-xs text-gray-500">{p.description}</p>}
                    </TableCell>
                    <TableCell className="min-w-[10rem]">
                      {canWrite && categoryOptions.length > 0 ? (
                        <Select
                          aria-label={`Category of ${p.name}`}
                          value={p.category?.id ?? 'none'}
                          disabled={moving}
                          onChange={(e) => moveProducts([p.id], e.target.value)}
                          options={[{ value: 'none', label: 'Uncategorised' }, ...categoryOptions]}
                          className="h-8 py-1"
                        />
                      ) : (
                        <span className="text-sm text-gray-600 dark:text-gray-400">{p.category?.name ?? '—'}</span>
                      )}
                    </TableCell>
                    <TableCell className="font-mono text-sm">{p.sku || '-'}</TableCell>
                    <TableCell>{p._count?.components || 0}</TableCell>
                    <TableCell className="font-mono">{Math.round(p.estimatedGrams)}g</TableCell>
                    <TableCell className="font-mono">{Math.round(p.estimatedMinutes)}min</TableCell>
                    <TableCell>{formatCurrency(p.basePrice)}</TableCell>
                    <TableCell>
                      <Badge className={p.isActive ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'}>
                        {p.isActive ? 'Active' : 'Inactive'}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Pagination page={page} totalPages={data?.totalPages ?? 1} onPageChange={(n) => { setPage(n); setSelected(new Set()); }} />
      {canWrite && (
        <CategoriesDialog
          open={manageOpen}
          onClose={() => setManageOpen(false)}
          categories={cats?.categories ?? []}
          onChanged={() => { fetchCategories(); fetchProducts(true); }}
        />
      )}
    </div>
  );
}
