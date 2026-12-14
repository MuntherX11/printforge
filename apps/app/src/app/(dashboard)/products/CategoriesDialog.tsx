'use client';

import { useState } from 'react';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import type { ApiProductCategory } from '@/lib/types/api';

interface Props {
  open: boolean;
  onClose: () => void;
  categories: ApiProductCategory[];
  /** Reload categories and the product list after any change. */
  onChanged: () => void;
}

const NAME_MAX = 60;

/** Add, rename and delete product categories. Deleting one leaves its products uncategorised. */
export function CategoriesDialog({ open, onClose, categories, onChanged }: Props) {
  const [newName, setNewName] = useState('');
  const [editId, setEditId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    if (await run(() => api.post('/product-categories', { name }))) setNewName('');
  }

  async function rename(id: string) {
    const name = editName.trim();
    if (!name) return;
    if (await run(() => api.patch(`/product-categories/${id}`, { name }))) setEditId(null);
  }

  async function remove(id: string) {
    if (await run(() => api.delete(`/product-categories/${id}`))) setConfirmId(null);
  }

  return (
    <Dialog open={open} onClose={busy ? () => undefined : onClose} title="Product categories">
      <form onSubmit={add} className="flex items-end gap-2">
        <div className="flex-1">
          <Input
            label="New category"
            placeholder="e.g. Keychain"
            maxLength={NAME_MAX}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={busy || !newName.trim()}>
          <Plus className="h-4 w-4 mr-1" /> Add
        </Button>
      </form>

      {error && <p role="alert" className="mt-3 text-sm text-red-600 dark:text-red-400">{error}</p>}

      <ul className="mt-4 max-h-80 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800 rounded-md border border-gray-200 dark:border-gray-700">
        {categories.length === 0 && (
          <li className="px-3 py-4 text-sm text-gray-500 dark:text-gray-400">No categories yet. Add one above.</li>
        )}
        {categories.map((c) => (
          <li key={c.id} className="flex items-center gap-2 px-3 py-2">
            {editId === c.id ? (
              <>
                <input
                  aria-label={`New name for ${c.name}`}
                  autoFocus
                  maxLength={NAME_MAX}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); rename(c.id); }
                    if (e.key === 'Escape') { e.stopPropagation(); setEditId(null); }
                  }}
                  className="flex-1 h-8 rounded-md border border-gray-300 bg-white px-2 text-sm dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100"
                />
                <Button size="sm" variant="ghost" aria-label="Save name" disabled={busy} onClick={() => rename(c.id)}><Check className="h-4 w-4" /></Button>
                <Button size="sm" variant="ghost" aria-label="Cancel rename" disabled={busy} onClick={() => setEditId(null)}><X className="h-4 w-4" /></Button>
              </>
            ) : confirmId === c.id ? (
              <>
                <span className="flex-1 text-sm text-gray-700 dark:text-gray-300">
                  Delete &ldquo;{c.name}&rdquo;?{' '}
                  {c.productCount > 0 && <span className="text-gray-500">Its {c.productCount} product{c.productCount === 1 ? '' : 's'} will become uncategorised.</span>}
                </span>
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => remove(c.id)}>Delete</Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmId(null)}>Keep</Button>
              </>
            ) : (
              <>
                <span className="flex-1 text-sm font-medium text-gray-900 dark:text-gray-100">{c.name}</span>
                <span className="text-xs text-gray-500 tabular-nums">{c.productCount} product{c.productCount === 1 ? '' : 's'}</span>
                <Button size="sm" variant="ghost" aria-label={`Rename ${c.name}`} disabled={busy} onClick={() => { setEditId(c.id); setEditName(c.name); setConfirmId(null); }}>
                  <Pencil className="h-4 w-4" />
                </Button>
                <Button size="sm" variant="ghost" aria-label={`Delete ${c.name}`} disabled={busy} onClick={() => { setConfirmId(c.id); setEditId(null); }}>
                  <Trash2 className="h-4 w-4 text-red-500" />
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>

      <div className="mt-4 flex justify-end">
        <Button variant="outline" onClick={onClose} disabled={busy}>Done</Button>
      </div>
    </Dialog>
  );
}
