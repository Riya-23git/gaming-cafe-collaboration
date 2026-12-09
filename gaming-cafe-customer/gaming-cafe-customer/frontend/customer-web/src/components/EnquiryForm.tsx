import { useState, type FormEvent } from 'react';
import { useT } from '../lib/i18n.js';
import type { Branch, EventPackage } from '../lib/types.js';

/** Digits only, at most 10; a pasted +91 or leading 0 is dropped. */
function mobileDigits(v: string): string {
  let d = v.replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d.slice(0, 10);
}

type State = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'error'; message: string; fields: Record<string, string> };

/** Event / party enquiry. Posts to the public API (rate-limited, honeypot-protected); managers are notified in Cafe Admin. */
export function EnquiryForm({ packages, branches, preselect, today }: { packages: EventPackage[]; branches: Branch[]; preselect?: string; today: string }) {
  const t = useT();
  const [state, setState] = useState<State>({ kind: 'idle' });

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const str = (k: string) => String(f.get(k) ?? '').trim();
    const body = {
      name: str('name'),
      phone: str('phone'),
      email: str('email'),
      preferredDate: str('preferredDate'),
      guests: str('guests') ? Number(str('guests')) : null,
      message: str('message') || null,
      eventPackageId: str('eventPackageId') || null,
      branchId: str('branchId') || null,
      website: str('website'),
    };
    if (!/^[6-9]\d{9}$/.test(body.phone)) return setState({ kind: 'error', message: 'Please fix the highlighted fields.', fields: { phone: 'Enter a 10-digit mobile number' } });
    setState({ kind: 'sending' });
    try {
      const res = await fetch('/api/v1/public/enquiries', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
      const json = (await res.json()) as { ok: boolean; error?: { code: string; message: string; details?: unknown } };
      if (json.ok) return setState({ kind: 'sent' });
      const issues = Array.isArray(json.error?.details) ? (json.error.details as Array<{ path: string; message: string }>) : [];
      const fields = Object.fromEntries(issues.map((i) => [i.path || 'form', i.message]));
      const message = res.status === 429 ? 'Too many enquiries from this connection. Please try again in an hour, or call us.' : Object.keys(fields).length ? 'Please fix the highlighted fields.' : (json.error?.message ?? 'Could not send your enquiry.');
      setState({ kind: 'error', message, fields });
    } catch {
      setState({ kind: 'error', message: 'You seem to be offline. Your enquiry was not sent.', fields: {} });
    }
  };

  if (state.kind === 'sent') {
    return (
      <div role="status" className="rounded-[1.75rem] border border-brand-3/40 bg-brand-3/10 p-8">
        <h3 className="text-2xl font-bold">Enquiry sent</h3>
        <p className="mt-2 text-muted">The cafe team will call or WhatsApp you on the number you gave.</p>
      </div>
    );
  }

  const err = state.kind === 'error' ? state.fields : {};
  const field = (name: string) => `block w-full rounded-xl border bg-bg/70 px-3 py-3 text-sm outline-none focus:border-brand-2 ${err[name] ? 'border-danger' : 'border-line'}`;
  const label = 'mb-1.5 block text-sm font-medium';
  const msg = (name: string) => err[name] ? <p id={`enq-${name}-err`} className="mt-1 text-xs text-danger">{err[name]}</p> : null;
  const describedBy = (name: string) => (err[name] ? `enq-${name}-err` : undefined);

  return (
    <form onSubmit={submit} noValidate className="grid gap-5 rounded-[1.75rem] border border-line bg-card p-6 sm:grid-cols-2 md:p-8">
      <div>
        <label className={label} htmlFor="enq-name">Your name</label>
        <input id="enq-name" name="name" required minLength={2} maxLength={120} autoComplete="name" className={field('name')} aria-invalid={!!err.name} aria-describedby={describedBy('name')} />
        {msg('name')}
      </div>
      <div>
        <label className={label} htmlFor="enq-phone">Mobile number</label>
        <input id="enq-phone" name="phone" type="tel" required inputMode="numeric" autoComplete="tel-national" pattern="[6-9][0-9]{9}" placeholder="10-digit mobile" onInput={(e) => { e.currentTarget.value = mobileDigits(e.currentTarget.value); }} className={field('phone')} aria-invalid={!!err.phone} aria-describedby={describedBy('phone')} />
        {msg('phone')}
      </div>
      <div>
        <label className={label} htmlFor="enq-email">Email (optional)</label>
        <input id="enq-email" name="email" type="email" autoComplete="email" className={field('email')} aria-invalid={!!err.email} aria-describedby={describedBy('email')} />
        {msg('email')}
      </div>
      {packages.length > 0 && (
        <div>
          <label className={label} htmlFor="enq-pkg">Package</label>
          <select id="enq-pkg" name="eventPackageId" defaultValue={preselect ?? ''} className={field('eventPackageId')}>
            <option value="">Not sure yet</option>
            {packages.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className={label} htmlFor="enq-date">Preferred date</label>
        <input id="enq-date" name="preferredDate" type="date" min={today} className={field('preferredDate')} aria-invalid={!!err.preferredDate} aria-describedby={describedBy('preferredDate')} />
        {msg('preferredDate')}
      </div>
      <div>
        <label className={label} htmlFor="enq-guests">Guests</label>
        <input id="enq-guests" name="guests" type="number" min={1} max={1000} inputMode="numeric" className={field('guests')} aria-invalid={!!err.guests} aria-describedby={describedBy('guests')} />
        {msg('guests')}
      </div>
      {branches.length > 1 && (
        <div>
          <label className={label} htmlFor="enq-branch">{t('branch')}</label>
          <select id="enq-branch" name="branchId" className={field('branchId')}>
            <option value="">{t('book_any')}</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </div>
      )}
      <div className="sm:col-span-2">
        <label className={label} htmlFor="enq-msg">Tell us about the event</label>
        <textarea id="enq-msg" name="message" rows={4} maxLength={2000} className={field('message')} />
      </div>
      {/* Honeypot: hidden from people and assistive tech; bots fill it. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="enq-website">Website</label>
        <input id="enq-website" name="website" tabIndex={-1} autoComplete="off" />
      </div>
      <div className="sm:col-span-2">
        {state.kind === 'error' && <p role="alert" className="mb-4 rounded-xl border border-danger/50 bg-danger/10 px-4 py-3 text-sm">{state.message}</p>}
        <button type="submit" disabled={state.kind === 'sending'} className="rounded-xl bg-brand-action px-7 py-3 font-semibold text-on-brand disabled:opacity-60">
          {state.kind === 'sending' ? 'Sending…' : t('enquire')}
        </button>
      </div>
    </form>
  );
}
