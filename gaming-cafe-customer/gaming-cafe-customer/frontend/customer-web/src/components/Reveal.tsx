import { useEffect } from 'react';
import { usePageContext } from 'vike-react/usePageContext';

/**
 * Scroll reveal: elements with the `reveal` class fade and slide up the first time they enter the screen.
 * Progressive: the hidden starting state only applies once this script has added `reveal-ready` to <html>, so content
 * is always visible without JavaScript. Skipped entirely when the visitor prefers reduced motion.
 * Re-runs on client-side navigation so the new page's sections are observed too.
 */
export function RevealOnScroll() {
  const { urlPathname } = usePageContext();

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
    const root = document.documentElement;
    root.classList.add('reveal-ready');
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          e.target.classList.add('is-visible');
          io.unobserve(e.target);
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
    );
    document.querySelectorAll('.reveal:not(.is-visible)').forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [urlPathname]);

  return null;
}
