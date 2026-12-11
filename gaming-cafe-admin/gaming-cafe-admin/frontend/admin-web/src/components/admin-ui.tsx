import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Inbox } from 'lucide-react';
import { PAYMENT_STATUS_LABEL, type BookingPaymentStatus } from '@gcs/shared';
import { Badge, Button, Card, Field, Input, Modal, Select, Textarea } from '@gcs/ui';

/*
 * Building blocks shared by the admin screens: confirmation dialogs for sensitive actions, pagination, KPI cards,
 * empty states, booking/payment status badges (always shown separately), and the date-range filter.
 */

/* ------------------------------------------------------------------ confirmation dialog -------------------------------- */

interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  tone?: 'danger' | 'primary';
  /** Ask for a reason (minimum 3 characters); the promise resolves with it. */
  reason?: { label: string; placeholder?: string };
}
type Resolver = (v: { ok: boolean; reason: string }) => void;
const ConfirmContext = createContext<((o: ConfirmOptions) => Promise<{ ok: boolean; reason: string }>) | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const [reason, setReason] = useState('');
  const resolver = useRef<Resolver | null>(null);
  const ask = useCallback((o: ConfirmOptions) => {
    setReason('');
    setOpts(o);
    return new Promise<{ ok: boolean; reason: string }>((r) => (resolver.current = r));
  }, []);
  const close = (ok: boolean) => {
    resolver.current?.({ ok, reason: reason.trim() });
    resolver.current = null;
    setOpts(null);
  };
  const needsReason = Boolean(opts?.reason);
  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <Modal open={opts !== null} onClose={() => close(false)} title={opts?.title ?? ''}>
        {opts && (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!needsReason || reason.trim().length >= 3) close(true); }}>
            <div className="flex gap-3 text-sm">
              {opts.tone !== 'primary' && <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning" aria-hidden />}
              <div className="text-muted">{opts.body}</div>
            </div>
            {opts.reason && (
              <Field label={opts.reason.label} hint="At least 3 characters; recorded in the activity log">
                {(ids) => <Textarea {...ids} rows={2} autoFocus value={reason} placeholder={opts.reason?.placeholder} onChange={(e) => setReason(e.target.value)} />}
              </Field>
            )}
            <div className="adm-dialog-actions">
              <Button type="button" variant="ghost" onClick={() => close(false)}>Go back</Button>
              <Button type="submit" variant={opts.tone === 'primary' ? 'primary' : 'danger'} disabled={needsReason && reason.trim().length < 3} autoFocus={!needsReason}>
                {opts.confirmLabel ?? 'Confirm'}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </ConfirmContext.Provider>
  );
}

/** `const confirm = useConfirm(); if ((await confirm({ title })).ok) …` — a styled, accessible window.confirm. */
export function useConfirm() {
  const ctx = useContext(ConfirmContext);
  return useMemo(() => ctx ?? (async (o: ConfirmOptions) => ({ ok: window.confirm(o.title), reason: '' })), [ctx]);
}

/* ------------------------------------------------------------------ pagination ----------------------------------------- */

export function Pagination({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (p: number) => void }) {
  if (total <= pageSize) return total ? <p className="adm-pager-info mt-3">{total} result{total === 1 ? '' : 's'}</p> : null;
  const pages = Math.ceil(total / pageSize);
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  return (
    <nav className="adm-pager" aria-label="Pagination">
      <p className="adm-pager-info">Showing <strong>{first}–{last}</strong> of <strong>{total}</strong></p>
      <div className="flex items-center gap-2">
        <Button size="sm" variant="glass" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">‹ Prev</Button>
        <span className="min-w-[4.5rem] text-center text-sm tabular-nums text-muted">{page} / {pages}</span>
        <Button size="sm" variant="glass" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">Next ›</Button>
      </div>
    </nav>
  );
}

/* ------------------------------------------------------------------ KPI / stat card ------------------------------------ */

export function StatCard({ label, value, hint, icon: Icon, tone, onClick }: { label: string; value: ReactNode; hint?: ReactNode; icon?: (p: { className?: string }) => ReactNode; tone?: 'warning' | 'danger' | 'success'; onClick?: () => void }) {
  const toneCls = tone === 'warning' ? 'text-amber-300' : tone === 'danger' ? 'text-red-300' : tone === 'success' ? 'text-emerald-300' : '';
  const body = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="adm-stat-label">{label}</p>
        {Icon && <span className="adm-stat-icon" aria-hidden><Icon className="h-4 w-4" /></span>}
      </div>
      <p className={`adm-stat-value ${toneCls}`}>{value}</p>
      {hint && <p className="adm-stat-hint">{hint}</p>}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="adm-stat is-link rounded-[var(--radius-card)] border border-line bg-card text-left">
      {body}
    </button>
  ) : (
    <Card className="adm-stat">{body}</Card>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-10 text-center">
      <span className="grid h-14 w-14 place-items-center rounded-2xl border border-line bg-white/[0.03]"><Inbox className="h-7 w-7 text-gold-400/70" aria-hidden /></span>
      <p className="mt-1 font-semibold">{title}</p>
      {children && <div className="max-w-md text-sm text-muted">{children}</div>}
    </div>
  );
}

