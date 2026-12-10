import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Minus, Plus, Printer, QrCode, Receipt, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, Badge, Button, Field, Input, Modal, Select, Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { errText } from './kit.js';
import { useLiveQueries } from '../services/live.js';
import { useToast } from './admin-ui.js';

/* Shared pieces of the counter screens (POS, floor, bookings): money formatting, the bill panel with split
 * payments, discounts, payment links, UPI QR and invoices, and the food picker. All amounts shown come from the
 * API; the browser only sends intents (tenders, discount, items). */

export const rupees = (v: string | number) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
export const newKey = () => (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^A-Za-z0-9_-]/g, '');
export const clock = (iso: string | Date) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
export const minutesLabel = (m: number) => (m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`);

/** "1:23:45" / "12:05" / "-3:10" for a number of seconds. */
export function countdown(seconds: number): string {
  const neg = seconds < 0;
  const s = Math.abs(Math.trunc(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const body = h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
  return neg ? `+${body}` : body;
}

/** Opens a PDF from an authenticated admin endpoint in a new tab (print from there). */
export async function openPdf(path: string): Promise<void> {
  const w = window.open('', '_blank');
  const res = await fetch(path, { headers: { authorization: `Bearer ${api.getAccessToken() ?? ''}` }, credentials: 'include' });
  if (!res.ok) {
    w?.close();
    throw new Error('Could not open the PDF');
  }
  const url = URL.createObjectURL(await res.blob());
  if (w) w.location.href = url;
  else window.location.href = url;
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function downloadFile(path: string, filename: string): Promise<void> {
  const res = await fetch(path, { headers: { authorization: `Bearer ${api.getAccessToken() ?? ''}` }, credentials: 'include' });
  if (!res.ok) throw new Error('Download failed');
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function LiveDot({ connected }: { connected: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted" role="status">
      <span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-400 shadow-[0_0_8px] shadow-emerald-400/70' : 'bg-amber-400'}`} aria-hidden />
      {connected ? 'Live' : 'Reconnecting…'}
    </span>
  );
}

/* ------------------------------------------------------------------ menu / food -------------------------------------- */

export interface MenuOption {
  id: string;
  name: string;
  price: string;
  isVeg: boolean;
  category: string;
  stock: number | null;
}
export interface PosOptions {
  branch: { id: string; name: string; hasUpi: boolean };
  branches: Array<{ id: string; name: string }>;
  stations: Array<{ id: string; name: string; code: string; consoleType: string; maxPlayers: number; basePricePerHour: string; available: boolean; reason: string | null; freeMinutes: number; nextBookingAt?: string | null }>;
  menu: MenuOption[];
  rules: { minMinutes: number; maxMinutes: number; staffDiscountLimitPercent: number; canDiscountFreely: boolean };
  shift: { id: string; branchId: string } | null;
  serverTime: string;
}

export function usePosOptions(branchId?: string | null) {
  return useQuery({ queryKey: ['pos-options', branchId ?? 'default'], queryFn: () => api.get<PosOptions>(`/api/v1/admin/pos/walk-in-options${branchId ? `?branchId=${branchId}` : ''}`), refetchInterval: 60_000 });
}

export type FoodCart = Record<string, number>;

