import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gamepad2, Search, UtensilsCrossed } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Alert, Badge, Button, Card, Field, Input, Select, Spinner } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText, PageHeader } from '../components/kit.js';
import { isMobile, PlayerPicker, MOBILE_INPUT, mobileDigits, mobileHint } from '../components/admin-ui.js';
import { usePlayerSizes } from '../components/price-list-editor.js';
import { useLiveQueries } from '../services/live.js';
import { BillDialog, BillPanel, cartLines, clock, FoodPicker, minutesLabel, newKey, rupees, TenderEditor, tendersPayload, usePosOptions, type BillTarget, type FoodCart, type Tender } from '../components/ops-kit.js';
import { CONSOLE_LABEL } from '../types.js';

/*
 * Point of sale: start a walk-in session (optionally with food) or sell food only, register or find the customer,
 * apply a discount, and take payment now (split across cash / UPI / card / wallet) or at the end of the session.
 * The API prices everything; the preview here is the server's quote.
 */

interface Customer { id: string; phone: string; name: string | null; walletBalance: string; loyaltyPoints: number }
interface OpenBills {
  bookings: Array<{ id: string; bookingNumber: string; status: string; source: string; customerName: string | null; total: string; balanceDue: string; startAt: string; station: { name: string }; gameSession: { status: string; scheduledEndAt: string } | null }>;
  orders: Array<{ id: string; orderNumber: string; status: string; total: string; balanceDue: string; createdAt: string; user: { name: string | null; phone: string } | null }>;
}
interface Preview { session: string; foodTotal: string; gross: string; discount: string; total: string; endsAt: string | null }

const DURATIONS = [30, 60, 90, 120, 180, 240];

