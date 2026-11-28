import { useCallback, useEffect, useRef, useState } from 'react';
import { Scene3D } from './Scene3D.js';

/**
 * Animated site backdrop (decorative only, hidden from assistive technology):
 *  - the background photo slowly "breathes" (zooms in and out) inside a 3D stage;
 *  - on devices with a mouse, the stage tilts slightly towards the pointer (parallax depth);
 *  - a soft red glow pulses behind the dragon's head; embers float up from the bottom.
 * Everything is CSS transforms/opacity (GPU friendly). With "reduce motion" switched on, the backdrop stays still
 * (styles.css) and the pointer tilt is not attached.
 */

/** Deterministic ember layout (same on server and client, so hydration never differs). */
const EMBERS = Array.from({ length: 18 }, (_, i) => {
  const r = (n: number) => ((Math.sin((i + 1) * n) + 1) / 2) % 1;
  return {
    left: `${Math.round(r(12.9898) * 100)}%`,
    size: `${2 + Math.round(r(78.233) * 3)}px`,
    duration: `${9 + Math.round(r(37.719) * 9)}s`,
    delay: `-${Math.round(r(93.989) * 18)}s`,
    drift: `${Math.round((r(17.13) - 0.5) * 80)}px`,
  };
});

const MAX_TILT_DEG = 3;

export function BackgroundFX() {
  const tilt = useRef<HTMLDivElement>(null);
  /** True once the live 3D scene renders; its particles then replace the CSS embers. */
  const [live3d, setLive3d] = useState(false);
  const on3dReady = useCallback(() => setLive3d(true), []);

  useEffect(() => {
    const el = tilt.current;
    if (!el) return;
    const fine = window.matchMedia('(pointer: fine)').matches;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!fine || reduced) return;
    let frame = 0;
    const onMove = (e: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const x = e.clientX / window.innerWidth - 0.5;
        const y = e.clientY / window.innerHeight - 0.5;
        el.style.setProperty('--tilt-y', `${(x * MAX_TILT_DEG * 2).toFixed(2)}deg`);
        el.style.setProperty('--tilt-x', `${(-y * MAX_TILT_DEG * 2).toFixed(2)}deg`);
      });
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <>
    {/* The 3D layer sits above the site's dimming overlay (own fixed layer), so the neon is not darkened. */}
    <div aria-hidden="true" className={`fx-3d-layer${live3d ? ' is-on' : ''}`}>
      <Scene3D onReady={on3dReady} />
    </div>
    <div aria-hidden="true" className={`fx-stage${live3d ? ' is-3d' : ''}`}>
      <div ref={tilt} className="fx-tilt">
        <div className="fx-image" />
        <div className="fx-glow" />
      </div>
      <div className="fx-embers">
        {EMBERS.map((e, i) => (
          <span key={i} style={{ left: e.left, width: e.size, height: e.size, animationDuration: e.duration, animationDelay: e.delay, ['--drift' as string]: e.drift }} />
        ))}
      </div>
    </div>
    </>
  );
}
