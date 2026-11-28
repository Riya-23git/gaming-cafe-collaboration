import { useCallback, useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import type { GalleryItem } from '../lib/types.js';
import { Img } from './Img.js';

/** Keyboard-accessible photo viewer: Esc closes, arrow keys move, focus returns to the opening thumbnail. */
export function Lightbox({ items, index, onChange }: { items: GalleryItem[]; index: number | null; onChange: (i: number | null) => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const open = index !== null;
  const go = useCallback((d: number) => index !== null && onChange((index + d + items.length) % items.length), [index, items.length, onChange]);

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement as HTMLElement;
    closeRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onChange(null);
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'Tab') { e.preventDefault(); closeRef.current?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
      opener.current?.focus();
    };
  }, [open, go, onChange]);

  const item = index !== null ? items[index] : null;
  return (
    <AnimatePresence>
      {item && (
        <motion.div role="dialog" aria-modal="true" aria-label={item.title ?? item.altText} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} className="fixed inset-0 z-50 grid place-items-center bg-black/90 p-4" onClick={(e) => e.target === e.currentTarget && onChange(null)}>
          <figure className="relative max-h-full max-w-6xl">
            <Img key={item.id} src={item.imageUrl} alt={item.altText} sizes="90vw" loading="eager" className="max-h-[82dvh] w-auto rounded-xl object-contain" />
            <figcaption className="mt-3 flex items-center justify-between gap-4 text-sm text-white/80">
              <span>{item.title ?? item.altText}</span>
              <span className="font-stat">{index! + 1} / {items.length}</span>
            </figcaption>
          </figure>
          <button ref={closeRef} type="button" onClick={() => onChange(null)} className="absolute right-4 top-4 grid h-11 w-11 place-items-center rounded-full bg-white/10 text-xl text-white" aria-label="Close photo">×</button>
          {items.length > 1 && (
            <>
              <button type="button" onClick={() => go(-1)} className="absolute left-3 top-1/2 grid h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-2xl text-white" aria-label="Previous photo">‹</button>
              <button type="button" onClick={() => go(1)} className="absolute right-3 top-1/2 grid h-12 w-12 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-2xl text-white" aria-label="Next photo">›</button>
            </>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