export function PosPage() {
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const [branchId, setBranchId] = useState<string | null>(null);
  const options = usePosOptions(branchId);
  const bills = useQuery({ queryKey: ['pos-bills'], queryFn: () => api.get<OpenBills>('/api/v1/admin/pos/bills'), refetchInterval: 60_000 });
  useLiveQueries(['session', 'booking', 'payment', 'order', 'floor'], [['pos-bills'], ['pos-options']]);

  const [mode, setMode] = useState<'session' | 'food'>('session');
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [stationId, setStationId] = useState<string | null>(params.get('station'));
  const [duration, setDuration] = useState(60);
  const [players, setPlayers] = useState(1);
  const sizes = usePlayerSizes(); // the price list group sizes
  const [cart, setCart] = useState<FoodCart>({});
  const [discount, setDiscount] = useState({ type: 'PERCENT', value: '', reason: '' });
  const [payNow, setPayNow] = useState(true);
  const [tenders, setTenders] = useState<Tender[]>([{ method: 'CASH', amount: '', reference: '', tendered: '' }]);
  const [saleKey, setSaleKey] = useState(newKey());
  const [result, setResult] = useState<BillTarget | null>(null);
  const [change, setChange] = useState<string | null>(null);
  const [openBill, setOpenBill] = useState<BillTarget | null>(() => (params.get('bookingId') ? { bookingId: params.get('bookingId')! } : params.get('orderId') ? { orderId: params.get('orderId')! } : null));

  const digits = phone.replace(/\D/g, '').slice(-10);
  const search = useQuery({ queryKey: ['pos-customer', digits], queryFn: () => api.get<Customer[]>(`/api/v1/admin/customers?q=${digits}`), enabled: digits.length >= 4 && !customer });
  const station = options.data?.stations.find((s) => s.id === stationId) ?? null;
  const maxMinutes = station ? Math.min(station.freeMinutes, options.data!.rules.maxMinutes) : 0;
  useEffect(() => {
    if (station && duration > maxMinutes && maxMinutes >= 15) setDuration(Math.max(15, maxMinutes - (maxMinutes % 15)));
  }, [station, maxMinutes, duration]);

  const body = useMemo(
    () => ({
      branchId: options.data?.branch.id,
      customer: customer ? { userId: customer.id } : isMobile(digits) ? { phone: `+91${digits}`, ...(name.trim() ? { name: name.trim() } : {}) } : null,
      session: mode === 'session' && stationId ? { stationId, durationMinutes: duration, players } : null,
      food: cartLines(cart),
      discount: discount.value && discount.reason.trim().length >= 3 ? { type: discount.type, value: Number(discount.value).toFixed(2), reason: discount.reason } : null,
    }),
    [options.data, customer, digits, name, mode, stationId, duration, players, cart, discount],
  );
  const ready = Boolean(body.branchId && (body.session || body.food.length));
  const preview = useQuery({
    queryKey: ['pos-preview', JSON.stringify(body)],
    queryFn: () => api.post<Preview>('/api/v1/admin/pos/sale/preview', body),
    enabled: ready,
    retry: false,
    placeholderData: (p) => p,
  });
  // Pre-fill a single tender with the total, but never overwrite an amount the cashier typed.
  const total = preview.data?.total;
  const autoAmount = useRef('');
  useEffect(() => {
    if (!total || !payNow) return;
    setTenders((t) => {
      if (t.length !== 1 || (t[0]!.amount !== '' && t[0]!.amount !== autoAmount.current)) return t;
      autoAmount.current = total;
      return [{ ...t[0]!, amount: total }];
    });
  }, [total, payNow]);

  const sale = useMutation({
    mutationFn: () => api.post<{ target: BillTarget; change: string }>('/api/v1/admin/pos/sale', { ...body, payments: payNow || mode === 'food' ? tendersPayload(tenders) : [] }, { 'Idempotency-Key': saleKey }),
    onSuccess: (r) => {
      setResult(r.target);
      setChange(Number(r.change) > 0 ? r.change : null);
      setSaleKey(newKey());
      setCart({});
      setStationId(null);
      setCustomer(null);
      setPhone('');
      setName('');
      setDiscount({ type: 'PERCENT', value: '', reason: '' });
      setTenders([{ method: 'CASH', amount: '', reference: '', tendered: '' }]);
      autoAmount.current = '';
      setParams({});
      void qc.invalidateQueries({ queryKey: ['pos-options'] });
      void qc.invalidateQueries({ queryKey: ['pos-bills'] });
    },
  });

  if (options.isPending) return <Spinner />;
  if (options.error) return <Alert>{errText(options.error)}</Alert>;
  const o = options.data;
  const needsShift = (payNow || mode === 'food') && tenders.some((t) => t.method === 'CASH' && Number(t.amount) > 0) && !o.shift;

  return (
    <section aria-labelledby="pos-title" className="grid grid-cols-[minmax(0,1fr)] gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
      <div>
        <PageHeader
          title="Point of sale"
          description={`${o.branch.name}${o.shift ? ' · your drawer is open' : ''}`}
          actions={
            o.branches.length > 1 ? (
              <Select aria-label="Branch" value={o.branch.id} onChange={(e) => { setBranchId(e.target.value); setStationId(null); }}>
                {o.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </Select>
            ) : undefined
          }
        />
        {result && (
          <Card className="mb-6 space-y-3 border-emerald-400/40 p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-semibold text-emerald-300">{'bookingId' in result ? 'Session started' : 'Sale complete'}</h2>
              <Button size="sm" variant="ghost" onClick={() => setResult(null)}>New sale</Button>
            </div>
            {change && <Alert tone="info">Give back {rupees(change)} change.</Alert>}
            <BillPanel target={result} />
          </Card>
        )}
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); sale.mutate(); }} aria-label="New sale">
          <div className="inline-flex rounded-full border border-line p-1" role="radiogroup" aria-label="Sale type">
            {(['session', 'food'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} className={`flex items-center gap-2 rounded-full px-4 py-2 text-sm ${mode === m ? 'bg-white/10 text-ink' : 'text-muted'}`}>
                {m === 'session' ? <Gamepad2 className="h-4 w-4" aria-hidden /> : <UtensilsCrossed className="h-4 w-4" aria-hidden />} {m === 'session' ? 'Gaming session' : 'Food only'}
              </button>
            ))}
          </div>

          <Card className="space-y-3 p-5">
            <h2 className="font-semibold">Customer <span className="text-sm font-normal text-muted">(optional: needed for wallet, points and WhatsApp invoices)</span></h2>
            {customer ? (
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <Badge tone="brand">{customer.name ?? 'Customer'}</Badge>
                <span>{customer.phone}</span>
                <span className="text-muted">Wallet {rupees(customer.walletBalance)} · {customer.loyaltyPoints} points</span>
                <Button size="sm" variant="ghost" onClick={() => setCustomer(null)}>Change</Button>
              </div>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Mobile number" error={mobileHint(phone)}>{(ids) => <Input {...ids} {...MOBILE_INPUT} value={phone} onChange={(e) => setPhone(mobileDigits(e.target.value))} />}</Field>
                <Field label="Name (new customers)">{(ids) => <Input {...ids} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
                {search.data && search.data.length > 0 && (
                  <ul className="sm:col-span-2 space-y-1" aria-label="Matching customers">
                    {search.data.slice(0, 5).map((c) => (
                      <li key={c.id}>
                        <button type="button" className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm hover:bg-white/5" onClick={() => setCustomer(c)}>
                          <Search className="h-4 w-4 text-muted" aria-hidden /> {c.name ?? 'No name'} · {c.phone} <span className="ml-auto text-muted">{rupees(c.walletBalance)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {digits.length === 10 && search.data?.length === 0 && <p className="text-sm text-muted sm:col-span-2">New customer: an account is created for this number.</p>}
              </div>
            )}
          </Card>

          {mode === 'session' && (
            <Card className="space-y-4 p-5">
              <h2 className="font-semibold">Station</h2>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(10.5rem,1fr))] gap-2" role="radiogroup" aria-label="Station">
                {o.stations.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="radio"
                    aria-checked={stationId === s.id}
                    disabled={!s.available}
                    onClick={() => setStationId(s.id)}
                    className={`rounded-xl border p-3 text-left text-sm disabled:opacity-40 ${stationId === s.id ? 'border-violet-400 bg-violet-400/15' : 'border-line hover:bg-white/5'}`}
                  >
                    <span className="block font-semibold">{s.name}</span>
                    <span className="block text-xs text-muted">{CONSOLE_LABEL[s.consoleType] ?? s.consoleType} · {rupees(s.basePricePerHour)}/hr</span>
                    <span className={`block text-xs ${s.available ? 'text-lime-300' : 'text-muted'}`}>{s.available ? (s.freeMinutes >= o.rules.maxMinutes ? 'Free' : `Free for ${minutesLabel(s.freeMinutes)}`) : s.reason}</span>
                  </button>
                ))}
              </div>
              {station && (
                <>
                  <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Duration">
                    {DURATIONS.filter((d) => d >= o.rules.minMinutes).map((d) => (
                      <button key={d} type="button" role="radio" aria-checked={duration === d} disabled={d > maxMinutes} onClick={() => setDuration(d)} className={`rounded-full border px-4 py-2 text-sm disabled:opacity-30 ${duration === d ? 'border-violet-400 bg-violet-400/15' : 'border-line'}`}>{minutesLabel(d)}</button>
                    ))}
                    <Input aria-label="Custom minutes" className="w-28" type="number" step={15} min={o.rules.minMinutes} max={maxMinutes} value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
                  </div>
                  <PlayerPicker value={players} options={sizes} onChange={setPlayers} />
                </>
              )}
            </Card>
          )}

          <Card className="space-y-3 p-5">
            <h2 className="font-semibold">Food & drinks</h2>
            <FoodPicker menu={o.menu} cart={cart} onChange={setCart} />
          </Card>

          <Card className="space-y-3 p-5">
            <h2 className="font-semibold">Discount <span className="text-sm font-normal text-muted">{o.rules.canDiscountFreely ? '' : `(up to ${o.rules.staffDiscountLimitPercent}%)`}</span></h2>
            <div className="grid gap-2 sm:grid-cols-[8rem_8rem_minmax(0,1fr)]">
              <Field label="Type">{(ids) => <Select {...ids} value={discount.type} onChange={(e) => setDiscount({ ...discount, type: e.target.value })}><option value="PERCENT">Percent</option><option value="AMOUNT">Amount (₹)</option></Select>}</Field>
              <Field label="Value">{(ids) => <Input {...ids} inputMode="decimal" value={discount.value} onChange={(e) => setDiscount({ ...discount, value: e.target.value.replace(/[^\d.]/g, '') })} />}</Field>
              <Field label="Reason">{(ids) => <Input {...ids} value={discount.reason} onChange={(e) => setDiscount({ ...discount, reason: e.target.value })} placeholder="Required for a discount" />}</Field>
            </div>
          </Card>

          <Card className="space-y-4 p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 className="font-semibold">Payment</h2>
              {preview.data && (
                <p className="text-sm text-muted">
                  {mode === 'session' && station ? `${minutesLabel(duration)} gaming ${rupees(preview.data.session)}` : ''}
                  {Number(preview.data.foodTotal) > 0 ? ` · food ${rupees(preview.data.foodTotal)}` : ''}
                  {Number(preview.data.discount) > 0 ? ` · discount −${rupees(preview.data.discount)}` : ''}
                </p>
              )}
            </div>
            <p className="flex items-baseline justify-between"><span className="text-muted">Total</span><span className="font-stat text-4xl" aria-live="polite">{preview.data ? rupees(preview.data.total) : '—'}</span></p>
            {preview.error && <Alert tone="warning">{errText(preview.error)}</Alert>}
            {mode === 'session' && (
              <div className="flex gap-2" role="radiogroup" aria-label="When to pay">
                <button type="button" role="radio" aria-checked={payNow} onClick={() => setPayNow(true)} className={`rounded-full border px-4 py-2 text-sm ${payNow ? 'border-violet-400 bg-violet-400/15' : 'border-line'}`}>Pay now</button>
                <button type="button" role="radio" aria-checked={!payNow} onClick={() => setPayNow(false)} className={`rounded-full border px-4 py-2 text-sm ${!payNow ? 'border-violet-400 bg-violet-400/15' : 'border-line'}`}>Pay at the end</button>
              </div>
            )}
            {(payNow || mode === 'food') && preview.data && <TenderEditor due={preview.data.total} tenders={tenders} onChange={setTenders} allowWallet={Boolean(customer || digits.length === 10)} />}
            {needsShift && <Alert tone="warning">Open your shift in <Link className="underline" to="/cash">Cash & shifts</Link> before taking cash.</Alert>}
            {sale.error && <Alert>{errText(sale.error)}</Alert>}
            <Button type="submit" size="lg" className="w-full" disabled={!ready || !preview.data || sale.isPending || (mode === 'session' && !stationId)}>
              {sale.isPending ? 'Saving…' : mode === 'session' ? (payNow ? `Start session · collect ${rupees(tendersPayload(tenders).reduce((s, t) => s + Number(t.amount), 0))}` : 'Start session (pay later)') : `Complete sale`}
            </Button>
          </Card>
        </form>
      </div>

      <aside aria-labelledby="open-bills" className="space-y-3 xl:sticky xl:top-6 xl:self-start">
        <h2 id="open-bills" className="font-heading text-lg font-semibold">Open bills</h2>
        {bills.isPending && <Spinner />}
        {bills.data && !bills.data.bookings.length && !bills.data.orders.length && <p className="text-sm text-muted">Nothing open right now.</p>}
        <ul className="space-y-2">
          {bills.data?.bookings.map((b) => (
            <li key={b.id}>
              <button type="button" onClick={() => setOpenBill({ bookingId: b.id })} className="w-full rounded-xl border border-line p-3 text-left text-sm hover:bg-white/5">
                <span className="flex justify-between gap-2"><strong>{b.station.name}</strong><span className={Number(b.balanceDue) > 0 ? 'text-amber-300' : 'text-emerald-300'}>{Number(b.balanceDue) > 0 ? `${rupees(b.balanceDue)} due` : 'Paid'}</span></span>
                <span className="text-muted">{b.customerName ?? 'Walk-in'} · {b.status === 'IN_PROGRESS' && b.gameSession ? `till ${clock(b.gameSession.scheduledEndAt)}` : b.status === 'COMPLETED' ? 'finished' : b.status.toLowerCase().replace('_', ' ')}</span>
              </button>
            </li>
          ))}
          {bills.data?.orders.map((o2) => (
            <li key={o2.id}>
              <button type="button" onClick={() => setOpenBill({ orderId: o2.id })} className="w-full rounded-xl border border-line p-3 text-left text-sm hover:bg-white/5">
                <span className="flex justify-between gap-2"><strong>{o2.orderNumber}</strong><span className="text-amber-300">{rupees(o2.balanceDue)} due</span></span>
                <span className="text-muted">{o2.user?.name ?? 'Counter sale'} · {clock(o2.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </aside>
      <BillDialog target={openBill} onClose={() => { setOpenBill(null); setParams({}); }} />
    </section>
  );
}