export function Section({ title, actions, children, className }: { title: string; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={`adm-section ${className ?? ''}`}>
      <div className="adm-section-head">
        <h2 className="adm-section-title">{title}</h2>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </Card>
  );
}

/* ------------------------------------------------------------------ statuses ------------------------------------------- */

export type BookingStatus = 'HELD' | 'PENDING_PAYMENT' | 'CONFIRMED' | 'CHECKED_IN' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED' | 'EXPIRED' | 'NO_SHOW';
export const BOOKING_STATUS_LABEL: Record<BookingStatus, string> = { HELD: 'Pending', PENDING_PAYMENT: 'Pending (online payment)', CONFIRMED: 'Confirmed', CHECKED_IN: 'Checked in', IN_PROGRESS: 'In progress', COMPLETED: 'Completed', CANCELLED: 'Cancelled', EXPIRED: 'Expired', NO_SHOW: 'No show' };
const BOOKING_TONE: Record<BookingStatus, 'success' | 'warning' | 'muted' | 'brand' | 'danger'> = { HELD: 'warning', PENDING_PAYMENT: 'warning', CONFIRMED: 'success', CHECKED_IN: 'brand', IN_PROGRESS: 'brand', COMPLETED: 'muted', CANCELLED: 'danger', EXPIRED: 'muted', NO_SHOW: 'danger' };
const PAYMENT_TONE: Record<BookingPaymentStatus, 'success' | 'warning' | 'muted' | 'brand' | 'danger'> = { UNPAID: 'danger', PARTIALLY_PAID: 'warning', PAID: 'success', REFUND_PENDING: 'warning', PARTIALLY_REFUNDED: 'brand', REFUNDED: 'muted' };

export const BookingStatusBadge = ({ status }: { status: string }) => <Badge tone={BOOKING_TONE[status as BookingStatus] ?? 'muted'}>{BOOKING_STATUS_LABEL[status as BookingStatus] ?? status}</Badge>;
export const PaymentStatusBadge = ({ status }: { status: string }) => <Badge tone={PAYMENT_TONE[status as BookingPaymentStatus] ?? 'muted'}>{PAYMENT_STATUS_LABEL[status as BookingPaymentStatus] ?? status}</Badge>;

export const SOURCE_LABEL: Record<string, string> = { ONLINE: 'Online', ADMIN: 'Office', POS: 'Walk-in' };
export const METHOD_LABEL: Record<string, string> = { CASH: 'Cash', UPI: 'UPI', CARD: 'Card', BANK_TRANSFER: 'Bank transfer', WALLET: 'Wallet', ONLINE: 'Online gateway' };
export const ROLE_LABEL: Record<string, string> = { OWNER: 'Tenant admin', MANAGER: 'Manager', RECEPTIONIST: 'Receptionist', GAMING_STAFF: 'Gaming staff', STAFF: 'Counter staff' };

/* ------------------------------------------------------------------ dates ---------------------------------------------- */

