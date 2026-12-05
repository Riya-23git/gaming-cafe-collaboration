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
    let inView = false;
    // In the 3D game world a panel can be "on screen" but far from the camera: play only in the panel being viewed.
    const update = () => {
      const panel = v.closest('.gw-panel');
      if (inView && (!panel || panel.classList.contains('is-active'))) {
        if (!v.src) v.src = src; // first time on screen: start loading
        void v.play().catch(() => {});
      } else {
        v.pause();
      }
    };
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e) return;
        inView = e.isIntersecting;
        update();
      },
      { threshold: 0.25 },
    );
    io.observe(v);
    window.addEventListener('gw-active', update);
    return () => {
      io.disconnect();
      window.removeEventListener('gw-active', update);
    };
  }, [src]);

  return <video ref={ref} poster={poster} muted loop playsInline preload="none" aria-hidden className={className} />;
}