export function FoodPicker({ menu, cart, onChange }: { menu: MenuOption[]; cart: FoodCart; onChange: (c: FoodCart) => void }) {
  const [q, setQ] = useState('');
  const shown = menu.filter((m) => !q || m.name.toLowerCase().includes(q.toLowerCase()));
  const set = (id: string, n: number) => {
    const next = { ...cart };
    if (n <= 0) delete next[id];
    else next[id] = n;
    onChange(next);
  };
  if (!menu.length) return <p className="text-sm text-muted">No food or drinks are on the menu yet.</p>;
  return (
    <div className="space-y-2">
      {menu.length > 8 && <Input aria-label="Search the menu" placeholder="Search food & drinks" value={q} onChange={(e) => setQ(e.target.value)} />}
      <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
        {shown.map((m) => {
          const n = cart[m.id] ?? 0;
          const soldOut = m.stock !== null && m.stock <= 0;
          return (
            <li key={m.id} className="flex items-center gap-3 px-3 py-2">
              <span className={`h-2.5 w-2.5 shrink-0 rounded-sm border ${m.isVeg ? 'border-emerald-400 bg-emerald-400/40' : 'border-red-400 bg-red-400/40'}`} role="img" aria-label={m.isVeg ? 'Veg' : 'Non-veg'} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{m.name}</span>
                <span className="text-xs text-muted">{rupees(m.price)}{m.stock !== null ? ` · ${m.stock} left` : ''}</span>
              </span>
              <span className="flex items-center gap-1">
                <button type="button" className="grid h-8 w-8 place-items-center rounded-lg border border-line disabled:opacity-40" onClick={() => set(m.id, n - 1)} disabled={!n} aria-label={`One less ${m.name}`}>
                  <Minus className="h-4 w-4" aria-hidden />
                </button>
                <span className="w-6 text-center font-stat text-lg tabular-nums" aria-live="polite">{n}</span>
                <button type="button" className="grid h-8 w-8 place-items-center rounded-lg border border-line disabled:opacity-40" onClick={() => set(m.id, n + 1)} disabled={soldOut || (m.stock !== null && n >= m.stock)} aria-label={`One more ${m.name}`}>
                  <Plus className="h-4 w-4" aria-hidden />
                </button>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export const cartLines = (cart: FoodCart) => Object.entries(cart).map(([menuItemId, quantity]) => ({ menuItemId, quantity }));

/* ------------------------------------------------------------------ tenders ------------------------------------------ */

export type Method = 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'WALLET';
export interface Tender {
  method: Method;
  amount: string;
  reference: string;
  tendered: string;
}
const METHOD_LABEL: Record<string, string> = { CASH: 'Cash', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', WALLET: 'Wallet', ONLINE: 'Online' };
/** UPI and bank transfers need the transaction reference (UTR); the API refuses them without it or when reused. */
export const needsReference = (m: string) => m === 'UPI' || m === 'BANK_TRANSFER';
export const tendersMissingReference = (t: Tender[]) => t.some((x) => Number(x.amount) > 0 && needsReference(x.method) && !x.reference.trim());

export function tendersPayload(t: Tender[]) {
  return t
    .filter((x) => Number(x.amount) > 0)
    .map((x) => ({ method: x.method, amount: Number(x.amount).toFixed(2), ...(x.reference ? { reference: x.reference } : {}), ...(x.method === 'CASH' && Number(x.tendered) > 0 ? { tendered: Number(x.tendered).toFixed(2) } : {}) }));
}

/** Up to five tenders; shows what is left and the change for cash. */
export function TenderEditor({ due, tenders, onChange, allowWallet }: { due: string; tenders: Tender[]; onChange: (t: Tender[]) => void; allowWallet: boolean }) {
  const sum = tenders.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  const left = Math.round((Number(due) - sum) * 100) / 100;
  const update = (i: number, patch: Partial<Tender>) => onChange(tenders.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  return (
    <div className="space-y-2">
      {tenders.map((t, i) => {
        const change = t.method === 'CASH' && Number(t.tendered) > Number(t.amount) ? Number(t.tendered) - Number(t.amount) : 0;
        return (
          <div key={i} className="grid grid-cols-[8.5rem_minmax(0,1fr)_minmax(0,1fr)_2.5rem] items-end gap-2">
            <Field label={i === 0 ? 'Method' : ' '}>
              {(ids) => (
                <Select {...ids} aria-label={`Payment ${i + 1} method`} value={t.method} onChange={(e) => update(i, { method: e.target.value as Method, reference: '', tendered: '' })}>
                  <option value="CASH">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="CARD">Card</option>
                  <option value="BANK_TRANSFER">Bank transfer</option>
                  {allowWallet && <option value="WALLET">Wallet</option>}
                </Select>
              )}
            </Field>
            <Field label={i === 0 ? 'Amount (₹)' : ' '}>{(ids) => <Input {...ids} aria-label={`Payment ${i + 1} amount`} inputMode="decimal" value={t.amount} onChange={(e) => update(i, { amount: e.target.value.replace(/[^\d.]/g, '') })} />}</Field>
            {t.method === 'CASH' ? (
              <Field label={i === 0 ? 'Cash given' : ' '} hint={change ? `Change ${rupees(change)}` : undefined}>
                {(ids) => <Input {...ids} aria-label={`Payment ${i + 1} cash given`} inputMode="decimal" placeholder="Optional" value={t.tendered} onChange={(e) => update(i, { tendered: e.target.value.replace(/[^\d.]/g, '') })} />}
              </Field>
            ) : t.method === 'WALLET' ? (
              <span />
            ) : (
              <Field label={i === 0 ? 'Reference' : ' '}>{(ids) => <Input {...ids} aria-label={`Payment ${i + 1} reference`} placeholder={needsReference(t.method) ? 'UTR (required)' : 'Slip no. (optional)'} aria-required={needsReference(t.method)} value={t.reference} onChange={(e) => update(i, { reference: e.target.value.slice(0, 80) })} />}</Field>
            )}
            <button type="button" className="mb-1 grid h-10 w-10 place-items-center rounded-lg text-muted hover:bg-white/5 disabled:opacity-30" onClick={() => onChange(tenders.filter((_, j) => j !== i))} disabled={tenders.length === 1} aria-label={`Remove payment ${i + 1}`}>
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <button type="button" className="text-cyan-300 underline-offset-4 hover:underline disabled:opacity-40" disabled={tenders.length >= 5 || left <= 0} onClick={() => onChange([...tenders, { method: 'UPI', amount: left > 0 ? left.toFixed(2) : '', reference: '', tendered: '' }])}>
          + Split payment
        </button>
        <span className={left === 0 ? 'text-emerald-300' : left < 0 ? 'text-red-300' : 'text-amber-300'}>{left === 0 ? 'Covers the amount due' : left < 0 ? `${rupees(-left)} more than due` : `${rupees(left)} still due`}</span>
      </div>
    </div>
  );
}

/* --------------------------------------------------------------------- quick pay -------------------------------------- */

type PayPick = 'LATER' | 'CASH' | 'UPI' | 'CARD' | 'BANK_TRANSFER' | 'SPLIT';
const PAY_BUTTONS: Array<[PayPick, string, string]> = [
  ['CASH', '💵', 'Cash'],
  ['UPI', '📱', 'UPI'],
  ['CARD', '💳', 'Card'],
  ['BANK_TRANSFER', '🏦', 'Bank'],
  ['SPLIT', '➗', 'Split'],
];

/**
 * One-tap payment: pick Cash / UPI / Card / Bank (full amount by default), or Split for several methods.
 * Cash shows quick "received" amounts and the change; UPI and bank ask for the UTR. `onChange(null)` means pay later.
 */
export function QuickPay({ due, advance, allowLater = false, allowWallet = false, hideCash = false, onChange }: { due: string; advance?: string | null; allowLater?: boolean; allowWallet?: boolean; hideCash?: boolean; onChange: (t: Tender[] | null) => void }) {
  const [pick, setPick] = useState<PayPick>(allowLater ? 'LATER' : hideCash ? 'UPI' : 'CASH');
  const [amount, setAmount] = useState(due);
  const [reference, setReference] = useState('');
  const [tendered, setTendered] = useState('');
  const [part, setPart] = useState(false);
  const [split, setSplit] = useState<Tender[]>([{ method: 'CASH', amount: due, reference: '', tendered: '' }]);
  const lastDue = useRef(due);
  // The price changed (e.g. another station added): keep "full amount" in step with it.
  useEffect(() => {
    if (lastDue.current !== due) {
      setAmount((a) => (a === lastDue.current || !a ? due : a));
      setSplit((s) => (s.length === 1 ? [{ ...s[0]!, amount: due }] : s));
      lastDue.current = due;
    }
  }, [due]);
  // Report the payment to the parent whenever it changes (a ref, so an inline onChange cannot cause a render loop).
  const report = useRef(onChange);
  report.current = onChange;
  useEffect(() => {
    if (pick === 'LATER') report.current(null);
    else if (pick === 'SPLIT') report.current(split);
    else report.current([{ method: pick as Method, amount, reference: needsReference(pick) ? reference : '', tendered: pick === 'CASH' ? tendered : '' }]);
  }, [pick, amount, reference, tendered, split]);

  const amt = Number(amount) || 0;
  const hasAdvance = advance && Number(advance) > 0 && Number(advance) < Number(due);
  const btn = (on: boolean) => `qp-method ${on ? 'is-on' : ''}`;
  const chip = (on: boolean) => `rounded-full border px-3 py-1.5 text-sm ${on ? 'border-gold-400 bg-gold-400/15 text-gold-200' : 'border-line text-muted hover:text-ink'}`;

  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="Payment method" className="qp-methods">
        {allowLater && <button type="button" role="radio" aria-checked={pick === 'LATER'} className={btn(pick === 'LATER')} onClick={() => setPick('LATER')}><span aria-hidden>🕒</span>Pay later</button>}
        {PAY_BUTTONS.filter(([k]) => !(hideCash && k === 'CASH')).map(([k, icon, label]) => (
          <button key={k} type="button" role="radio" aria-checked={pick === k} className={btn(pick === k)} onClick={() => { setPick(k); setReference(''); setTendered(''); }}>
            <span aria-hidden>{icon}</span>{label}
          </button>
        ))}
      </div>

      {pick === 'LATER' && <p className="text-sm text-muted">Booking is confirmed and shows as <strong>Unpaid</strong> until someone collects the money.</p>}

      {pick !== 'LATER' && pick !== 'SPLIT' && (
        <div className="qp-detail space-y-2">
          <div className="qp-line">
            <span className="text-sm">{amount === due ? <>Paying <strong>full {rupees(due)}</strong></> : <>Paying <strong>{rupees(amt)}</strong> of {rupees(due)}</>}</span>
            <button type="button" className="qp-part" onClick={() => { if (part) setAmount(due); setPart(!part); }}>{part ? 'Pay full' : 'Part payment'}</button>
          </div>
          {part && (
            <div className="flex flex-wrap items-center gap-2">
              {hasAdvance && <button type="button" className={chip(amount === advance)} onClick={() => setAmount(advance!)}>Advance {rupees(advance!)}</button>}
              <Input aria-label="Amount (₹)" inputMode="decimal" autoFocus className="w-32" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} />
            </div>
          )}
          {needsReference(pick) && (
            <Input aria-label="UTR / transaction number" autoFocus autoComplete="off" className="uppercase" placeholder="UTR number (from the UPI / bank app)" value={reference} onChange={(e) => setReference(e.target.value.trim())} />
          )}
          {amt > Number(due) + 0.001 && <p className="text-sm text-red-300">More than the {rupees(due)} due.</p>}
        </div>
      )}

      {pick === 'SPLIT' && <TenderEditor due={due} tenders={split} onChange={setSplit} allowWallet={allowWallet} />}
    </div>
  );
}

/* --------------------------------------------------------------------- quick collect ---------------------------------- */

/**
 * Collect a booking's balance right where it is listed, without opening the bill: Cash asks how much was received
 * (all or part of the balance), Card collects the full amount in one tap; UPI asks for the UTR first (Enter to save).
 * Every collection is its own payment row, so part payments build up a history and never overwrite each other. The API still checks the amount, the cash drawer and
 * duplicate references; the payment is recorded against the signed-in staff member.
 */
export function QuickCollect({ bookingId, due, label, onDone }: { bookingId: string; due: string; label?: string; onDone?: (message: string) => void }) {
  const toast = useToast();
  const [utr, setUtr] = useState<string | null>(null);
  const [cash, setCash] = useState<string | null>(null);
  const duePaise = Math.round(Number(due) * 100);
  const cashPaise = Math.round((Number(cash) || 0) * 100);
  const cashProblem = cash === null ? null : cashPaise <= 0 ? 'Enter the cash received' : cashPaise > duePaise ? `Only ${rupees(due)} is due` : null;
  const [key, setKey] = useState(newKey);
  const [done, setDone] = useState<string | null>(null);
  const pay = useMutation({
    mutationFn: (p: { method: Method; reference?: string; amount?: string }) =>
      api.post<{ change: string; collected: string }>('/api/v1/admin/pos/bill/pay', { target: { bookingId }, payments: [{ method: p.method, amount: p.amount ?? Number(due).toFixed(2), ...(p.reference ? { reference: p.reference } : {}) }] }, { 'Idempotency-Key': key }),
    onSuccess: (r, p) => {
      const left = Math.max(0, duePaise - Math.round(Number(r.collected) * 100)) / 100;
      const msg = `${rupees(r.collected)} ${METHOD_LABEL[p.method] ?? p.method} collected${left > 0 ? ` · ${rupees(left)} still due` : ' · fully paid'}${Number(r.change) > 0 ? ` · give back ${rupees(r.change)}` : ''}`;
      setDone(msg);
      setCash(null);
      toast({ title: left > 0 ? `Partial Payment Received Successfully! Remaining Balance: ${rupees(left)}.` : `Full Payment Received Successfully! · ${rupees(r.collected)}`, tone: left > 0 ? 'warning' : undefined, body: <>{METHOD_LABEL[p.method] ?? p.method}{label ? ` · ${label}` : ""}{Number(r.change) > 0 && <strong className="mt-1 block text-base text-emerald-300">Give back {rupees(r.change)} change</strong>}</> });
      setUtr(null);
      setKey(newKey());
      onDone?.(msg);
    },
    onError: () => setKey(newKey()),
  });
  if (done) return <span className="text-sm font-medium text-emerald-300" role="status">✓ {done}</span>;
  if (!(Number(due) > 0)) return null;
  const btn = 'adm-qc-btn';
  return (
    <div className="flex flex-col items-end gap-1" onClick={(e) => e.stopPropagation()}>
      {cash !== null ? (
        <form className="flex flex-col items-end gap-1" onSubmit={(e) => { e.preventDefault(); if (!cashProblem && !pay.isPending) pay.mutate({ method: 'CASH', amount: (cashPaise / 100).toFixed(2) }); }}>
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Input aria-label={`Cash received (balance ${rupees(due)})`} autoFocus autoComplete="off" inputMode="decimal" className="adm-qc-input w-32" placeholder="Type amount ₹" onFocus={(e) => e.currentTarget.select()} value={cash} onChange={(e) => setCash(e.target.value.replace(/[^\d.]/g, '').replace(/(\..*)\./g, '$1').replace(/(\.\d{2})\d+/, '$1'))} />
            <button type="button" className={btn} onClick={() => setCash(Number(due).toFixed(2))} title={`Fill the full balance ${rupees(due)}`}>Full {rupees(due)}</button>
            <Button type="submit" size="sm" className="adm-qc-go" disabled={pay.isPending || Boolean(cashProblem)}>Collect</Button>
            <Button type="button" size="sm" variant="ghost" className="adm-qc-go w-10 px-0" onClick={() => setCash(null)} aria-label="Cancel cash">✕</Button>
          </div>
          <span className={`text-right text-xs ${cashProblem && cashPaise > 0 ? 'text-red-300' : 'text-muted'}`}>{cashProblem && cashPaise > 0 ? cashProblem : cashPaise > 0 ? (cashPaise === duePaise ? 'Full payment · PAID' : `Part payment · ${rupees((duePaise - cashPaise) / 100)} stays due`) : `Type the cash received · balance ${rupees(due)}`}</span>
        </form>
      ) : utr === null ? (
        <div className="flex flex-wrap justify-end gap-1.5" role="group" aria-label={`Collect ${rupees(due)}`}>
          <button type="button" className={btn} disabled={pay.isPending} onClick={() => setCash('')} title={`Collect all or part of ${rupees(due)} in cash`}>💵 Cash</button>
          <button type="button" className={btn} disabled={pay.isPending} onClick={() => setUtr('')} title={`Collect ${rupees(due)} by UPI`}>📱 UPI</button>
          <button type="button" className={btn} disabled={pay.isPending} onClick={() => pay.mutate({ method: 'CARD' })} title={`Collect ${rupees(due)} by card`}>💳 Card</button>
        </div>
      ) : (
        <form className="flex flex-wrap items-center justify-end gap-1.5" onSubmit={(e) => { e.preventDefault(); if (utr.trim()) pay.mutate({ method: 'UPI', reference: utr.trim().toUpperCase() }); }}>
          <Input aria-label="UPI UTR number" autoFocus autoComplete="off" className="adm-qc-input w-40 uppercase" placeholder="UTR number" value={utr} onChange={(e) => setUtr(e.target.value.trim())} />
          <Button type="submit" size="sm" className="adm-qc-go" disabled={pay.isPending || !utr.trim()}>Save</Button>
          <Button type="button" size="sm" variant="ghost" className="adm-qc-go w-10 px-0" onClick={() => setUtr(null)} aria-label="Cancel UPI">✕</Button>
        </form>
      )}
      {pay.isPending && <span className="text-xs text-muted">Saving…</span>}
      {pay.error && <span className="max-w-64 text-right text-xs text-red-300">{errText(pay.error)}</span>}
    </div>
  );
}

/* --------------------------------------------------------------------- bill -------------------------------------------- */

export type BillTarget = { bookingId: string } | { orderId: string };
interface BillPayment { id: string; method: string; provider: string; status: string; amount: string; amountRefunded: string; reference: string | null; capturedAt: string | null; createdAt: string; paymentLinkUrl: string | null }
export interface Bill {
  kind: 'BOOKING' | 'ORDER';
  id: string;
  number: string;
  branchId: string;
  userId: string | null;
  customerName: string | null;
  customerPhone: string | null;
  status: string;
  lines: Array<{ description: string; sac: string; quantity: number; amount: string; ratePercent: string }>;
  gross: string;
  discount: string;
  total: string;
  paid: string;
  refunded: string;
  balance: string;
  credit: string;
  payments: BillPayment[];
  orders: Array<{ id: string; orderNumber: string; status: string; total: string; items: Array<{ name: string; quantity: number; lineTotal: string }> }>;
  invoice: { id: string; invoiceNumber: string; total: string; issuedAt: string } | null;
}
const qs = (t: BillTarget) => ('bookingId' in t ? `bookingId=${t.bookingId}` : `orderId=${t.orderId}`);
const SETTLEABLE = ['CONFIRMED', 'CHECKED_IN', 'IN_PROGRESS', 'COMPLETED'];

export function BillPanel({ target, footer }: { target: BillTarget; footer?: ReactNode }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const id = 'bookingId' in target ? target.bookingId : target.orderId;
  const bill = useQuery({ queryKey: ['bill', id], queryFn: () => api.get<Bill>(`/api/v1/admin/pos/bill?${qs(target)}`) });
  useLiveQueries(['payment', 'order', 'booking', 'session'], [['bill', id]], (_e, p) => [p.bookingId, p.orderId].includes(id));
  const [mode, setMode] = useState<null | 'pay' | 'discount' | 'link' | 'upi' | 'invoice' | 'food'>(null);
  const [tenders, setTenders] = useState<Tender[]>([]);
  const [payKey, setPayKey] = useState(newKey());
  const [disc, setDisc] = useState({ type: 'PERCENT', value: '', reason: '' });
  const [buyer, setBuyer] = useState({ buyerName: '', buyerGstin: '' });
  const [cart, setCart] = useState<FoodCart>({});
  const options = usePosOptions(bill.data?.branchId);
  const [notice, setNotice] = useState<string | null>(null);
  const toast = useToast();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['bill', id] });
    void qc.invalidateQueries({ queryKey: ['pos-bills'] });
    void qc.invalidateQueries({ queryKey: ['floor'] });
  };

  const pay = useMutation({
    mutationFn: () => api.post<{ change: string; collected: string }>('/api/v1/admin/pos/bill/pay', { target, payments: tendersPayload(tenders) }, { 'Idempotency-Key': payKey }),
    onSuccess: (r) => {
      setNotice(`Collected ${rupees(r.collected)}${Number(r.change) > 0 ? `. Give back ${rupees(r.change)} change.` : '.'}`);
      toast({ title: `Payment collected · ${rupees(r.collected)}`, body: <>{[...new Set(tendersPayload(tenders).map((t) => METHOD_LABEL[t.method] ?? t.method))].join(" + ")}{bill.data ? ` · ${bill.data.number}` : ""}{Number(r.change) > 0 && <strong className="mt-1 block text-base text-emerald-300">Give back {rupees(r.change)} change</strong>}</> });
      setMode(null);
      setPayKey(newKey());
      refresh();
    },
  });
  const discount = useMutation({
    mutationFn: () => api.post('/api/v1/admin/pos/bill/discount', { target, discount: { type: disc.type, value: Number(disc.value || 0).toFixed(2), reason: disc.reason } }),
    onSuccess: () => {
      setMode(null);
      setDisc({ type: 'PERCENT', value: '', reason: '' });
      refresh();
    },
  });
  const link = useMutation({ mutationFn: () => api.post<{ shortUrl: string; qrSvg: string; amount: string; sent: boolean; reused: boolean }>('/api/v1/admin/pos/bill/payment-link', { target }), onSuccess: refresh });
  const upi = useMutation({ mutationFn: () => api.get<{ uri: string; vpa: string; qrSvg: string }>(`/api/v1/admin/pos/upi-qr?branchId=${bill.data!.branchId}&amount=${bill.data!.balance}&ref=${encodeURIComponent(bill.data!.number)}`) });
  const check = useMutation({ mutationFn: (paymentId: string) => api.post<{ status: string }>(`/api/v1/admin/pos/payments/${paymentId}/check`), onSuccess: refresh });
  const issue = useMutation({
    mutationFn: () => api.post<{ id: string; invoiceNumber: string }>('/api/v1/admin/invoices', { target, ...(buyer.buyerName ? { buyerName: buyer.buyerName } : {}), ...(buyer.buyerGstin ? { buyerGstin: buyer.buyerGstin.toUpperCase() } : {}) }),
    onSuccess: (r) => {
      setNotice(`Invoice ${r.invoiceNumber} issued.`);
      setMode(null);
      refresh();
    },
  });
  const addFood = useMutation({
    mutationFn: () => api.post<{ orderNumber: string; status: string }>(`/api/v1/admin/pos/bookings/${id}/food`, { food: cartLines(cart) }),
    onSuccess: (r) => {
      toast({
        title: r.status === 'CONFIRMED' ? 'Food order confirmed' : 'Food order saved',
        body: `Order ${r.orderNumber} ${r.status === 'CONFIRMED' ? 'sent to the kitchen. It is added to the bill.' : 'goes to the kitchen when the session starts.'}`,
      });
      setCart({});
      setMode(null);
      refresh();
    },
  });
  const pdf = useMutation({ mutationFn: ({ invoiceId, format }: { invoiceId: string; format: 'a4' | 'receipt' }) => openPdf(`/api/v1/admin/invoices/${invoiceId}/pdf${format === 'receipt' ? '?format=receipt' : ''}`) });

  const b = bill.data;
  const open = b && SETTLEABLE.includes(b.status) || (b?.kind === 'ORDER' && b.status !== 'CANCELLED');
  const due = Number(b?.balance ?? 0) > 0;
  const startPay = () => {
    setTenders([{ method: 'CASH', amount: b!.balance, reference: '', tendered: '' }]);
    setMode('pay');
  };
  const discountPreview = useMemo(() => {
    if (!b || !disc.value) return null;
    const amt = disc.type === 'PERCENT' ? (Number(b.gross) * Number(disc.value)) / 100 : Number(disc.value);
    return amt;
  }, [b, disc]);

  if (bill.isPending) return <Spinner />;
  if (bill.error) return <Alert>{errText(bill.error)}</Alert>;
  if (!b) return null;
  const err = errText(pay.error ?? discount.error ?? link.error ?? upi.error ?? check.error ?? issue.error ?? addFood.error ?? pdf.error);

  return (
    <div className="space-y-4" aria-label={`Bill ${b.number}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-stat text-xl">{b.number}</span>
        <Badge tone={due ? 'warning' : 'success'}>{due ? `${rupees(b.balance)} due` : 'Paid'}</Badge>
        <span className="text-sm text-muted">{b.customerName ?? 'Walk-in'}{b.customerPhone ? ` · ${b.customerPhone}` : ''}</span>
      </div>
      {notice && <Alert tone="success">{notice}</Alert>}
      {err && <Alert>{err}</Alert>}

      <table className="w-full text-sm">
        <caption className="sr-only">Bill lines</caption>
        <tbody className="divide-y divide-line">
          {b.lines.map((l, i) => (
            <tr key={i}>
              <td className="py-1.5 pr-2">{l.quantity > 1 ? `${l.quantity} × ` : ''}{l.description}</td>
              <td className="py-1.5 text-right tabular-nums">{rupees(l.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 border-t border-line pt-3 text-sm">
        {Number(b.discount) > 0 && (
          <>
            <dt className="text-muted">Discounts</dt>
            <dd className="text-right tabular-nums">−{rupees(b.discount)}</dd>
          </>
        )}
        <dt className="font-semibold">Total</dt>
        <dd className="text-right font-stat text-xl">{rupees(b.total)}</dd>
        <dt className="text-muted">Paid</dt>
        <dd className="text-right tabular-nums">{rupees(Number(b.paid) - Number(b.refunded))}</dd>
        <dt className={due ? 'font-semibold text-amber-300' : 'text-muted'}>Balance due</dt>
        <dd className={`text-right font-stat text-xl ${due ? 'text-amber-300' : ''}`}>{rupees(b.balance)}</dd>
      </dl>
      {Number(b.credit) > 0 && <Alert tone="warning">The customer has paid {rupees(b.credit)} more than the bill now comes to. Refund it from the booking or Payments.</Alert>}

      {b.payments.length > 0 && (
        <ul className="space-y-1 text-sm" aria-label="Payments">
          {b.payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/[0.03] px-3 py-1.5">
              <span>
                {p.paymentLinkUrl && p.status === 'CREATED' ? 'Payment link (waiting)' : METHOD_LABEL[p.method] ?? p.method}
                {p.reference ? <span className="text-muted"> · {p.reference}</span> : null}
                <span className="text-muted"> · {clock(p.capturedAt ?? p.createdAt)}</span>
              </span>
              <span className="flex items-center gap-2">
                {p.status === 'CREATED' && p.paymentLinkUrl && (
                  <Button size="sm" variant="ghost" onClick={() => check.mutate(p.id)} disabled={check.isPending}>Check</Button>
                )}
                <span className="tabular-nums">{rupees(p.amount)}</span>
                {Number(p.amountRefunded) > 0 && <Badge tone="danger">−{rupees(p.amountRefunded)}</Badge>}
              </span>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <div className="flex flex-wrap gap-2">
          {due && mode !== null && mode !== 'pay' && can('pos:operate') && <Button onClick={startPay}>Collect {rupees(b.balance)}</Button>}
          {due && <Button variant="glass" onClick={() => { setMode('upi'); upi.mutate(); }}><QrCode className="h-4 w-4" aria-hidden /> UPI QR</Button>}
          {due && <Button variant="glass" onClick={() => { setMode('link'); link.mutate(); }}>Payment link</Button>}
          {due && <Button variant="ghost" onClick={() => setMode('discount')}>Discount</Button>}
          {b.kind === 'BOOKING' && <Button variant="ghost" onClick={() => setMode('food')}>Add food</Button>}
          {!due && Number(b.total) > 0 && !b.invoice && <Button onClick={() => setMode('invoice')}><Receipt className="h-4 w-4" aria-hidden /> Issue invoice</Button>}
        </div>
      )}
      {b.invoice && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line p-3 text-sm">
          <span className="mr-auto">Invoice <strong>{b.invoice.invoiceNumber}</strong></span>
          <Button size="sm" variant="glass" onClick={() => pdf.mutate({ invoiceId: b.invoice!.id, format: 'receipt' })}><Printer className="h-4 w-4" aria-hidden /> Receipt</Button>
          <Button size="sm" variant="glass" onClick={() => pdf.mutate({ invoiceId: b.invoice!.id, format: 'a4' })}>A4 PDF</Button>
        </div>
      )}

      {(mode === 'pay' || (mode === null && open && due && can('pos:operate'))) && (
        <form className="space-y-3 rounded-xl border border-gold-400/40 p-4" onSubmit={(e) => { e.preventDefault(); pay.mutate(); }}>
          <h3 className="font-semibold">Collect payment</h3>
          <QuickPay due={b.balance} allowWallet={Boolean(b.userId)} onChange={(t) => setTenders(t ?? [])} />
          <div className="flex gap-2">
            <Button type="submit" disabled={pay.isPending || !tendersPayload(tenders).length || tendersMissingReference(tenders)}>{pay.isPending ? 'Saving…' : `Collect ${rupees(tendersPayload(tenders).reduce((s, t) => s + Number(t.amount), 0))}`}</Button>
            {mode === 'pay' && <Button type="button" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>}
          </div>
        </form>
      )}
      {mode === 'discount' && (
        <form className="space-y-3 rounded-xl border border-line p-4" onSubmit={(e) => { e.preventDefault(); discount.mutate(); }}>
          <h3 className="font-semibold">Discount</h3>
          {!options.data?.rules.canDiscountFreely && options.data && <p className="text-xs text-muted">You can give up to {options.data.rules.staffDiscountLimitPercent}% of the bill. Larger discounts need a manager.</p>}
          <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2">
            <Field label="Type">{(ids) => <Select {...ids} value={disc.type} onChange={(e) => setDisc({ ...disc, type: e.target.value })}><option value="PERCENT">Percent</option><option value="AMOUNT">Amount (₹)</option></Select>}</Field>
            <Field label={disc.type === 'PERCENT' ? 'Percent' : 'Amount'} hint={discountPreview ? `= ${rupees(discountPreview.toFixed(2))} off` : undefined}>{(ids) => <Input {...ids} inputMode="decimal" value={disc.value} onChange={(e) => setDisc({ ...disc, value: e.target.value.replace(/[^\d.]/g, '') })} />}</Field>
          </div>
          <Field label="Reason">{(ids) => <Input {...ids} value={disc.reason} onChange={(e) => setDisc({ ...disc, reason: e.target.value })} placeholder="e.g. controller issue" />}</Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={discount.isPending || !disc.value || disc.reason.trim().length < 3}>Apply discount</Button>
            <Button type="button" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {mode === 'link' && (
        <div className="rounded-xl border border-line p-4 text-center">
          {link.isPending && <Spinner />}
          {link.data && (
            <>
              <p className="text-sm text-muted">Customer scans to pay {rupees(link.data.amount)} online (Razorpay){link.data.sent ? '. Link also sent on WhatsApp.' : '.'}</p>
              <div className="mx-auto mt-3 w-56 rounded-xl bg-white p-2" dangerouslySetInnerHTML={{ __html: link.data.qrSvg }} />
              <p className="mt-2 break-all text-sm"><a className="text-cyan-300 underline" href={link.data.shortUrl} target="_blank" rel="noreferrer">{link.data.shortUrl}</a></p>
              <p className="mt-2 text-xs text-muted">This bill updates by itself when Razorpay confirms the payment.</p>
            </>
          )}
          <Button className="mt-3" variant="ghost" onClick={() => setMode(null)}>Close</Button>
        </div>
      )}
      {mode === 'upi' && (
        <div className="rounded-xl border border-line p-4 text-center">
          {upi.isPending && <Spinner />}
          {upi.data && (
            <>
              <p className="text-sm text-muted">Scan with any UPI app to pay {rupees(b.balance)} to {upi.data.vpa}</p>
              <div className="mx-auto mt-3 w-56 rounded-xl bg-white p-2" dangerouslySetInnerHTML={{ __html: upi.data.qrSvg }} />
              <p className="mt-2 text-xs text-muted">Check that the money arrived in your UPI app, then record it with Take payment → UPI (add the UTR).</p>
            </>
          )}
          <div className="mt-3 flex justify-center gap-2">
            {upi.data && <Button onClick={() => { setTenders([{ method: 'UPI', amount: b.balance, reference: '', tendered: '' }]); setMode('pay'); }}>Record UPI payment</Button>}
            <Button variant="ghost" onClick={() => setMode(null)}>Close</Button>
          </div>
        </div>
      )}
      {mode === 'invoice' && (
        <form className="space-y-3 rounded-xl border border-line p-4" onSubmit={(e) => { e.preventDefault(); issue.mutate(); }}>
          <h3 className="font-semibold">Issue invoice</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            <Field label="Bill to (optional)">{(ids) => <Input {...ids} value={buyer.buyerName} onChange={(e) => setBuyer({ ...buyer, buyerName: e.target.value })} placeholder={b.customerName ?? 'Walk-in customer'} />}</Field>
            <Field label="Customer GSTIN (optional)">{(ids) => <Input {...ids} value={buyer.buyerGstin} onChange={(e) => setBuyer({ ...buyer, buyerGstin: e.target.value.toUpperCase() })} maxLength={15} />}</Field>
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={issue.isPending}>Issue</Button>
            <Button type="button" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {mode === 'food' && options.data && (
        <form className="space-y-3 rounded-xl border border-line p-4" onSubmit={(e) => { e.preventDefault(); addFood.mutate(); }}>
          <h3 className="font-semibold">Add food to this bill</h3>
          <FoodPicker menu={options.data.menu} cart={cart} onChange={setCart} />
          <div className="flex gap-2">
            <Button type="submit" disabled={addFood.isPending || !Object.keys(cart).length}>Add to bill</Button>
            <Button type="button" variant="ghost" onClick={() => setMode(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {!can('pos:operate') && <p className="text-xs text-muted">You can view this bill but not take payments.</p>}
      {footer}
    </div>
  );
}

export function BillDialog({ target, onClose }: { target: BillTarget | null; onClose: () => void }) {
  return (
    <Modal open={Boolean(target)} onClose={onClose} title="Bill" size="lg">
      {target && <BillPanel target={target} />}
    </Modal>
  );
}
