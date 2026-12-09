import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Modal } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText } from './kit.js';
import { money } from './admin-ui.js';

export interface Snack { id: string; name: string; imageUrl: string | null; price: string; category: string; stock: number | null }
export type SnackCart = Record<string, number>;

export const useSnacks = () => useQuery({ queryKey: ['booking-snacks'], queryFn: () => api.get<Snack[]>('/api/v1/admin/booking-snacks'), staleTime: 60_000 });

/** − 2 + stepper (− at 1 removes the item when `removable`). */
export function Qty({ value, max, onChange, label }: { value: number; max?: number | null; onChange: (n: number) => void; label: string }) {
  const b = 'grid h-8 w-8 place-items-center rounded-lg border border-line text-lg leading-none hover:border-gold-400/60 hover:text-gold-200 disabled:opacity-30';
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label={`${label} quantity`}>
      <button type="button" className={b} aria-label={`Remove one ${label}`} disabled={value <= 0} onClick={() => onChange(value - 1)}>−</button>
      <span className="w-6 text-center font-semibold tabular-nums" aria-live="polite">{value}</span>
      <button type="button" className={b} aria-label={`Add one ${label}`} disabled={value >= Math.min(20, max ?? 20)} onClick={() => onChange(value + 1)}>+</button>
    </div>
  );
}

/**
 * ADD SNACKS pop-up: every available menu item with its picture, name and price; + / − sets the quantity.
 * Prices shown here are for choosing only: the booking total is always priced again on the server.
 */
export function SnackPicker({ open, onClose, cart, onChange }: { open: boolean; onClose: () => void; cart: SnackCart; onChange: (c: SnackCart) => void }) {
  const q = useSnacks();
  const [filter, setFilter] = useState('');
  const items = (q.data ?? []).filter((s) => !filter || s.category === filter);
  const categories = [...new Set((q.data ?? []).map((s) => s.category))];
  const set = (id: string, n: number) => {
    const next = { ...cart };
    if (n > 0) next[id] = n;
    else delete next[id];
    onChange(next);
  };
  const count = Object.values(cart).reduce((a, b) => a + b, 0);
  const total = (q.data ?? []).reduce((s, i) => s + Number(i.price) * (cart[i.id] ?? 0), 0);
  const chip = (on: boolean) => `rounded-full border px-3 py-1 text-sm ${on ? 'border-gold-400 bg-gold-400/15 text-gold-200' : 'border-line text-muted hover:text-ink'}`;

  return (
    <Modal open={open} onClose={onClose} title="Add snacks" size="lg">
      {q.isPending ? (
        <p className="text-sm text-muted">Loading snacks…</p>
      ) : q.error ? (
        <p className="text-sm text-danger">{errText(q.error)}</p>
      ) : !q.data?.length ? (
        <p className="text-sm text-muted">No snacks are available. Add items in Menu.</p>
      ) : (
        <>
          {categories.length > 1 && (
            <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Category">
              <button type="button" className={chip(!filter)} onClick={() => setFilter('')}>All</button>
              {categories.map((c) => <button key={c} type="button" className={chip(filter === c)} onClick={() => setFilter(c)}>{c}</button>)}
            </div>
          )}
          <ul className="grid max-h-[55vh] grid-cols-1 gap-3 overflow-y-auto pr-1 sm:grid-cols-2">
            {items.map((s) => {
              const n = cart[s.id] ?? 0;
              return (
                <li key={s.id} className={`flex items-center gap-3 rounded-2xl border p-3 transition-colors ${n ? 'border-gold-400/70 bg-gold-400/10' : 'border-line'}`}>
                  {s.imageUrl ? (
                    <img src={s.imageUrl} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover" loading="lazy" />
                  ) : (
                    <span className="grid h-16 w-16 shrink-0 place-items-center rounded-xl bg-white/5 text-2xl" aria-hidden>🍿</span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{s.name}</p>
                    <p className="text-sm text-muted">{money(s.price)}{s.stock !== null && s.stock <= 5 ? ` · ${s.stock} left` : ''}</p>
                    {n > 0 && <p className="text-xs text-gold-200">{n} × {money(s.price)} = {money(Number(s.price) * n)}</p>}
                  </div>
                  <Qty value={n} max={s.stock} label={s.name} onChange={(v) => set(s.id, v)} />
                </li>
              );
            })}
          </ul>
        </>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p className="text-sm">{count ? <>{count} item{count === 1 ? '' : 's'} · <strong>Snacks {money(total)}</strong></> : <span className="text-muted">No snacks added</span>}</p>
        <div className="flex gap-2">
          {count > 0 && <Button variant="ghost" onClick={() => onChange({})}>Clear all</Button>}
          <Button onClick={onClose}>Done</Button>
        </div>
      </div>
    </Modal>
  );
}
