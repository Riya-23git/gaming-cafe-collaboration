import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MembershipPlan } from '../lib/types.js';
import { GamePassBlock } from './blocks.js';
import { PRELOADER_DONE } from './Preloader.js';

/**
 * Game pass offer that pops up as soon as the home page opens: right after the loading screen on a full page load,
 * or at once when the visitor comes to Home from another page. Closed with ✕, Esc or a click outside.
 */
export function GamePassPopup({ passes }: { passes: MembershipPlan[] }) {
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!passes.length) return;
    const w = window as { __gcsPreloaderDone?: boolean };
    // No loading screen on this visit (already gone, or never shown): open now.
    if (w.__gcsPreloaderDone || !document.querySelector('.preloader')) {
      setOpen(true);
      return;
    }
    const show = () => setOpen(true);
    window.addEventListener(PRELOADER_DONE, show, { once: true });
    return () => window.removeEventListener(PRELOADER_DONE, show);
  }, [passes.length]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    // Esc closes the offer, but not while the "Use game pass" form is open on top of it (that form closes first).
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.gpr-modal') && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!open) return null;
  // Rendered on <body>: the home page's 3D sections would otherwise trap a fixed layer inside them.
  return createPortal(
    <div className="gp-pop" role="dialog" aria-modal="true" aria-labelledby="gp-pop-title" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="gp-pop-box">
        <button ref={closeRef} type="button" className="gp-pop-close" aria-label="Close offer" onClick={() => setOpen(false)}>✕</button>
        <p id="gp-pop-title" className="gp-pop-title">Special offer</p>
        <GamePassBlock passes={passes} />
      </div>
    </div>,
    document.body,
  );
}
