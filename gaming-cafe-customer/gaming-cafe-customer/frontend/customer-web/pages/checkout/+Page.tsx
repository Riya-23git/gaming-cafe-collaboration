import { useCallback, useEffect, useRef, useState } from 'react';
import { useData } from 'vike-react/useData';
import { navigate } from 'vike/client/router';
import { compareMoney, subtractMoney } from '@gcs/shared';
import { Alert, Spinner } from '@gcs/ui';
import { api, ApiClientError } from '../../src/services/api.js';
import { Loading, useCustomer } from '../../src/account/AccountShell.js';
import type { BookingDetail, CheckoutOptions, QuoteResponse } from '../../src/account/types.js';
import { Meta } from '../../src/components/Meta.js';
import { consoleLabel, durationLabel, fmtDateTime, fmtTime, inr } from '../../src/lib/format.js';
import { newIdempotencyKey, openCheckout, type OnlineCheckout } from '../../src/services/razorpay.js';
import { mmss, useCountdown } from '../../src/lib/useCountdown.js';
import type { Data } from './+data.js';
import { clearCart, readCart, writeCart } from '../../src/lib/food-cart.js';

type Phase = { kind: 'review' } | { kind: 'pay'; bookingIds: string[] } | { kind: 'confirming'; bookingId: string; multi?: boolean };
const errText = (e: unknown) => (e instanceof ApiClientError ? e.message : e instanceof Error ? e.message : 'Something went wrong');

/**
 * Checkout: review (live server quote with food, coupon and points) → reserve (slot held for N minutes) →
 * pay (Razorpay or wallet) → the API verifies with Razorpay and confirms. The browser never decides a price
 * or a payment status; it only displays what the API returns.
 */
export default function Page() {
  const d = useData<Data>();
  const profile = useCustomer();
  const tz = d.site.tenant.timezone;
  const [opts, setOpts] = useState<CheckoutOptions | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'review' });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!profile) return;
    void api.get<CheckoutOptions>('/api/v1/me/checkout-options').then(setOpts, (e) => setError(errText(e)));
    const resume = new URLSearchParams(window.location.search).get('booking');
    if (resume) setPhase({ kind: 'pay', bookingIds: [resume] });
  }, [profile]);

  if (!profile || !opts) return <Loading label="Loading checkout" />;
  return (
    <main id="main" className="co mx-auto max-w-6xl px-5 pb-24 pt-24 md:px-8 md:pt-28">
      <Meta title="Checkout" noindex />
      <Progress phase={phase.kind} noPay={opts.advancePercent === 0} />
      {error && <Alert className="mt-6">{error}</Alert>}
      {phase.kind === 'review' && <Review data={d} opts={opts} onReserved={(ids, status) => (status === 'CONFIRMED' && ids.length === 1 ? void navigate(`/account/bookings/${ids[0]}?confirmed=1`) : setPhase({ kind: 'pay', bookingIds: ids }))} />}
      {phase.kind === 'pay' && <MultiPay bookingIds={phase.bookingIds} opts={opts} tz={tz} brand={d.site.branding?.primaryColor ?? '#8B5CF6'} onDone={(last) => setPhase({ kind: 'confirming', bookingId: last, multi: phase.bookingIds.length > 1 })} />}
      {phase.kind === 'confirming' && <Confirming bookingId={phase.bookingId} multi={phase.multi} />}
    </main>
  );
}

/** Review → Pay → Confirmed; without an advance (pay at the cafe) there is no Pay stage. */
function Progress({ phase, noPay }: { phase: Phase['kind']; noPay: boolean }) {
  const steps = noPay ? ['Review', 'Confirmed'] : ['Review', 'Pay', 'Confirmed'];
  const idx = phase === 'review' ? 0 : phase === 'pay' && !noPay ? 1 : steps.length - 1;
  return (
    <ol className="co-steps flex items-center gap-3 text-sm" aria-label="Checkout progress">
      {steps.map((s, i) => (
        <li key={s} className="flex items-center gap-3" aria-current={i === idx ? 'step' : undefined}>
          <span className={`grid h-7 w-7 place-items-center rounded-full font-stat text-sm font-bold transition-colors ${i < idx ? 'bg-brand-3 text-black' : i === idx ? 'bg-brand-action text-on-brand' : 'border border-line text-muted'}`}>{i < idx ? '✓' : i + 1}</span>
          <span className={`co-step-label ${i === idx ? 'text-ink' : 'text-muted'}`}><small>Stage {i + 1}</small>{s}</span>
          {i < steps.length - 1 && <span aria-hidden className={`h-px w-8 md:w-16 ${i < idx ? 'bg-brand-3' : 'bg-line'}`} />}
        </li>
      ))}
    </ol>
  );
}

