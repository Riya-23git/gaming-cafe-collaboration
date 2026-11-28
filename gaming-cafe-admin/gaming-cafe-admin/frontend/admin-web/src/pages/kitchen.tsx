import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, Maximize2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Button, Field, Input, Modal, Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText } from '../components/kit.js';
import { chime, useLiveQueries, useNow } from '../services/live.js';
import { clock, LiveDot } from '../components/ops-kit.js';

/*
 * Kitchen display. New orders arrive by Socket.IO (with a chime if sound is on); cooks tap Start → Ready → Served.
 * Ages turn amber after 10 minutes and red after 20. Cancelling asks for a reason; stock goes back if nothing was
 * cooked yet. Designed for a tablet on the kitchen wall: large targets, full-screen mode.
 */

interface KitchenOrder {
  id: string;
  orderNumber: string;
  status: 'CONFIRMED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
  source: 'ONLINE' | 'POS' | 'IN_SESSION';
  notes: string | null;
  confirmedAt: string | null;
  preparingAt: string | null;
  readyAt: string | null;
  servedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  orderItems: Array<{ nameSnapshot: string; quantity: number }>;
  booking: { bookingNumber: string; customerName: string | null; station: { name: string } } | null;
  user: { name: string | null } | null;
}

const COLUMNS = [
  { status: 'CONFIRMED', title: 'New', action: 'START', label: 'Start cooking' },
  { status: 'PREPARING', title: 'Preparing', action: 'READY', label: 'Ready' },
  { status: 'READY', title: 'Ready to serve', action: 'SERVE', label: 'Served' },
] as const;

