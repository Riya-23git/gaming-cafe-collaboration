import { useEffect, useRef, useState } from 'react';

/**
 * Hero backdrop: soft red light streaks slanting across the black hero and drifting slowly sideways, brightest on the
 * right (the headline side stays dark). Plain 2D canvas, decorative only (hidden from assistive technology).
 *  - Pauses when the hero is scrolled out of view or the tab is hidden.
 *  - With "reduce motion" switched on, one still frame is drawn.
 *  - Fades in after the first frame (styles.css: .hero-streaks.is-on), so the server render is simply black.
 */

/** Deterministic streak layout (no Math.random, so every visit looks the same). */
const STREAKS = Array.from({ length: 16 }, (_, i) => {
  const r = (n: number) => (Math.sin((i + 1) * n) + 1) / 2;
  return {
    offset: r(12.9898),
    width: 0.025 + r(78.233) * 0.07, // share of the canvas diagonal
    speed: 0.004 + r(37.719) * 0.01, // share of the diagonal per second
    alpha: 0.18 + r(93.989) * 0.42,
    pink: r(17.13) > 0.72, // a few streaks lean towards hot pink
    pulse: r(5.31) * Math.PI * 2,
  };
});

/** Slant of the streaks: tops lean left ("\"), like light falling across the room. */
const ANGLE = -0.5;

export function HeroStreaks() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [on, setOn] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w = 0;
    let h = 0;
    let frame = 0;
    let visible = true;
    let start = performance.now();
    let elapsed = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (t: number) => {
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, w, h);
      const diag = Math.hypot(w, h);
      ctx.save();
      ctx.translate(w / 2, h / 2);
      ctx.rotate(ANGLE);
      ctx.globalCompositeOperation = 'lighter';
      for (const s of STREAKS) {
        const pos = ((s.offset + t * s.speed) % 1.2) - 0.6; // -0.6 … 0.6 of the diagonal, wraps around
        const x = pos * diag;
        const sw = s.width * diag;
        const a = s.alpha * (0.75 + 0.25 * Math.sin(t * 0.8 + s.pulse));
        const core = s.pink ? `rgba(255, 0, 110, ${a})` : `rgba(220, 38, 38, ${a})`;
        const g = ctx.createLinearGradient(x - sw / 2, 0, x + sw / 2, 0);
        g.addColorStop(0, 'rgba(220, 38, 38, 0)');
        g.addColorStop(0.5, core);
        g.addColorStop(1, 'rgba(220, 38, 38, 0)');
        ctx.fillStyle = g;
        ctx.fillRect(x - sw / 2, -diag, sw, diag * 2);
      }
      ctx.restore();
      // Soft red bloom on the right, behind the streaks.
      const bloom = ctx.createRadialGradient(w * 0.78, h * 0.5, 0, w * 0.78, h * 0.5, Math.max(w, h) * 0.55);
      bloom.addColorStop(0, 'rgba(220, 38, 38, 0.16)');
      bloom.addColorStop(1, 'rgba(220, 38, 38, 0)');
      ctx.fillStyle = bloom;
      ctx.fillRect(0, 0, w, h);
      // Keep the streaks strongest on the right, fading out towards the headline and the top/bottom edges.
      ctx.globalCompositeOperation = 'destination-in';
      const fadeX = ctx.createLinearGradient(0, 0, w, 0);
      fadeX.addColorStop(0, 'rgba(0, 0, 0, 0.12)');
      fadeX.addColorStop(0.45, 'rgba(0, 0, 0, 0.55)');
      fadeX.addColorStop(1, 'rgba(0, 0, 0, 1)');
      ctx.fillStyle = fadeX;
      ctx.fillRect(0, 0, w, h);
      const fadeY = ctx.createLinearGradient(0, 0, 0, h);
      fadeY.addColorStop(0, 'rgba(0, 0, 0, 0.35)');
      fadeY.addColorStop(0.3, 'rgba(0, 0, 0, 1)');
      fadeY.addColorStop(0.8, 'rgba(0, 0, 0, 1)');
      fadeY.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = fadeY;
      ctx.fillRect(0, 0, w, h);
    };

    const loop = (now: number) => {
      frame = requestAnimationFrame(loop);
      draw(elapsed + (now - start) / 1000);
    };
    const play = () => {
      if (frame || reduced || !visible || document.hidden) return;
      start = performance.now();
      frame = requestAnimationFrame(loop);
    };
    const pause = () => {
      if (!frame) return;
      cancelAnimationFrame(frame);
      frame = 0;
      elapsed += (performance.now() - start) / 1000;
    };

    resize();
    draw(0);
    setOn(true);
    play();

    const onResize = () => {
      resize();
      if (!frame) draw(elapsed);
    };
    const onVisibility = () => (document.hidden ? pause() : play());
    const io = new IntersectionObserver(([e]) => {
      visible = e?.isIntersecting ?? true;
      if (visible) play();
      else pause();
    });
    io.observe(canvas);
    window.addEventListener('resize', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      pause();
      io.disconnect();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  return (
    <div aria-hidden="true" className={`hero-streaks${on ? ' is-on' : ''}`}>
      <canvas ref={ref} />
    </div>
  );
}
