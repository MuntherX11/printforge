'use client';

import { useEffect, useState } from 'react';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import type { ApiCustomer } from '@/lib/types/api';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Prefill for the name, e.g. what was typed in the customer search. */
  initialName?: string;
  /** The new customer, already saved; the caller selects it. */
  onCreated: (customer: ApiCustomer) => void;
}

/**
 * Create a customer without leaving the page (POST /customers, same contact
 * card as the Customers screen). Rendered outside the caller's <form> so the
 * two forms never nest.
 */
export function QuickAddCustomerDialog({ open, onClose, initialName = '', onCreated }: Props) {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName(initialName);
      setPhone('');
      setEmail('');
      setAddress('');
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (!name.trim()) { setError('Name is required'); return; }
    setSaving(true);
    setError(null);
    try {
      const customer = await api.post<ApiCustomer>('/customers', {
        name: name.trim(),
        phone: phone.trim() || undefined,
        email: email.trim() || undefined,
        address: address.trim() || undefined,
      });
      onCreated(customer);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the customer');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onClose={saving ? () => undefined : onClose} title="New customer">
      <form onSubmit={handleSubmit} className="space-y-4" noValidate>
        <Input label="Name" required maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input label="Phone" type="tel" maxLength={50} value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Input label="Email" type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <Input label="Address" maxLength={1000} value={address} onChange={(e) => setAddress(e.target.value)} />
        <p className="text-xs text-gray-500 dark:text-gray-400">Only the name is needed now; add the rest later from Customers.</p>
        {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add customer'}</Button>
        </div>
      </form>
    </Dialog>
  );
}