export const localDate = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
export const shiftDate = (iso: string, days: number) => localDate(new Date(Date.parse(`${iso}T12:00:00`) + days * 86_400_000));
export const fmtDateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—');
export const fmtDate = (iso: string | null | undefined) => (iso ? new Date(iso.length === 10 ? `${iso}T00:00:00` : iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const fmtTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase() : '—');
/** "18:30" → "6:30 PM"; "24:00" → "12:00 AM (midnight)". */
export function to12h(hhmm: string | null | undefined): string {
  if (!hhmm) return '—';
  const [h = 0, m = 0] = hhmm.split(':').map(Number);
  if (h >= 24) return '12:00 AM (midnight)';
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
export const minutesTo12h = (min: number) => to12h(`${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`);

/**
 * 12-hour time picker: Hour (1-12) · Minute · AM/PM. Value and onChange use "HH:MM" (24-hour), the format the API
 * expects, so it drops in for <input type="time"> (which follows the computer's 24-hour setting).
 */
export function TimeSelect({ value, onChange, step = 15, allowEmpty = false, ids, label, disabled, fill = false }: { value: string | null | undefined; onChange: (v: string) => void; step?: number; allowEmpty?: boolean; ids?: { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }; label?: string; disabled?: boolean; /** Stretch to the field width (pickers share it evenly). */ fill?: boolean }) {
  const has = Boolean(value && /^\d{1,2}:\d{2}/.test(value));
  const [h24 = 0, m = 0] = has ? value!.split(':').map(Number) : [];
  const hour = has ? h24 % 12 || 12 : 0;
  const ap: 'AM' | 'PM' = has && h24 >= 12 ? 'PM' : 'AM';
  const minutes = Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step);
  if (has && !minutes.includes(m)) {
    minutes.push(m);
    minutes.sort((a, b) => a - b);
  }
  const emit = (hr: number, mi: number, p: 'AM' | 'PM') => onChange(`${String((hr % 12) + (p === 'PM' ? 12 : 0)).padStart(2, '0')}:${String(mi).padStart(2, '0')}`);
  const cls = `h-11 rounded-xl border border-line bg-bg-2 px-2 text-sm disabled:opacity-50${fill ? ' tsel-fill min-w-0 flex-1' : ''}`;
  return (
    <div className={`flex items-center gap-1.5${fill ? ' w-full' : ''}`} role="group" aria-label={label}>
      <select {...ids} aria-label={label ? `${label} hour` : 'Hour'} className={cls} disabled={disabled} value={has ? hour : ''} onChange={(e) => (e.target.value === '' ? onChange('') : emit(Number(e.target.value), has ? m : 0, has ? ap : 'AM'))}>
        {(allowEmpty || !has) && <option value="">--</option>}
        {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
      <span aria-hidden>:</span>
      <select aria-label={label ? `${label} minute` : 'Minute'} className={cls} disabled={disabled || !has} value={has ? m : ''} onChange={(e) => emit(hour, Number(e.target.value), ap)}>
        {!has && <option value="">--</option>}
        {minutes.map((n) => <option key={n} value={n}>{String(n).padStart(2, '0')}</option>)}
      </select>
      <select aria-label={label ? `${label} AM or PM` : 'AM or PM'} className={cls} disabled={disabled || !has} value={ap} onChange={(e) => emit(hour, m, e.target.value as 'AM' | 'PM')}>
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  );
}
export const fmtMinutes = (m: number) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`);

export type RangeKey = 'today' | 'yesterday' | 'week' | 'month' | 'custom';
export interface DateRange { key: RangeKey; from: string; to: string }
const RANGE_LABEL: Record<RangeKey, string> = { today: 'Today', yesterday: 'Yesterday', week: 'This week', month: 'This month', custom: 'Custom range' };

export function rangeFor(key: RangeKey, custom?: { from: string; to: string }): DateRange {
  const today = localDate();
  if (key === 'today') return { key, from: today, to: today };
  if (key === 'yesterday') return { key, from: shiftDate(today, -1), to: shiftDate(today, -1) };
  if (key === 'week') {
    const dow = (new Date(`${today}T12:00:00`).getDay() + 6) % 7; // Monday = 0
    return { key, from: shiftDate(today, -dow), to: today };
  }
  if (key === 'month') return { key, from: `${today.slice(0, 8)}01`, to: today };
  return { key, from: custom?.from ?? shiftDate(today, -6), to: custom?.to ?? today };
}

export function DateRangeFilter({ value, onChange, keys = ['today', 'yesterday', 'week', 'month', 'custom'] }: { value: DateRange; onChange: (r: DateRange) => void; keys?: RangeKey[] }) {
  return (
    <div className="flex w-full flex-wrap items-end gap-2 sm:w-auto" role="group" aria-label="Date range">
      <div className="adm-seg">
        {keys.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={value.key === k}
            onClick={() => onChange(rangeFor(k, value))}
            className="adm-seg-btn"
          >
            {RANGE_LABEL[k]}
          </button>
        ))}
      </div>
      {value.key === 'custom' && (
        <>
          <Field label="From" className="adm-filter-field">{(ids) => <Input {...ids} type="date" value={value.from} max={value.to} onChange={(e) => onChange({ ...value, from: e.target.value })} />}</Field>
          <Field label="To" className="adm-filter-field">{(ids) => <Input {...ids} type="date" value={value.to} min={value.from} onChange={(e) => onChange({ ...value, to: e.target.value })} />}</Field>
        </>
      )}
    </div>
  );
}

/** Compact labelled select used by list filters. */
export function FilterSelect({ label, value, onChange, options, className }: { label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]>; className?: string }) {
  return (
    <Field label={label} className={`adm-filter-field ${className ?? 'sm:w-44'}`}>
      {(ids) => (
        <Select {...ids} value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
      )}
    </Field>
  );
}

/** Customer mobile: digits only, at most 10. A pasted "+91 98765 43210" or "098765 43210" keeps the 10-digit number. */
export function mobileDigits(v: string): string {
  let d = v.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d.slice(0, 10);
}
/** A valid Indian mobile: exactly 10 digits, starting 6-9. */
export const isMobile = (v: string) => /^[6-9]\d{9}$/.test(v);
/** Most players on one station for a booking or session. */
export const MAX_PLAYERS = 4;
/** Most players any setup can be set to take (Setup management → Max players). */
export const PLAYERS_CAP = 10;
export const playerOptions = (stationMax = MAX_PLAYERS) => Array.from({ length: Math.max(1, Math.min(PLAYERS_CAP, stationMax)) }, (_, i) => i + 1);
/** 1 / 2 / 3 / 4 player buttons (one tap; numbers above the station's limit are disabled). */
export function PlayerPicker({ value, onChange, max = MAX_PLAYERS, label = 'Players', error, options }: { value: number; onChange: (n: number) => void; max?: number; label?: string; error?: string; /** Exact buttons to show (the price list group sizes); none are greyed out. */ options?: number[] }) {
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-medium">{label}</legend>
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
        {(options ?? Array.from({ length: Math.min(PLAYERS_CAP, Math.max(MAX_PLAYERS, max)) }, (_, i) => i + 1)).map((n) => {
          const on = value === n;
          const off = !options && n > Math.max(1, max);
          return (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={off}
              title={off ? `This station allows up to ${max} player${max > 1 ? 's' : ''}` : undefined}
              onClick={() => onChange(n)}
              className={`min-w-[3.25rem] rounded-xl border px-3 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-35 ${on ? 'border-gold-400 bg-gold-400/15 text-gold-200' : 'border-line text-muted hover:border-gold-400/50 hover:text-ink'}`}
            >
              {n}
            </button>
          );
        })}
      </div>
      {!options && max < MAX_PLAYERS && <p className="mt-1 text-xs text-muted">This station allows up to {max} player{max > 1 ? 's' : ''}. To allow more, change “Max players” in Setup management.</p>}
      {error && <p className="mt-1 text-sm text-danger">{error}</p>}
    </fieldset>
  );
}

export const MOBILE_ERROR = 'Enter a 10-digit mobile number';
/** Error to show under a mobile field while typing (none while empty). */
export const mobileHint = (v: string) => (v && !isMobile(v) ? (v.length < 10 ? `${10 - v.length} more digit${v.length === 9 ? '' : 's'} needed` : 'Mobile numbers start with 6, 7, 8 or 9') : undefined);
export const MOBILE_INPUT = { type: 'tel', inputMode: 'numeric', autoComplete: 'tel-national', placeholder: '10-digit mobile', pattern: '[6-9][0-9]{9}' } as const;

export const money = (v: string | number | null | undefined) => (v === null || v === undefined ? '—' : `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`);

/* ------------------------------------------------------------------ toasts --------------------------------------------- */

export interface ToastInput { title: string; body?: ReactNode; tone?: 'success' | 'warning' | 'danger'; ms?: number }
interface ToastItem extends ToastInput { id: number }
const ToastContext = createContext<((t: ToastInput) => void) | null>(null);

/** Pop-up messages at the top of the screen (e.g. "Payment collected"), closing by themselves after a few seconds. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const close = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const show = useCallback((t: ToastInput) => {
    const id = ++seq.current;
    setItems((xs) => [...xs.slice(-2), { ...t, id }]);
    window.setTimeout(() => close(id), t.ms ?? 7000);
  }, [close]);
  const tones = { success: 'border-emerald-400/60 bg-emerald-950/95', warning: 'border-amber-400/60 bg-amber-950/95', danger: 'border-red-400/60 bg-red-950/95' } as const;
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-4 z-[100] flex flex-col items-center gap-2 px-4" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`adm-toast is-${t.tone ?? 'success'} pointer-events-auto flex w-full max-w-md items-start gap-3 ${tones[t.tone ?? 'success']}`}>
            <span aria-hidden className="adm-toast-icon">{t.tone === 'danger' ? '✕' : t.tone === 'warning' ? '!' : '✓'}</span>
            <div className="min-w-0 flex-1">
              <p className="adm-toast-title">{t.title}</p>
              {t.body && <div className="adm-toast-body">{t.body}</div>}
            </div>
            <button type="button" className="adm-toast-close" onClick={() => close(t.id)} aria-label="Close message">✕</button>
            <span className="adm-toast-timer" style={{ animationDuration: `${t.ms ?? 7000}ms` }} aria-hidden />
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/** `const toast = useToast(); toast({ title: 'Saved' })`. Outside the provider it does nothing. */
export function useToast() {
  return useContext(ToastContext) ?? (() => undefined);
}