export function KitchenPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['kitchen'], queryFn: () => api.get<{ serverTime: string; orders: KitchenOrder[] }>('/api/v1/admin/kitchen'), refetchInterval: 30_000 });
  const [sound, setSound] = useState(() => localStorageGet('gcs-kitchen-sound') === '1');
  const connected = useLiveQueries(['order'], [['kitchen']]);
  const offset = useMemo(() => (q.data ? new Date(q.data.serverTime).getTime() - Date.now() : 0), [q.data]);
  const now = useNow(offset, 15_000);
  const seen = useRef<Set<string> | null>(null);
  const [cancel, setCancel] = useState<KitchenOrder | null>(null);
  const [reason, setReason] = useState('');
  const act = useMutation({
    mutationFn: ({ id, action, why }: { id: string; action: string; why?: string }) => api.post(`/api/v1/admin/orders/${id}/action`, { action, ...(why ? { reason: why } : {}) }),
    onSuccess: () => {
      setCancel(null);
      setReason('');
      void qc.invalidateQueries({ queryKey: ['kitchen'] });
    },
  });

  // Chime when an order we have not seen before arrives.
  useEffect(() => {
    if (!q.data) return;
    const ids = new Set(q.data.orders.filter((o) => o.status === 'CONFIRMED').map((o) => o.id));
    if (seen.current && sound && [...ids].some((id) => !seen.current!.has(id))) chime();
    seen.current = new Set([...(seen.current ?? []), ...ids]);
  }, [q.data, sound]);

  if (q.isPending) return <Spinner />;
  if (q.error) return <Alert>{errText(q.error)}</Alert>;
  const done = q.data.orders.filter((o) => o.status === 'SERVED' || o.status === 'CANCELLED');

  return (
    <section aria-labelledby="kitchen-title" className="min-h-full">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 id="kitchen-title" className="text-2xl font-bold">Kitchen</h1>
          <LiveDot connected={connected} />
        </div>
        <div className="flex gap-2">
          <Button variant="glass" onClick={() => { const v = !sound; setSound(v); localStorageSet('gcs-kitchen-sound', v ? '1' : '0'); if (v) chime(); }} aria-pressed={sound}>
            {sound ? <Bell className="h-4 w-4" aria-hidden /> : <BellOff className="h-4 w-4" aria-hidden />} Sound {sound ? 'on' : 'off'}
          </Button>
          <Button variant="ghost" onClick={() => void document.documentElement.requestFullscreen?.().catch(() => undefined)}><Maximize2 className="h-4 w-4" aria-hidden /> Full screen</Button>
        </div>
      </div>
      {act.error && <Alert className="mb-4">{errText(act.error)}</Alert>}
      <div className="grid gap-4 lg:grid-cols-3">
        {COLUMNS.map((col) => {
          const orders = q.data.orders.filter((o) => o.status === col.status);
          return (
            <section key={col.status} aria-label={col.title} className="rounded-2xl border border-line bg-bg-2/60 p-3">
              <h2 className="mb-3 flex items-center justify-between px-1 font-semibold">{col.title}<span className="rounded-full bg-white/10 px-2 text-sm">{orders.length}</span></h2>
              {!orders.length && <p className="px-1 py-6 text-center text-sm text-muted">Nothing here</p>}
              <ul className="space-y-3">
                {orders.map((o) => {
                  const since = new Date(o.confirmedAt ?? o.createdAt).getTime();
                  const mins = Math.max(0, Math.floor((now - since) / 60_000));
                  const tone = mins >= 20 ? 'border-red-400/70' : mins >= 10 ? 'border-amber-400/70' : 'border-line';
                  return (
                    <li key={o.id} className={`rounded-xl border-2 bg-card p-4 ${tone}`} aria-label={`Order ${o.orderNumber}`}>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="font-stat text-2xl leading-none">{o.booking?.station.name ?? 'Counter'}</p>
                          <p className="mt-1 text-xs text-muted">{o.orderNumber} · {o.booking?.customerName ?? o.user?.name ?? (o.source === 'POS' ? 'Counter sale' : 'Customer')}{o.source === 'IN_SESSION' ? ' · ordered from phone' : ''}</p>
                        </div>
                        <span className={`font-stat text-xl ${mins >= 20 ? 'text-red-300' : mins >= 10 ? 'text-amber-300' : 'text-muted'}`}>{mins}m</span>
                      </div>
                      <ul className="mt-3 space-y-1 text-lg">
                        {o.orderItems.map((it, i) => <li key={i}><span className="font-stat text-xl">{it.quantity}×</span> {it.nameSnapshot}</li>)}
                      </ul>
                      {o.notes && <p className="mt-2 rounded-lg bg-amber-400/10 px-2 py-1 text-sm text-amber-200">{o.notes}</p>}
                      <div className="mt-3 flex gap-2">
                        <Button className="flex-1" size="lg" onClick={() => act.mutate({ id: o.id, action: col.action })} disabled={act.isPending}>{col.label}</Button>
                        <Button variant="ghost" size="lg" onClick={() => setCancel(o)} aria-label={`Cancel order ${o.orderNumber}`}>✕</Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      {done.length > 0 && (
        <details className="mt-6 text-sm">
          <summary className="cursor-pointer text-muted">Served or cancelled in the last 30 minutes ({done.length})</summary>
          <ul className="mt-2 space-y-1">
            {done.map((o) => <li key={o.id} className="text-muted">{o.orderNumber} · {o.booking?.station.name ?? 'Counter'} · {o.status === 'SERVED' ? `served ${clock(o.servedAt!)}` : `cancelled ${clock(o.cancelledAt!)}`}</li>)}
          </ul>
        </details>
      )}
      <Modal open={Boolean(cancel)} onClose={() => setCancel(null)} title={`Cancel ${cancel?.orderNumber ?? ''}`}>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (cancel) act.mutate({ id: cancel.id, action: 'CANCEL', why: reason }); }}>
          <p className="text-sm text-muted">The order comes off the customer's bill.{cancel?.status === 'CONFIRMED' ? ' Items go back into stock.' : ''}</p>
          <Field label="Reason">{(ids) => <Input {...ids} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. out of buns" />}</Field>
          <Button type="submit" variant="danger" disabled={reason.trim().length < 3 || act.isPending}>Cancel order</Button>
        </form>
      </Modal>
    </section>
  );
}

function localStorageGet(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function localStorageSet(k: string, v: string): void {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
}
