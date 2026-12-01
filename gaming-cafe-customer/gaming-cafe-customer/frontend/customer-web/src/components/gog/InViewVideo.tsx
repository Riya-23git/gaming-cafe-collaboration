import { useEffect, useRef } from 'react';

/**
 * Muted looping clip that only downloads and plays while it is on screen (pauses when scrolled away), so a row of game
 * videos costs nothing until the visitor reaches it. The poster shows until then, and is all that shows for visitors
 * who prefer reduced motion.
 */
export function InViewVideo({ src, poster, className }: { src: string; poster?: string; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const v = ref.current;
    if (!v || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e) return;
        if (e.isIntersecting) {
          if (!v.src) v.src = src; // first time on screen: start loading
          void v.play().catch(() => {});
        } else {
          v.pause();
        }
      },
      { threshold: 0.25 },
    );
    io.observe(v);
    return () => io.disconnect();
  }, [src]);

  return <video ref={ref} poster={poster} muted loop playsInline preload="none" aria-hidden className={className} />;
}