function Review({ data, opts, onReserved }: { data: Data; opts: CheckoutOptions; onReserved: (ids: string[], status: string) => void }) {
  const tz = data.site.tenant.timezone;
  // Food picked on the menu page (food cart) is pre-filled here and kept in sync.
  const [food, setFood] = useState<Record<string, number>>({});
  useEffect(() => {
    const ids = new Set(data.menu.flatMap((c) => c.menuItems.filter((i) => i.isAvailable).map((i) => i.id)));
    const fromCart = Object.fromEntries(Object.entries(readCart()).filter(([id]) => ids.has(id)));
    if (Object.keys(fromCart).length) setFood(fromCart);
  }, [data.menu]);
  const [couponInput, setCouponInput] = useState('');
  const [coupon, setCoupon] = useState<string | undefined>();
  const [usePoints, setUsePoints] = useState(false);
  const [useHours, setUseHours] = useState(false);
  const [quote, setQuote] = useState<QuoteResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reserving, setReserving] = useState(false);
  const [booked, setBooked] = useState<{ number: string; open: boolean } | null>(null);
  // Extra sessions on the same setup (multi-slot booking): priced as plain sessions; offers go on the first one.
  const extra = data.extra;
  const [extraQuotes, setExtraQuotes] = useState<QuoteResponse[] | null>(extra.length ? null : []);
  const slotsParam = extra.map((w) => `${w.startMinute}-${w.durationMinutes}`).join(',');
  // The setup was booked by someone else meanwhile: the server names the setups still free for this exact time.
  const [alternatives, setAlternatives] = useState<Array<{ id: string; name: string }> | null>(null);
  const seq = useRef(0);

  const body = useCallback(
    () => ({ ...data.slot, ...(coupon ? { couponCode: coupon } : {}), redeemPoints: usePoints ? opts.loyalty.balance : 0, useMembershipHours: useHours, food: Object.entries(food).filter(([, q]) => q > 0).map(([menuItemId, quantity]) => ({ menuItemId, quantity })) }),
    [data.slot, coupon, usePoints, useHours, food, opts.loyalty.balance],
  );

  useEffect(() => {
    const n = ++seq.current;
    setLoading(true);
    const t = setTimeout(() => {
      Promise.all([
        api.post<QuoteResponse>('/api/v1/me/bookings/quote', body()),
        ...extra.map((w) => api.post<QuoteResponse>('/api/v1/me/bookings/quote', { stationId: data.slot.stationId, date: data.slot.date, players: data.slot.players, startMinute: w.startMinute, durationMinutes: w.durationMinutes })),
      ]).then(
        ([q, ...rest]) => {
          if (n !== seq.current) return;
          setQuote(q!);
          setExtraQuotes(rest);
          setError(null);
          setLoading(false);
        },
        (e) => {
          if (n !== seq.current) return;
          setError(errText(e));
          setLoading(false);
        },
      );
    }, 250);
    return () => clearTimeout(t);
  }, [body, extra, data.slot.stationId, data.slot.date, data.slot.players]);

  const reserve = async () => {
    setReserving(true);
    setError(null);
    try {
      if (extra.length) {
        // Every session held together (all or nothing on the server).
        const r = await api.post<{ bookings: Array<{ id: string; status: string; bookingNumber: string }> }>('/api/v1/me/bookings/batch', { ...body(), extraWindows: extra });
        clearCart();
        const list = r.bookings;
        if (list.every((b) => b.status === 'CONFIRMED')) {
          setBooked({ number: list.map((b) => b.bookingNumber).join(', '), open: true });
          setReserving(false);
          return;
        }
        onReserved(list.filter((b) => b.status !== 'CONFIRMED').map((b) => b.id), 'HELD');
        return;
      }
      const r = await api.post<{ id: string; status: string; bookingNumber: string }>('/api/v1/me/bookings', body());
      clearCart(); // the food is now part of this booking
      // Confirmed at once (no advance to pay): stay on this page and show a "booking confirmed" message.
      if (r.status === 'CONFIRMED') {
        setBooked({ number: r.bookingNumber, open: true });
        setReserving(false);
        return;
      }
      onReserved([r.id], r.status);
    } catch (e) {
      setError(errText(e));
      const alts = e instanceof ApiClientError && e.status === 409 ? (e.details as Array<{ alternatives?: Array<{ id: string; name: string }> }> | undefined)?.[0]?.alternatives : undefined;
      setAlternatives(alts ?? null);
      setReserving(false);
    }
  };
  const switchSetup = (id: string) => {
    setAlternatives(null);
    setError(null);
    void navigate(`/checkout?${new URLSearchParams({ stationId: id, date: data.slot.date, startMinute: String(data.slot.startMinute), durationMinutes: String(data.slot.durationMinutes), players: String(data.slot.players), ...(slotsParam ? { slots: slotsParam } : {}) })}`);
  };

  if ((!quote || !extraQuotes) && loading) return <Loading label="Calculating your price" />;
  if (!quote || !extraQuotes) {
    return (
      <div className="mt-10 max-w-xl">
        <Alert>{error ?? 'This slot cannot be booked.'}</Alert>
        <a href="/book" className="mt-6 inline-block text-brand-2 underline">Pick another time</a>
      </div>
    );
  }

  // All sessions together: grand total and the advance due now.
  const sum = (pick: (q: QuoteResponse) => string) => [quote, ...extraQuotes].reduce((n, q) => n + Number(pick(q)), 0).toFixed(2);
  const grandTotal = sum((q) => q.total);
  const grandAdvance = sum((q) => q.advanceRequired);
  const sessions = [quote, ...extraQuotes].sort((a, b) => a.startAt.localeCompare(b.startAt));
  const blocked = Boolean(booked) || reserving || loading || quote.coupon.status === 'INVALID';
  const many = extraQuotes.length > 0;
  const cta = booked ? `Booked · ${booked.number}` : reserving ? (many ? 'Holding your slots…' : 'Holding your slot…') : compareMoney(grandAdvance, '0.00') === 0 ? (many ? `Confirm ${sessions.length} bookings` : 'Confirm booking') : `Hold ${many ? 'slots' : 'slot'} and pay ${inr(grandAdvance)}`;
  const qty = (id: string) => food[id] ?? 0;
  const setQty = (id: string, n: number) => setFood((f) => {
    const next = { ...f, [id]: Math.max(0, Math.min(20, n)) };
    writeCart(next);
    return next;
  });

  return (
    <div className="mt-10 grid grid-cols-[minmax(0,1fr)] gap-10 pb-24 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start lg:pb-0">
      {/* Phones: the live total and the action stay in reach while scrolling. */}
      <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-4 border-t border-line bg-bg/95 px-5 py-3 backdrop-blur-xl lg:hidden">
        <div className="min-w-0">
          <p className="text-xs text-muted">Total</p>
          <p key={grandTotal} className="price-flash font-stat text-2xl font-bold leading-none">{inr(grandTotal)}</p>
        </div>
        <button type="button" onClick={reserve} disabled={blocked} className="co-cta ml-auto rounded-xl bg-brand-action px-5 py-3 text-sm font-semibold text-on-brand disabled:opacity-60">
          ▶ {cta}
        </button>
      </div>
      <div className="space-y-6">
        <section aria-labelledby="sess-title" className="co-mission rounded-[1.75rem] border border-line bg-card p-6">
          <p className="co-kicker">● Mission briefing</p>
          <p className="co-console text-sm text-brand-2">{consoleLabel(quote.consoleType)}</p>
          {/* No game name / clip here: just the session (the station is assigned for the chosen time). */}
          <h1 id="sess-title" className="mt-1 text-3xl font-bold">{many ? `Your ${sessions.length} gaming sessions` : 'Your gaming session'}</h1>
          {sessions.map((q) => (
            <p key={q.startAt} className="mt-3 text-lg">
              {fmtDateTime(q.startAt, tz)} to {fmtTime(q.endAt, tz)}
              {many && <span className="ml-2 text-sm text-muted">({durationLabel(q.durationMinutes)} · {inr(q.total)})</span>}
            </p>
          ))}
          <p className="text-muted">
            {many ? `${durationLabel(sessions.reduce((n, q) => n + q.durationMinutes, 0))} in all` : durationLabel(quote.durationMinutes)}, {quote.players} player{quote.players > 1 ? 's' : ''}
          </p>
          <a href={`/book?${new URLSearchParams({ setup: data.slot.stationId, date: data.slot.date, players: String(data.slot.players) })}`} className="mt-4 inline-block text-sm text-brand-2 hover:underline">
            Change time
          </a>
          {/* Amount on the right of the briefing: game, food (when added) and the live total from the server quote. */}
          <div className="co-amt" aria-live="polite">
            <p className="co-amt-row"><span>Game</span><strong>{inr(quote.sessionSubtotal)}</strong></p>
            {compareMoney(quote.foodSubtotal, '0.00') > 0 && <p className="co-amt-row"><span>Food</span><strong>{inr(quote.foodSubtotal)}</strong></p>}
            {many && <p className="co-amt-row"><span>Other sessions ({extraQuotes.length})</span><strong>{inr(sum((q) => (q === quote ? '0' : q.total)))}</strong></p>}
            <p className="co-amt-total"><span>Total</span><strong key={grandTotal} className="price-flash">{inr(grandTotal)}</strong></p>
          </div>
        </section>

        {data.menu.length > 0 && (
          <section aria-labelledby="food-title" className="co-card co-tone-cyan rounded-[1.75rem] border border-line bg-card p-6">
            <h2 id="food-title" className="co-h text-xl font-semibold"><span aria-hidden>🍿</span>Add food & drinks</h2>
            <p className="mt-1 text-sm text-muted">Served at your station.</p>
            {/* Only the picked items: name, quantity (− / +) and line price; the menu link sits at the end. */}
            {data.menu.flatMap((c) => c.menuItems).some((i) => qty(i.id) > 0) ? (
              <ul className="co-picks mt-4 divide-y divide-line/60">
                {data.menu.flatMap((c) => c.menuItems).filter((i) => qty(i.id) > 0).map((i) => (
                  <li key={i.id} className="flex items-center justify-between gap-4 py-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium">{i.name}</p>
                      <p className="text-sm text-muted">{inr(i.price)} each</p>
                    </div>
                    <div className="flex items-center gap-4">
                      <div className="flex items-center gap-2" role="group" aria-label={`Quantity of ${i.name}`}>
                        <button type="button" className="grid h-9 w-9 place-items-center rounded-full border border-line" onClick={() => setQty(i.id, qty(i.id) - 1)} aria-label={`Remove one ${i.name}`}>−</button>
                        <span className="w-6 text-center font-stat text-lg" aria-live="polite">{qty(i.id)}</span>
                        <button type="button" className="grid h-9 w-9 place-items-center rounded-full border border-line hover:border-brand-2" disabled={qty(i.id) >= 20} onClick={() => setQty(i.id, qty(i.id) + 1)} aria-label={`Add one ${i.name}`}>+</button>
                      </div>
                      <p className="co-picks-line w-20 text-right font-stat text-lg">{inr((qty(i.id) * Number(i.price)).toFixed(2))}</p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-muted">No snacks added yet.</p>
            )}
            {/* Browse the full menu with photos; its Next button brings the visitor back here with the picks. */}
            <a href={`/menu?${new URLSearchParams({ return: `/checkout?${new URLSearchParams({ stationId: quote.stationId, date: data.slot.date, startMinute: String(data.slot.startMinute), durationMinutes: String(data.slot.durationMinutes), players: String(data.slot.players), ...(slotsParam ? { slots: slotsParam } : {}) })}` })}`} className="co-menu-link">
              <span aria-hidden>🍔</span> Add food & snacks from the menu →
            </a>
          </section>
        )}

        <section aria-labelledby="save-title" className="co-card co-tone-gold rounded-[1.75rem] border border-line bg-card p-6">
          <h2 id="save-title" className="co-h text-xl font-semibold"><span aria-hidden>🎁</span>Save on this booking</h2>
          <form
            className="mt-4 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              setCoupon(couponInput.trim().toUpperCase() || undefined);
            }}
          >
            <label htmlFor="coupon" className="sr-only">Coupon code</label>
            <input id="coupon" value={couponInput} onChange={(e) => setCouponInput(e.target.value)} placeholder="Coupon code" autoCapitalize="characters" className="min-w-0 flex-1 basis-40 rounded-xl border border-line bg-bg/70 px-3 py-3 uppercase outline-none focus:border-brand-2" />
            <button className="rounded-xl border border-line px-5 py-3 text-sm font-semibold hover:border-brand-2">Apply</button>
            {coupon && (
              <button type="button" className="px-2 text-sm text-muted hover:text-ink" onClick={() => { setCoupon(undefined); setCouponInput(''); }}>
                Remove
              </button>
            )}
          </form>
          {quote.coupon.status === 'APPLIED' && <p className="mt-2 text-sm text-brand-3" role="status">{quote.coupon.code} applied: you save {inr(quote.coupon.discount)}</p>}
          {quote.coupon.status === 'INVALID' && <p className="mt-2 text-sm text-danger" role="alert">{quote.coupon.message}</p>}
          {quote.membership && quote.membership.availableMinutes > 0 && (
            <label className="mt-5 flex cursor-pointer items-start gap-3">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--brand-primary)]" checked={useHours} onChange={(e) => setUseHours(e.target.checked)} />
              <span>
                Use membership hours ({durationLabel(quote.membership.availableMinutes)} left on {quote.membership.name})
                <span className="block text-sm text-muted">
                  {useHours && quote.membership.minutesCovered > 0 ? `Covers ${durationLabel(quote.membership.minutesCovered)} of this booking (${inr(quote.membership.hoursValue)}).` : 'Hours are used in 15-minute blocks and come back if you cancel.'}
                </span>
              </span>
            </label>
          )}
          {opts.loyalty.balance > 0 && (
            <label className="mt-5 flex cursor-pointer items-start gap-3">
              <input type="checkbox" className="mt-1 h-4 w-4 accent-[var(--brand-primary)]" checked={usePoints} onChange={(e) => setUsePoints(e.target.checked)} />
              <span>
                Use my points ({opts.loyalty.balance} available)
                <span className="block text-sm text-muted">1 point = {inr(opts.loyalty.pointValue)}, up to {opts.loyalty.maxRedeemPercent}% of the bill.</span>
              </span>
            </label>
          )}
        </section>
      </div>

      <aside className="co-aside lg:sticky lg:top-24 lg:self-start">
        <PriceCard quote={quote} loading={loading} extras={extraQuotes} tz={tz} />
        {error && <Alert className="mt-4">{error}</Alert>}
        {alternatives && (
          <div className="co-alts mt-3">
            {alternatives.map((a) => (
              <button key={a.id} type="button" className="co-alt" onClick={() => switchSetup(a.id)}>Book {a.name} instead</button>
            ))}
            <a className="co-alt is-ghost" href={`/book?${new URLSearchParams({ setup: data.slot.stationId, date: data.slot.date })}`}>Choose another time</a>
          </div>
        )}
        <button type="button" onClick={reserve} disabled={blocked} className="co-cta mt-4 hidden w-full rounded-xl bg-brand-action px-6 py-4 text-base font-semibold text-on-brand shadow-glow transition-transform hover:-translate-y-px disabled:cursor-not-allowed disabled:opacity-60 lg:block">
          ▶ {cta}
        </button>
        <p className="mt-3 text-center text-xs text-muted">
          {compareMoney(grandAdvance, '0.00') === 0
            ? 'Pay at the cafe.'
            : `The ${many ? 'slots are' : 'slot is'} held for ${opts.holdMinutes} minutes while you pay.`}{' '}
          Free cancellation up to {durationLabel(opts.cancellation.cutoffMinutes) || 'the start'} before{opts.cancellation.refundPercent < 100 ? ` (${opts.cancellation.refundPercent}% refund)` : ''}.
        </p>
      </aside>

      {/* "Booking confirmed" message on this page (no next page). */}
      {booked?.open && (
        <div className="co-done-backdrop" role="presentation" onClick={() => setBooked({ ...booked, open: false })}>
          <div className="co-done" role="alertdialog" aria-modal="true" aria-labelledby="co-done-title" onClick={(e) => e.stopPropagation()}>
            <p className="co-done-icon" aria-hidden>✓</p>
            <h2 id="co-done-title" className="co-done-title">{many ? `${sessions.length} bookings confirmed!` : 'Booking confirmed!'}</h2>
            <p className="co-done-num">{booked.number}</p>
            {sessions.map((q) => <p key={q.startAt} className="co-done-when">{fmtDateTime(q.startAt, tz)} to {fmtTime(q.endAt, tz)}</p>)}
            <p className="co-done-note">Show {many ? 'these booking numbers' : 'this booking number'} at the counter. Pay {inr(grandTotal)} at the cafe.</p>
            <button type="button" className="co-done-ok" autoFocus onClick={() => setBooked({ ...booked, open: false })}>OK</button>
          </div>
        </div>
      )}
    </div>
  );
}

