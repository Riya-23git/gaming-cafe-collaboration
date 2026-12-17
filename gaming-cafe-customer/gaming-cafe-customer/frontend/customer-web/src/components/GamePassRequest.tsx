import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import type { MembershipPlan } from '../lib/types.js';

/** Digits only, at most 10; a +91 or leading 0 is dropped. */
function mobileDigits(v: string): string {
  let d = v.replace(/\D/g, '');
  // a +91 or 0 in front (typed or pasted): once there are more than 10 digits, drop it
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2);
  else if (d.length > 10 && d.startsWith('0')) d = d.slice(1);
  return d.slice(0, 10);
}

type State = { kind: 'idle' } | { kind: 'sending' } | { kind: 'sent' } | { kind: 'error'; message: string; fields: Record<string, string> };

/**
 * "Use game pass": opens a small form for the visitor's name and mobile number. It is sent to the cafe (Cafe Admin →
 * Events → Game pass → Pass requests, plus a notification to the owner and managers), who call back and sell the pass
 * at the counter. Rate-limited and honeypot-protected on the server.
 */
export function UseGamePassButton({ pass }: { pass: MembershipPlan }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<State>({ kind: 'idle' });
  const btnRef = useRef<HTMLButtonElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const btn = btnRef.current;
    boxRef.current?.querySelector<HTMLElement>('input:not([tabindex="-1"]), button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      btn?.focus();
    };
  }, [open]);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const str = (k: string) => String(f.get(k) ?? '').trim();
    const body = { planId: pass.id, name: str('name'), phone: str('phone'), website: str('website') };
    const fields: Record<string, string> = {};
    if (body.name.length < 2) fields.name = 'Enter your name';
    if (!/^[6-9]\d{9}$/.test(body.phone)) fields.phone = 'Enter a 10-digit mobile number';
    if (Object.keys(fields).length) return setState({ kind: 'error', message: 'Please fix the highlighted fields.', fields });
    setState({ kind: 'sending' });
    try {
      const res = await fetch('/api/v1/public/game-pass-requests', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
      const json = (await res.json()) as { ok: boolean; error?: { message: string; details?: unknown } };
      if (json.ok) return setState({ kind: 'sent' });
      const issues = Array.isArray(json.error?.details) ? (json.error.details as Array<{ path: string; message: string }>) : [];
      const errs = Object.fromEntries(issues.map((i) => [i.path || 'form', i.message]));
      setState({ kind: 'error', fields: errs, message: res.status === 429 ? 'Too many requests from this connection. Please try again in an hour, or call us.' : Object.keys(errs).length ? 'Please fix the highlighted fields.' : (json.error?.message ?? 'Could not send your request.') });
    } catch {
      setState({ kind: 'error', message: 'You seem to be offline. Your request was not sent.', fields: {} });
    }
  };

  const err = state.kind === 'error' ? state.fields : {};
  return (
    <>
      <button ref={btnRef} type="button" className="gp-use" onClick={() => { setState({ kind: 'idle' }); setOpen(true); }}>
        🎮 Use game pass
      </button>
      {open &&
        createPortal(
          <div className="gpr-modal" role="dialog" aria-modal="true" aria-labelledby="gpr-title" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
            <div ref={boxRef} className="gpr-box">
              <button type="button" className="gpr-close" aria-label="Close" onClick={() => setOpen(false)}>✕</button>
              {state.kind === 'sent' ? (
                <div role="status" className="gpr-done">
                  <p className="gpr-done-ic" aria-hidden>✓</p>
                  <h2 id="gpr-title" className="gpr-title">Request sent!</h2>
                  <p className="gpr-sub">Thank you! We will call you soon about the <b>{pass.name}</b>.</p>
                  <button type="button" className="gpr-send" onClick={() => setOpen(false)}>Done</button>
                </div>
              ) : (
                <form onSubmit={submit} noValidate onInput={() => state.kind === 'error' && setState({ kind: 'idle' })}>
                  <p className="gpr-kicker">🎮 Game pass</p>
                  <h2 id="gpr-title" className="gpr-title">{pass.name}</h2>
                  <p className="gpr-sub">Enter your name and mobile number. We will call you.</p>
                  <label className="gpr-label" htmlFor="gpr-name">Your name</label>
                  <input id="gpr-name" name="name" required minLength={2} maxLength={120} autoComplete="name" className={`gpr-input${err.name ? ' is-bad' : ''}`} aria-invalid={!!err.name} aria-describedby={err.name ? 'gpr-name-err' : undefined} />
                  {err.name && <p id="gpr-name-err" className="gpr-err">{err.name}</p>}
                  <label className="gpr-label" htmlFor="gpr-phone">Mobile number</label>
                  <input id="gpr-phone" name="phone" type="tel" required inputMode="numeric" autoComplete="tel-national" placeholder="10-digit mobile" onInput={(e) => { e.currentTarget.value = mobileDigits(e.currentTarget.value); }} className={`gpr-input${err.phone ? ' is-bad' : ''}`} aria-invalid={!!err.phone} aria-describedby={err.phone ? 'gpr-phone-err' : undefined} />
                  {err.phone && <p id="gpr-phone-err" className="gpr-err">{err.phone}</p>}
                  {/* honeypot: hidden from people, filled only by bots */}
                  <input name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="gpr-hp" />
                  {state.kind === 'error' && <p role="alert" className="gpr-alert">{state.message}</p>}
                  <button type="submit" className="gpr-send" disabled={state.kind === 'sending'}>{state.kind === 'sending' ? 'Sending…' : 'Send request'}</button>
                </form>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
