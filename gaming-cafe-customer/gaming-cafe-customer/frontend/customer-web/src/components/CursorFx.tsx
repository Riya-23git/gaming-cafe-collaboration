import { useEffect } from 'react';
import { navigate } from 'vike/client/router';

/** Same list as the CSS cursor rules in styles.css. */
const CLICKABLE = 'a[href], button, summary, label, select, [role="button"], input[type="checkbox"], input[type="radio"], .cursor-pointer';
/** How long the crosshair zoom runs before a clicked link opens. Keep in sync with .cfx transition in styles.css. */
const ZOOM_MS = 350;

/**
 * Animated crosshair over clickable things (mouse devices only). Over a link/button the native cursor is hidden and
 * a crosshair follows the mouse; pressing zooms it smoothly, and a plain left-click on a link opens the page only
 * after the zoom finishes. New-tab clicks (Ctrl/Cmd/Shift/middle), keyboard activation, buttons and forms are not
 * delayed. With reduced motion (or a touch screen) nothing changes: the CSS cursors in styles.css apply.
 */
export function CursorFx() {
  useEffect(() => {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const el = document.createElement('div');
    el.className = 'cfx';
    el.setAttribute('aria-hidden', 'true');
    document.body.appendChild(el);
    document.documentElement.classList.add('cfx-on');

    // Pop-ups (<dialog> opened with showModal, e.g. "Order to your station") sit in the browser's top layer, above
    // any z-index. The crosshair is a manual popover so it can join that layer, and it is re-shown whenever the
    // topmost open dialog changes, which puts it back above the newest pop-up.
    const canPopover = typeof el.showPopover === 'function';
    if (canPopover) { el.setAttribute('popover', 'manual'); el.showPopover(); }
    let topDialog: Element | null = null;
    const raise = () => {
      if (!canPopover) return;
      const open = document.querySelectorAll('dialog[open]');
      const top = open.length ? open[open.length - 1]! : null;
      if (top === topDialog) return;
      topDialog = top;
      try { if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); } catch { /* not connected: ignore */ }
    };

    let pending: ReturnType<typeof setTimeout> | null = null;
    const TEXT = 'input:not([type="checkbox"],[type="radio"],[type="range"],[type="button"],[type="submit"]), textarea, [contenteditable="true"], :disabled';
    const clickable = (t: EventTarget | null) => (t instanceof Element && !t.closest(TEXT) ? t.closest(CLICKABLE) : null);

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse') return;
      raise();
      el.style.transform = `translate3d(${e.clientX}px, ${e.clientY}px, 0)`;
      el.classList.toggle('is-on', !!clickable(e.target) || pending !== null);
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button === 0 && clickable(e.target)) el.classList.add('is-press');
    };
    const onUp = () => {
      if (pending === null) setTimeout(() => pending === null && el.classList.remove('is-press'), ZOOM_MS);
    };
    const onLeave = () => el.classList.remove('is-on');

    const onClick = (e: MouseEvent) => {
      if (pending !== null) { e.preventDefault(); return; } // a delayed navigation is already running
      const a = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!a || e.defaultPrevented || e.button !== 0 || e.detail === 0) return; // detail 0 = keyboard activation
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if ((a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const raw = a.getAttribute('href') ?? '';
      if (/^(#|mailto:|tel:|javascript:|sms:|whatsapp:)/i.test(raw)) return;

      e.preventDefault();
      // Vike's link handler ignores defaultPrevented; data-vike="false" makes it skip this one click (other click
      // handlers, e.g. closing the mobile menu, still run). Restored right after the event finishes.
      const prevVike = a.getAttribute('data-vike');
      a.setAttribute('data-vike', 'false');
      setTimeout(() => (prevVike === null ? a.removeAttribute('data-vike') : a.setAttribute('data-vike', prevVike)), 0);
      el.classList.add('is-on', 'is-press');
      const url = new URL(a.href, window.location.href);
      pending = setTimeout(() => {
        pending = null;
        el.classList.remove('is-press');
        if (url.origin !== window.location.origin) window.location.assign(url.href);
        else void navigate(url.pathname + url.search + url.hash);
      }, ZOOM_MS);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    document.addEventListener('mouseleave', onLeave);
    document.addEventListener('click', onClick, true); // capture: runs before the client router's link handler
    return () => {
      if (pending !== null) clearTimeout(pending);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointerup', onUp);
      document.removeEventListener('mouseleave', onLeave);
      document.removeEventListener('click', onClick, true);
      document.documentElement.classList.remove('cfx-on');
      el.remove();
    };
  }, []);
  return null;
}