function PriceCard({ quote, loading, extras = [], tz }: { quote: QuoteResponse; loading: boolean; extras?: QuoteResponse[]; tz: string }) {
  const grand = [quote, ...extras].reduce((n, q) => n + Number(q.total), 0).toFixed(2);
  const grandAdvance = [quote, ...extras].reduce((n, q) => n + Number(q.advanceRequired), 0).toFixed(2);
  const grandAtCafe = [quote, ...extras].reduce((n, q) => n + Number(q.payAtCafe), 0).toFixed(2);
  const rows: Array<[string, string, boolean?]> = [
    ...quote.session.segments.map((s) => [`${durationLabel(s.minutes)} at ${inr(s.hourlyRate)}/hr${s.ruleName && s.ruleName !== 'Base price' ? `, ${s.ruleName}` : ''}`, s.amount] as [string, string]),
    ...quote.food.map((f) => [`${f.quantity} × ${f.name}`, f.lineTotal] as [string, string]),
    ...(quote.membership && quote.membership.minutesCovered > 0 ? [[`${durationLabel(quote.membership.minutesCovered)} from membership hours`, `-${quote.membership.hoursValue}`, true] as [string, string, boolean]] : []),
    ...(compareMoney(subtractMoney(quote.membershipDiscount, quote.membership?.hoursValue ?? '0.00'), '0.00') > 0 ? [[`${quote.membershipName ?? 'Membership'} discount`, `-${subtractMoney(quote.membershipDiscount, quote.membership?.hoursValue ?? '0.00')}`, true] as [string, string, boolean]] : []),
    ...(compareMoney(quote.couponDiscount, '0.00') > 0 ? [[`Coupon ${quote.coupon.status === 'APPLIED' ? quote.coupon.code : ''}`, `-${quote.couponDiscount}`, true] as [string, string, boolean]] : []),
    ...(quote.loyalty.redeemed > 0 ? [[`${quote.loyalty.redeemed} points`, `-${quote.loyalty.discount}`, true] as [string, string, boolean]] : []),
  ];
  // Split (pay now + pay at the cafe) only when there is an advance to pay now.
  const partial = compareMoney(grandAtCafe, '0.00') > 0 && compareMoney(grandAdvance, '0.00') > 0;
  return (
    <section aria-labelledby="price-title" aria-busy={loading} className="co-price rounded-[1.75rem] border border-line bg-bg-2 p-6">
      <h2 id="price-title" className="co-h flex items-center justify-between text-lg font-semibold">
        <span><span aria-hidden>🎮</span>Your total</span> {loading && <Spinner className="h-4 w-4" label="Updating price" />}
      </h2>
      <dl className="mt-4 space-y-2 text-sm">
        {rows.map(([label, amount, discount], i) => (
          <div key={i} className="flex justify-between gap-4">
            <dt className="text-muted">{label}</dt>
            <dd className={discount ? 'text-brand-3' : ''}>{discount ? `−${inr(amount.slice(1))}` : inr(amount)}</dd>
          </div>
        ))}
        {extras.map((q) => (
          <div key={q.startAt} className="flex justify-between gap-4">
            <dt className="text-muted">Session {fmtTime(q.startAt, tz)} – {fmtTime(q.endAt, tz)}</dt>
            <dd>{inr(q.total)}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-5 flex items-baseline justify-between border-t border-line pt-5">
        <span className="co-total-label text-muted">{extras.length ? `Total · ${extras.length + 1} sessions` : 'Total'}</span>
        <span key={grand} className="co-total price-flash font-stat text-5xl font-bold leading-none">{inr(grand)}</span>
      </div>
      {partial && (
        <dl className="mt-4 space-y-1 text-sm">
          <div className="flex justify-between"><dt>Pay now ({quote.advancePercent}%)</dt><dd className="font-semibold">{inr(grandAdvance)}</dd></div>
          <div className="flex justify-between text-muted"><dt>Pay at the cafe</dt><dd>{inr(grandAtCafe)}</dd></div>
        </dl>
      )}
    </section>
  );
}

/**
 * Several sessions held together: pay them one after another (each booking has its own payment), or all at once
 * from the wallet when the balance covers every one. One booking → the usual payment screen.
 */
function MultiPay({ bookingIds, opts, tz, brand, onDone }: { bookingIds: string[]; opts: CheckoutOptions; tz: string; brand: string; onDone: (lastId: string) => void }) {
  const [idx, setIdx] = useState(0);
  const [dues, setDues] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const many = bookingIds.length > 1;
  useEffect(() => {
    if (!many) return;
    void Promise.all(bookingIds.map((id) => api.get<BookingDetail>(`/api/v1/me/bookings/${id}`))).then(
      (list) => setDues(list.map((b) => Math.max(0, Number(b.advanceRequired) - Number(b.netPaid)).toFixed(2))),
      () => setDues(null),
    );
  }, [bookingIds, many]);
  const next = () => (idx < bookingIds.length - 1 ? setIdx(idx + 1) : onDone(bookingIds[bookingIds.length - 1]!));
  const left = dues ? dues.slice(idx).reduce((n, d) => n + Number(d), 0).toFixed(2) : null;
  const walletAll = many && left !== null && compareMoney(left, '0.00') > 0 && compareMoney(opts.wallet.balance, left) >= 0;
  const payAllWallet = async () => {
    setBusy(true);
    setError(null);
    try {
      for (const id of bookingIds.slice(idx)) await api.post(`/api/v1/me/bookings/${id}/pay`, { method: 'WALLET', payFull: false }, { 'Idempotency-Key': newIdempotencyKey() });
      onDone(bookingIds[bookingIds.length - 1]!);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  };
  return (
    <>
      {many && (
        <div className="co-multipay mt-8" role="status">
          <p><strong>Payment {idx + 1} of {bookingIds.length}</strong> · each session is its own booking{left !== null ? ` · ${inr(left)} due now in all` : ''}.</p>
          {walletAll && <button type="button" disabled={busy} onClick={() => void payAllWallet()}>{busy ? 'Paying…' : `Pay all ${inr(left!)} from wallet`}</button>}
          {error && <Alert className="mt-3">{error}</Alert>}
        </div>
      )}
      <Pay key={bookingIds[idx]} bookingId={bookingIds[idx]!} opts={opts} tz={tz} brand={brand} onConfirming={next} stayOnConfirm={many} />
    </>
  );
}

function Pay({ bookingId, opts, tz, brand, onConfirming, stayOnConfirm = false }: { bookingId: string; opts: CheckoutOptions; tz: string; brand: string; onConfirming: () => void; stayOnConfirm?: boolean }) {
  const [b, setB] = useState<BookingDetail | null>(null);
  const [payFull, setPayFull] = useState(false);
  const [busy, setBusy] = useState<'ONLINE' | 'WALLET' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const left = useCountdown(b?.holdExpiresAt);

  const load = useCallback(() => api.get<BookingDetail>(`/api/v1/me/bookings/${bookingId}`).then(setB, (e) => setError(errText(e))), [bookingId]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (b && (b.status === 'CONFIRMED' || b.status === 'CHECKED_IN')) {
      if (stayOnConfirm) onConfirming(); // already paid: go on to the next session
      else void navigate(`/account/bookings/${b.id}?confirmed=1`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- react to the loaded booking only
  }, [b]);

  if (!b) return error ? <Alert className="mt-8">{error}</Alert> : <Loading />;
  const holding = b.status === 'HELD' || b.status === 'PENDING_PAYMENT';
  const expired = b.status === 'EXPIRED' || (holding && left === 0);
  const advanceLeft = Math.max(0, Number(b.advanceRequired) - Number(b.netPaid));
  const due = holding && !payFull && advanceLeft > 0 ? advanceLeft.toFixed(2) : b.balanceDue;
  const canWallet = compareMoney(opts.wallet.balance, due) >= 0;

  const pay = async (method: 'ONLINE' | 'WALLET') => {
    setBusy(method);
    setError(null);
    try {
      const r = await api.post<OnlineCheckout | { method: 'WALLET'; status: string }>(`/api/v1/me/bookings/${bookingId}/pay`, { method, payFull }, { 'Idempotency-Key': newIdempotencyKey() });
      if (r.method === 'WALLET') {
        onConfirming();
        return;
      }
      const response = await openCheckout(r, brand);
      if (!response) {
        setBusy(null);
        return; // closed the window; the hold continues
      }
      onConfirming();
      await api.post('/api/v1/me/payments/verify', response);
    } catch (e) {
      setError(errText(e));
      setBusy(null);
      void load();
    }
  };

  if (expired) {
    return (
      <div className="mt-10 max-w-xl">
        <h1 className="text-3xl font-bold">Your hold expired</h1>
        <p className="mt-3 text-muted">The slot was released. If a payment went through, it is either confirmed automatically or refunded in full.</p>
        <a href="/book" className="mt-6 inline-block rounded-xl bg-brand-action px-6 py-3 font-semibold text-on-brand">Book again</a>
      </div>
    );
  }
  if (!holding && compareMoney(b.balanceDue, '0.00') <= 0) {
    return <Alert className="mt-8">Nothing is due on this booking.</Alert>;
  }

  return (
    <div className="mt-10 grid grid-cols-[minmax(0,1fr)] gap-10 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start">
      <section aria-labelledby="pay-title" className="co-pay">
        {/* Booking banner with the hold countdown as a game timer. */}
        <div className="co-mission co-pay-banner rounded-[1.75rem] border border-line p-6">
          <p className="co-kicker">● Final stage · payment</p>
          <h1 id="pay-title" className="co-pay-title">Pay for <span>{b.bookingNumber}</span></h1>
          <p className="mt-2 text-lg text-white/85">
            {fmtDateTime(b.startAt, tz)} to {fmtTime(b.endAt, tz)}
          </p>
          {holding && left !== null && (
            <p className={`co-timer${left < 120 ? ' is-low' : ''}`} role="timer" aria-live="off">
              <span className="co-timer-label">⏱ Slot held for</span>
              <span className="co-timer-num">{mmss(left)}</span>
            </p>
          )}
        </div>
        {error && <Alert className="mt-6">{error}</Alert>}
        <div className="co-paygrid mt-8 grid gap-4 sm:grid-cols-2">
          {opts.online && (
            <button type="button" disabled={busy !== null} onClick={() => void pay('ONLINE')} className="co-paybtn co-paybtn-online rounded-2xl p-5 text-left disabled:opacity-60">
              <span className="co-paybtn-icon" aria-hidden>💳</span>
              <span className="block text-sm opacity-90">UPI, cards, netbanking</span>
              <span className="mt-1 block text-xl font-semibold">{busy === 'ONLINE' ? 'Opening payment…' : `Pay ${inr(due)} online`}</span>
            </button>
          )}
          <button type="button" disabled={busy !== null || !canWallet} onClick={() => void pay('WALLET')} className="co-paybtn co-paybtn-wallet rounded-2xl border border-line p-5 text-left disabled:cursor-not-allowed disabled:opacity-50">
            <span className="co-paybtn-icon" aria-hidden>👛</span>
            <span className="block text-sm text-muted">Wallet balance {inr(opts.wallet.balance)}</span>
            <span className="mt-1 block text-xl font-semibold">{busy === 'WALLET' ? 'Paying…' : canWallet ? `Pay ${inr(due)} from wallet` : 'Not enough in wallet'}</span>
          </button>
        </div>
        {!opts.online && <p className="mt-4 text-sm text-muted">Online payment is not set up at this cafe yet. Pay from your wallet, or ask the cafe to confirm your booking.</p>}
        {holding && (
          <button
            type="button"
            disabled={busy !== null}
            className="co-release mt-6 text-sm text-muted underline hover:text-ink"
            onClick={async () => {
              try {
                await api.post(`/api/v1/me/bookings/${bookingId}/cancel`, { reason: 'Released at checkout' });
                await navigate('/book');
              } catch (e) {
                setError(errText(e));
              }
            }}
          >
            Release this slot
          </button>
        )}
        {holding && advanceLeft > 0 && compareMoney(b.balanceDue, advanceLeft.toFixed(2)) > 0 && (
          <label className="mt-6 flex cursor-pointer items-center gap-3 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-[var(--brand-primary)]" checked={payFull} onChange={(e) => setPayFull(e.target.checked)} />
            Pay the full {inr(b.balanceDue)} now instead of {inr(advanceLeft.toFixed(2))}
          </label>
        )}
      </section>
      <aside className="co-price rounded-[1.75rem] border border-line bg-bg-2 p-6 lg:sticky lg:top-24 lg:self-start">
        <h2 className="co-h text-lg font-semibold"><span aria-hidden>🧾</span>Summary</h2>
        <dl className="mt-4 space-y-2 text-sm">
          <div className="flex justify-between"><dt className="text-muted">Total</dt><dd>{inr(b.total)}</dd></div>
          {compareMoney(b.netPaid, '0.00') > 0 && <div className="flex justify-between"><dt className="text-muted">Paid</dt><dd>{inr(b.netPaid)}</dd></div>}
          <div className="flex items-baseline justify-between border-t border-line pt-3 text-base"><dt className="co-total-label">Due now</dt><dd className="co-total font-stat text-4xl font-bold">{inr(due)}</dd></div>
        </dl>
      </aside>
    </div>
  );
}

function Confirming({ bookingId, multi = false }: { bookingId: string; multi?: boolean }) {
  const [msg, setMsg] = useState('Confirming your payment with the bank…');
  useEffect(() => {
    let stopped = false;
    const started = Date.now();
    const poll = async () => {
      try {
        const s = await api.get<{ status: string }>(`/api/v1/me/bookings/${bookingId}/status`);
        if (s.status === 'CONFIRMED' || s.status === 'CHECKED_IN') return void navigate(multi ? '/account/bookings?confirmed=1' : `/account/bookings/${bookingId}?confirmed=1`);
        if (s.status === 'EXPIRED' || s.status === 'CANCELLED') return void navigate(`/account/bookings/${bookingId}`);
      } catch {
        /* keep polling */
      }
      if (Date.now() - started > 60_000) setMsg('This is taking longer than usual. We will message you on WhatsApp as soon as the payment is confirmed. You can safely leave this page.');
      if (!stopped) setTimeout(() => void poll(), 2000);
    };
    void poll();
    return () => {
      stopped = true;
    };
  }, [bookingId, multi]);
  return (
    <div className="mt-16 grid place-items-center text-center" role="status" aria-live="polite">
      <Spinner className="h-8 w-8" label="Confirming" />
      <p className="mt-6 max-w-md text-lg">{msg}</p>
      <a href={`/account/bookings/${bookingId}`} className="mt-6 text-sm text-brand-2 underline">View booking</a>
    </div>
  );
}
