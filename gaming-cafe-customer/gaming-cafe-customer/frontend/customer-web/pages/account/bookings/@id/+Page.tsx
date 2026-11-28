import { useCallback, useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { usePageContext } from 'vike-react/usePageContext';
import { addMoney, compareMoney, subtractMoney } from '@gcs/shared';
import { Alert, Button, Modal } from '@gcs/ui';
import { api, ApiClientError } from '../../../../src/services/api.js';
import { AccountShell, Loading, useCustomer } from '../../../../src/account/AccountShell.js';
import { STATUS_LABEL, statusTone, type BookingDetail, type CheckoutOptions } from '../../../../src/account/types.js';
import { Meta } from '../../../../src/components/Meta.js';
import { consoleLabel, durationLabel, fmtDate, fmtDateTime, fmtTime, inr, telLink } from '../../../../src/lib/format.js';
import { mmss, useCountdown } from '../../../../src/lib/useCountdown.js';
import type { Data } from './+data.js';

const errText = (e: unknown) => (e instanceof ApiClientError ? e.message : 'Something went wrong');
const PAY_LABEL: Record<string, string> = { RAZORPAY: 'Online', WALLET: 'Wallet', MANUAL: 'At the cafe' };

export default function Page() {
  const { site } = useData<Data>();
  const { routeParams } = usePageContext();
  const profile = useCustomer();
  const [b, setB] = useState<BookingDetail | null>(null);
  const [opts, setOpts] = useState<CheckoutOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'cancel' | 'extend' | 'food' | null>(null);
  const tz = site.tenant.timezone;
  const id = routeParams.id!;

  const load = useCallback(() => api.get<BookingDetail>(`/api/v1/me/bookings/${id}`).then(setB, (e) => setError(errText(e))), [id]);
  useEffect(() => {
    if (!profile) return;
    void load();
    void api.get<CheckoutOptions>('/api/v1/me/checkout-options').then(setOpts, () => undefined);
    if (new URLSearchParams(window.location.search).get('confirmed')) setNotice('Booking confirmed. Show this code at the counter when you arrive.');
  }, [profile, load]);

  // While the customer is at the cafe, keep the page current (session time, food status, payments).
  const atCafe = b?.status === 'IN_PROGRESS' || b?.status === 'CHECKED_IN';
  useEffect(() => {
    if (!atCafe) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 30_000);
    return () => clearInterval(t);
  }, [atCafe, load]);

  const left = useCountdown(b && (b.status === 'HELD' || b.status === 'PENDING_PAYMENT') ? b.holdExpiresAt : null);
  if (!profile || (!b && !error)) return <Loading />;
  if (!b) return <AccountShell title="Booking"><Alert>{error}</Alert></AccountShell>;

  const holding = b.status === 'HELD' || b.status === 'PENDING_PAYMENT';
  const active = b.status === 'CONFIRMED' || b.status === 'CHECKED_IN' || b.status === 'IN_PROGRESS';
  const due = compareMoney(b.balanceDue, '0.00') > 0;
  const canExtend = Boolean(opts?.extensions.allowed && active && new Date(b.endAt) > new Date());
  const call = telLink(b.branch.phone);

  return (
    <AccountShell title={b.station.name} wide>
      <Meta title={`Booking ${b.bookingNumber}`} noindex />
      <div className="-mt-4 flex flex-wrap items-center gap-3">
        <span className={`rounded-full px-3 py-1 text-sm font-semibold ${statusTone(b.status)}`}>{STATUS_LABEL[b.status]}</span>
        <span className="text-sm text-muted">{b.bookingNumber}</span>
      </div>
      {notice && <Alert tone="success" className="mt-6">{notice}</Alert>}
      {error && <Alert className="mt-6">{error}</Alert>}

      <div className="mt-8 grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        <div className="space-y-6">
          {b.session && b.session.status !== 'ENDED' && <PlayingNow s={b.session} tz={tz} canOrder={b.canOrderFood} onOrder={() => setDialog('food')} />}
          <section className="rounded-[1.75rem] border border-line bg-card p-6">
            <p className="text-2xl font-semibold">{fmtDateTime(b.startAt, tz)} to {fmtTime(b.endAt, tz)}</p>
            <p className="mt-1 text-muted">
              {durationLabel(b.durationMinutes)}, {b.players} player{b.players > 1 ? 's' : ''}, {consoleLabel(b.station.consoleType)}
            </p>
            <p className="mt-4 text-sm">
              {b.branch.name}, {b.branch.addressLine1}, {b.branch.city}
              {b.branch.googleMapsUrl && <> · <a className="text-brand-2 underline" href={b.branch.googleMapsUrl} target="_blank" rel="noopener">Directions</a></>}
            </p>
            {b.cancelReason && b.status === 'CANCELLED' && <p className="mt-4 text-sm text-muted">Cancelled: {b.cancelReason}</p>}
            <div className="mt-6 flex flex-wrap gap-3">
              {holding && (
                <a href={`/checkout?booking=${b.id}`} className="rounded-xl bg-brand-action px-5 py-3 font-semibold text-on-brand">
                  Pay {inr(b.balanceDue)}{left !== null ? ` (${mmss(left)} left)` : ''}
                </a>
              )}
              {active && due && opts && (opts.online || compareMoney(opts.wallet.balance, b.balanceDue) >= 0) && (
                <a href={`/checkout?booking=${b.id}`} className="rounded-xl bg-brand-action px-5 py-3 font-semibold text-on-brand">Pay balance {inr(b.balanceDue)}</a>
              )}
              {canExtend && <Button variant="glass" onClick={() => setDialog('extend')}>Extend session</Button>}
              {b.cancellation.allowed && <Button variant="ghost" onClick={() => setDialog('cancel')}>{holding ? 'Release slot' : 'Cancel booking'}</Button>}
              {!b.cancellation.allowed && active && call && <a href={call} className="rounded-xl border border-line px-5 py-3 text-sm hover:border-brand-2">Call the cafe to change</a>}
            </div>
          </section>

          <section aria-labelledby="bill-title" className="rounded-[1.75rem] border border-line bg-card p-6">
            <h2 id="bill-title" className="text-lg font-semibold">Bill</h2>
            <dl className="mt-4 space-y-2 text-sm">
              {b.breakdown.session?.segments.map((s, i) => (
                <div key={i} className="flex justify-between gap-4"><dt className="text-muted">{durationLabel(s.minutes)} at {inr(s.hourlyRate)}/hr{s.ruleName !== 'Base price' ? `, ${s.ruleName}` : ''}</dt><dd>{inr(s.amount)}</dd></div>
              ))}
              {b.breakdown.extensions.map((e, i) => (
                <div key={`e${i}`} className="flex justify-between gap-4"><dt className="text-muted">Extension, {durationLabel(e.minutes)}</dt><dd>{inr(e.amount)}</dd></div>
              ))}
              {b.breakdown.overtime && compareMoney(b.breakdown.overtime.amount, '0.00') > 0 && (
                <div className="flex justify-between gap-4"><dt className="text-muted">Overtime, {durationLabel(b.breakdown.overtime.minutes)}</dt><dd>{inr(b.breakdown.overtime.amount)}</dd></div>
              )}
              {b.orders.filter((o) => o.status !== 'CANCELLED').flatMap((o) => o.orderItems.map((f, i) => (
                <div key={`${o.orderNumber}-${i}`} className="flex justify-between gap-4"><dt className="text-muted">{f.quantity} × {f.nameSnapshot}</dt><dd>{inr(f.lineTotal)}</dd></div>
              )))}
              {compareMoney(b.discountTotal, addMoney(b.membershipDiscount, b.couponDiscount, b.loyaltyDiscount)) > 0 && <div className="flex justify-between text-brand-3"><dt>Discount at the cafe</dt><dd>−{inr(subtractMoney(b.discountTotal, addMoney(b.membershipDiscount, b.couponDiscount, b.loyaltyDiscount)))}</dd></div>}
              {compareMoney(b.membershipDiscount, '0.00') > 0 && <div className="flex justify-between text-brand-3"><dt>Membership discount</dt><dd>−{inr(b.membershipDiscount)}</dd></div>}
              {compareMoney(b.couponDiscount, '0.00') > 0 && <div className="flex justify-between text-brand-3"><dt>Coupon {b.coupon?.code}</dt><dd>−{inr(b.couponDiscount)}</dd></div>}
              {b.loyaltyPointsRedeemed > 0 && <div className="flex justify-between text-brand-3"><dt>{b.loyaltyPointsRedeemed} points</dt><dd>−{inr(b.loyaltyDiscount)}</dd></div>}
              <div className="flex justify-between border-t border-line pt-3 text-base font-semibold"><dt>Total</dt><dd>{inr(b.total)}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Paid</dt><dd>{inr(b.amountPaid)}</dd></div>
              {compareMoney(b.amountRefunded, '0.00') > 0 && <div className="flex justify-between"><dt className="text-muted">Refunded</dt><dd>{inr(b.amountRefunded)}</dd></div>}
              {due && <div className="flex justify-between font-semibold"><dt>{holding ? 'To pay now' : 'Balance (pay at the cafe or online)'}</dt><dd>{inr(b.balanceDue)}</dd></div>}
            </dl>
          </section>

          {(b.payments.some((p) => p.status !== 'CREATED') || b.refunds.length > 0) && (
            <section aria-labelledby="pay-title" className="rounded-[1.75rem] border border-line bg-card p-6">
              <h2 id="pay-title" className="text-lg font-semibold">Payments & refunds</h2>
              <ul className="mt-4 divide-y divide-line/60 text-sm">
                {b.payments.filter((p) => p.status !== 'CREATED').map((p) => (
                  <li key={p.id} className="flex justify-between gap-4 py-3">
                    <span>{PAY_LABEL[p.provider] ?? p.provider} payment<span className="block text-xs text-muted">{fmtDate(p.capturedAt ?? p.createdAt, tz, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}, {p.status.toLowerCase().replace('_', ' ')}</span></span>
                    <span className="font-stat text-lg">{inr(p.amount)}</span>
                  </li>
                ))}
                {b.refunds.map((r) => (
                  <li key={r.id} className="flex justify-between gap-4 py-3">
                    <span>Refund<span className="block text-xs text-muted">{r.status === 'PROCESSED' ? 'Processed' : r.status === 'PENDING' ? 'In progress (5–7 working days to your bank)' : 'Failed; the cafe will contact you'}</span></span>
                    <span className="font-stat text-lg text-brand-3">{inr(r.amount)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {b.orders.some((o) => o.status !== 'CANCELLED' && o.status !== 'PENDING') && (
            <section aria-labelledby="food-title" className="rounded-[1.75rem] border border-line bg-card p-6">
              <h2 id="food-title" className="text-lg font-semibold">Food & drinks</h2>
              <ul className="mt-4 divide-y divide-line/60 text-sm">
                {b.orders.filter((o) => o.status !== 'PENDING').map((o) => (
                  <li key={o.orderNumber} className="flex justify-between gap-4 py-3">
                    <span>{o.orderItems.map((i) => `${i.quantity} × ${i.nameSnapshot}`).join(', ')}<span className="block text-xs text-muted">{fmtTime(o.createdAt, tz)}</span></span>
                    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${o.status === 'READY' ? 'bg-brand-3/20 text-brand-3' : o.status === 'CANCELLED' ? 'bg-white/10 text-muted' : 'bg-white/10'}`}>{ORDER_LABEL[o.status] ?? o.status}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {b.invoices.length > 0 && (
            <section aria-labelledby="invoice-title" className="rounded-[1.75rem] border border-line bg-card p-6">
              <h2 id="invoice-title" className="text-lg font-semibold">Invoice</h2>
              <ul className="mt-3 space-y-2 text-sm">
                {b.invoices.map((i) => (
                  <li key={i.invoiceNumber}><a className="text-brand-2 underline underline-offset-4" href={i.url} target="_blank" rel="noopener">Download {i.invoiceNumber} (PDF, {inr(i.total)})</a></li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <aside className="lg:sticky lg:top-24">
          {b.qrSvg ? (
            <section aria-labelledby="qr-title" className="rounded-[1.75rem] border border-line bg-card p-6 text-center">
              <h2 id="qr-title" className="text-lg font-semibold">Check-in code</h2>
              <div className="mx-auto mt-4 w-56 rounded-2xl bg-white p-3" role="img" aria-label={`Check-in QR code for ${b.bookingNumber}`} dangerouslySetInnerHTML={{ __html: b.qrSvg }} />
              <p className="mt-3 text-sm text-muted">Show this at the counter. It also arrives on WhatsApp.</p>
            </section>
          ) : (
            <section className="rounded-[1.75rem] border border-dashed border-line p-6 text-sm text-muted">
              {holding ? 'Your check-in code appears once the booking is confirmed.' : b.status === 'IN_PROGRESS' ? 'You are checked in. Enjoy your game!' : b.status === 'COMPLETED' ? 'Thanks for playing. Your invoice is above once the bill is settled.' : 'No check-in code for this booking.'}
            </section>
          )}
        </aside>
      </div>

      <Modal open={dialog === 'cancel'} onClose={() => setDialog(null)} title={holding ? 'Release this slot?' : 'Cancel this booking?'}>
        <CancelDialog b={b} onDone={(msg) => { setDialog(null); setNotice(msg); void load(); }} />
      </Modal>
      <Modal open={dialog === 'food'} onClose={() => setDialog(null)} title="Order to your station">
        {dialog === 'food' && <FoodDialog bookingId={b.id} onDone={(msg) => { setDialog(null); setNotice(msg); void load(); }} />}
      </Modal>
      <Modal open={dialog === 'extend'} onClose={() => setDialog(null)} title="Extend your session">
        {opts && <ExtendDialog b={b} opts={opts} tz={tz} onDone={(msg) => { setDialog(null); setNotice(msg); void load(); }} />}
      </Modal>
    </AccountShell>
  );
}

function CancelDialog({ b, onDone }: { b: BookingDetail; onDone: (msg: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const paid = compareMoney(b.netPaid, '0.00') > 0;
  const c = b.cancellation;
  return (
    <div className="space-y-4">
      {paid ? (
        <p>
          {c.percent > 0 ? (
            <>You will get <strong>{inr(c.refund)}</strong> back ({c.percent}% of what you paid), to your original payment method.</>
          ) : (
            <>It is less than {durationLabel(c.cutoffMinutes)} before your session, so <strong>no refund</strong> applies under the cafe's policy.</>
          )}
        </p>
      ) : (
        <p>The slot will be released for others. Nothing has been charged.</p>
      )}
      {error && <Alert>{error}</Alert>}
      <Button
        className="w-full"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            const r = await api.post<{ refunded: string }>(`/api/v1/me/bookings/${b.id}/cancel`, {});
            onDone(compareMoney(r.refunded, '0.00') > 0 ? `Booking cancelled. Refund of ${inr(r.refunded)} initiated.` : 'Booking cancelled.');
          } catch (e) {
            setError(errText(e));
            setBusy(false);
          }
        }}
      >
        {busy ? 'Cancelling…' : 'Yes, cancel'}
      </Button>
    </div>
  );
}

function ExtendDialog({ b, opts, tz, onDone }: { b: BookingDetail; opts: CheckoutOptions; tz: string; onDone: (msg: string) => void }) {
  const already = b.breakdown.extensions.reduce((s, e) => s + e.minutes, 0);
  const choices: number[] = [];
  for (let m = opts.extensions.stepMinutes; m + already <= opts.extensions.maxMinutes && m <= 180; m += opts.extensions.stepMinutes) choices.push(m);
  const [minutes, setMinutes] = useState(choices[0] ?? 0);
  const [preview, setPreview] = useState<{ available: boolean; endAt: string; extraAmount: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!minutes) return;
    setPreview(null);
    setError(null);
    api.post<{ available: boolean; endAt: string; extraAmount: string }>(`/api/v1/me/bookings/${b.id}/extend`, { minutes, preview: true }).then(setPreview, (e) => setError(errText(e)));
  }, [minutes, b.id]);

  if (!choices.length) return <p>You have used the maximum extension for this booking.</p>;
  return (
    <div className="space-y-5">
      <div role="radiogroup" aria-label="Extra time" className="flex flex-wrap gap-2">
        {choices.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={minutes === m} onClick={() => setMinutes(m)} className={`rounded-full border px-4 py-2 text-sm ${minutes === m ? 'border-brand-2 bg-brand-2/10' : 'border-line text-muted'}`}>
            +{durationLabel(m)}
          </button>
        ))}
      </div>
      {preview && (
        <p role="status">
          {preview.available ? (
            <>Play until <strong>{fmtTime(preview.endAt, tz)}</strong> for <strong className="font-stat text-xl">{inr(preview.extraAmount)}</strong> more.</>
          ) : (
            <>The station is booked right after your session, so it cannot be extended that long.</>
          )}
        </p>
      )}
      {error && <Alert>{error}</Alert>}
      <Button
        className="w-full"
        disabled={busy || !preview?.available}
        onClick={async () => {
          setBusy(true);
          try {
            const r = await api.post<{ balanceDue: string; endAt: string }>(`/api/v1/me/bookings/${b.id}/extend`, { minutes });
            onDone(`Extended until ${fmtTime(r.endAt, tz)}. Balance due: ${inr(r.balanceDue)}.`);
          } catch (e) {
            setError(errText(e));
            setBusy(false);
          }
        }}
      >
        {busy ? 'Extending…' : 'Extend'}
      </Button>
    </div>
  );
}

const ORDER_LABEL: Record<string, string> = { CONFIRMED: 'Sent to the kitchen', PREPARING: 'Being prepared', READY: 'Ready', SERVED: 'Served', CANCELLED: 'Cancelled' };

/** Time left at the station, ticking against the server clock; paused sessions show the frozen time. */
function PlayingNow({ s, tz, canOrder, onOrder }: { s: NonNullable<BookingDetail['session']>; tz: string; canOrder: boolean; onOrder: () => void }) {
  const [offset] = useState(() => Date.parse(s.serverTime) - Date.now());
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now() + offset);
    const t = setInterval(() => setNow(Date.now() + offset), 1000);
    return () => clearInterval(t);
  }, [offset]);
  const at = s.status === 'PAUSED' && s.pausedAt ? Date.parse(s.pausedAt) : (now ?? Date.parse(s.serverTime));
  const secs = Math.floor((Date.parse(s.scheduledEndAt) - at) / 1000);
  const over = secs < 0;
  const abs = Math.abs(secs);
  const text = `${abs >= 3600 ? `${Math.floor(abs / 3600)}:${String(Math.floor((abs % 3600) / 60)).padStart(2, '0')}` : Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
  return (
    <section aria-labelledby="playing-title" className="rounded-[1.75rem] border border-brand/50 bg-card p-6">
      <h2 id="playing-title" className="text-lg font-semibold">{s.status === 'PAUSED' ? 'Paused' : over ? 'Over time' : 'Playing now'}</h2>
      <p className={`mt-2 font-stat text-6xl leading-none tabular-nums ${over ? 'text-danger' : ''}`} role="timer" aria-label={over ? 'Time over' : 'Time left'}>{over ? '+' : ''}{text}</p>
      <p className="mt-2 text-sm text-muted">Started {fmtTime(s.startedAt, tz)} · ends {fmtTime(s.scheduledEndAt, tz)}{over ? '. Overtime is added to your bill.' : ''}</p>
      {canOrder && <Button className="mt-4" onClick={onOrder}>Order food to your station</Button>}
    </section>
  );
}

interface MenuCategory { id: string; name: string; menuItems: Array<{ id: string; name: string; price: string; isVeg: boolean; isAvailable: boolean }> }

/** Food and drinks during a running session: added to the bill, paid at the counter. */
function FoodDialog({ bookingId, onDone }: { bookingId: string; onDone: (msg: string) => void }) {
  const [menu, setMenu] = useState<MenuCategory[] | null>(null);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.get<MenuCategory[]>('/api/v1/public/menu').then(setMenu, (e) => setError(errText(e)));
  }, []);
  const items = menu?.flatMap((c) => c.menuItems.filter((i) => i.isAvailable)) ?? [];
  const total = items.reduce((s, i) => s + Number(i.price) * (cart[i.id] ?? 0), 0);
  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(`/api/v1/me/bookings/${bookingId}/food`, { food: Object.entries(cart).filter(([, n]) => n > 0).map(([menuItemId, quantity]) => ({ menuItemId, quantity })) });
      onDone('Order sent to the kitchen. It is added to your bill.');
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  if (!menu && !error) return <Loading />;
  return (
    <div className="space-y-4">
      {error && <Alert>{error}</Alert>}
      {!items.length ? <p className="text-sm text-muted">Nothing is available right now.</p> : (
        <ul className="max-h-[50vh] divide-y divide-line/60 overflow-y-auto">
          {items.map((i) => {
            const n = cart[i.id] ?? 0;
            return (
              <li key={i.id} className="flex items-center gap-3 py-2.5">
                <span className="min-w-0 flex-1"><span className="block truncate">{i.name}</span><span className="text-sm text-muted">{inr(i.price)}</span></span>
                <button type="button" className="h-10 w-10 rounded-xl border border-line disabled:opacity-40" disabled={!n} onClick={() => setCart({ ...cart, [i.id]: n - 1 })} aria-label={`One less ${i.name}`}>−</button>
                <span className="w-6 text-center font-stat text-lg" aria-live="polite">{n}</span>
                <button type="button" className="h-10 w-10 rounded-xl border border-line disabled:opacity-40" disabled={n >= 20} onClick={() => setCart({ ...cart, [i.id]: n + 1 })} aria-label={`One more ${i.name}`}>+</button>
              </li>
            );
          })}
        </ul>
      )}
      <Button className="w-full" disabled={busy || total <= 0} onClick={() => void submit()}>{busy ? 'Sending…' : `Order for ${inr(total.toFixed(2))} (pay at the counter)`}</Button>
    </div>
  );
}
