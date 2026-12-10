import { useEffect } from 'react';
import { createPortal } from 'react-dom';

export interface ToastMsg { title: string; body?: string }

/** A short alert in the top-right corner that closes itself after a few seconds (or with ✕). */
export function Toast({ msg, onClose, ms = 7000 }: { msg: ToastMsg | null; onClose: () => void; ms?: number }) {
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(onClose, ms);
    return () => clearTimeout(t);
  }, [msg, ms, onClose]);
  if (!msg || typeof document === 'undefined') return null;
  return createPortal(
    <div className="gog-toast" role="status" aria-live="polite">
      <span className="gog-toast-icon" aria-hidden>✓</span>
      <div className="gog-toast-text">
        <p className="gog-toast-title">{msg.title}</p>
        {msg.body && <p className="gog-toast-body">{msg.body}</p>}
      </div>
      <button type="button" className="gog-toast-close" onClick={onClose} aria-label="Close message">✕</button>
      <span className="gog-toast-timer" style={{ animationDuration: `${ms}ms` }} aria-hidden />
    </div>,
    document.body,
  );
}

const HANDOFF = 'gcs_station_toast';

/** Keeps an alert for the next page (e.g. the menu sends the order, then the booking page shows "confirmed"). */
export function keepStationToast(msg: ToastMsg) {
  try { sessionStorage.setItem(HANDOFF, JSON.stringify(msg)); } catch { /* storage blocked: no alert */ }
}

/** Reads (and clears) an alert kept by `keepStationToast`. */
export function takeStationToast(): ToastMsg | null {
  try {
    const raw = sessionStorage.getItem(HANDOFF);
    if (!raw) return null;
    sessionStorage.removeItem(HANDOFF);
    const v = JSON.parse(raw) as ToastMsg;
    return typeof v?.title === 'string' ? v : null;
  } catch {
    return null;
  }
}
