import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { stockAdjustmentSchema } from '@gcs/validation';
import { Alert, Badge, Button, Field, Input, Modal, Select } from '@gcs/ui';
import { api } from '../services/api.js';
import { DataTable, errText, fieldError, PageHeader, SaveBar } from '../components/kit.js';
import type { MenuItemRow } from '../types.js';

type Row = MenuItemRow & { low: boolean };
interface Movement { id: string; type: string; quantityDelta: number; balanceAfter: number; reason: string | null; createdAt: string }

function Adjust({ item, onDone }: { item: Row; onDone: () => void }) {
  type V = z.input<typeof stockAdjustmentSchema>;
  const { register, handleSubmit, formState, watch } = useForm<V>({ resolver: zodResolver(stockAdjustmentSchema), defaultValues: { type: 'PURCHASE', quantity: 0, reason: '' } });
  const mut = useMutation({ mutationFn: (v: V) => api.post(`/api/v1/admin/inventory/${item.id}/adjust`, v), onSuccess: onDone });
  const type = watch('type');
  const e = formState.errors;
  return (
    <form onSubmit={handleSubmit((v) => mut.mutate(v))} className="space-y-4" noValidate>
      <p className="text-sm">Current stock: <strong>{item.stockQuantity}</strong></p>
      <Field label="Type">{(ids) => <Select {...ids} {...register('type')}><option value="PURCHASE">Purchase (stock in)</option><option value="RETURN">Return to stock</option><option value="WASTAGE">Wastage</option><option value="ADJUSTMENT">Stock count correction</option></Select>}</Field>
      <Field label="Quantity" hint={type === 'WASTAGE' ? 'Negative number, e.g. -2' : type === 'ADJUSTMENT' ? 'Use a negative number to reduce' : 'Units added'} error={e.quantity?.message}>{(ids) => <Input {...ids} type="number" {...register('quantity', { valueAsNumber: true })} />}</Field>
      {type === 'PURCHASE' && <Field label="Unit cost (₹)" error={fieldError(e, 'unitCost')}>{(ids) => <Input {...ids} inputMode="decimal" {...register('unitCost', { setValueAs: (v: string) => (v === '' ? null : v) })} />}</Field>}
      <Field label="Reason / reference" error={e.reason?.message}>{(ids) => <Input {...ids} placeholder="Invoice #, supplier, note" {...register('reason')} />}</Field>
      <SaveBar saving={mut.isPending} error={mut.error} invalid={Object.keys(formState.errors).length > 0} label="Record movement" />
    </form>
  );
}

export function InventoryPage() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['inventory'], queryFn: () => api.get<Row[]>('/api/v1/admin/inventory') });
  const [adjusting, setAdjusting] = useState<Row | null>(null);
  const [history, setHistory] = useState<Row | null>(null);
  const moves = useQuery({ queryKey: ['moves', history?.id], queryFn: () => api.get<Movement[]>(`/api/v1/admin/inventory/${history!.id}/movements`), enabled: Boolean(history) });
  return (
    <section aria-label="Inventory">
      <PageHeader title="Inventory" description="Every stock change is recorded in a ledger. Turn on “Track stock” for an item in Food & drinks to see it here." />
      {errText(list.error) && <Alert>{errText(list.error)}</Alert>}
      <DataTable<Row>
        rows={list.data}
        loading={list.isPending}
        empty="No items are tracking stock yet."
        columns={[
          { header: 'Item', cell: (i) => <><p className="font-medium">{i.name}</p><p className="text-xs text-muted">{i.category.name}</p></> },
          { header: 'In stock', cell: (i) => <span className="font-stat text-lg">{i.stockQuantity}</span> },
          { header: 'Alert at', cell: (i) => i.lowStockThreshold },
          { header: '', cell: (i) => i.low && <Badge tone="warning">low stock</Badge> },
          { header: '', className: 'text-right', cell: (i) => <div className="flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={() => setHistory(i)}>History</Button><Button size="sm" onClick={() => setAdjusting(i)}>Adjust</Button></div> },
        ]}
      />
      <Modal open={Boolean(adjusting)} onClose={() => setAdjusting(null)} title={`Adjust stock — ${adjusting?.name ?? ''}`}>
        {adjusting && <Adjust item={adjusting} onDone={() => { setAdjusting(null); void qc.invalidateQueries({ queryKey: ['inventory'] }); }} />}
      </Modal>
      <Modal open={Boolean(history)} onClose={() => setHistory(null)} title={`Stock history — ${history?.name ?? ''}`}>
        <ul className="max-h-96 space-y-2 overflow-y-auto text-sm">
          {moves.data?.length === 0 && <li className="text-muted">No movements yet.</li>}
          {moves.data?.map((m) => (
            <li key={m.id} className="flex justify-between gap-3 border-b border-line pb-2">
              <span><Badge tone={m.quantityDelta > 0 ? 'success' : 'warning'}>{m.type.toLowerCase()}</Badge> {m.reason}</span>
              <span className="whitespace-nowrap text-muted">{m.quantityDelta > 0 ? '+' : ''}{m.quantityDelta} → {m.balanceAfter} · {new Date(m.createdAt).toLocaleDateString('en-IN')}</span>
            </li>
          ))}
        </ul>
      </Modal>
    </section>
  );
}
