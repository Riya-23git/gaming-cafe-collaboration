import type * as Three from 'three';

/**
 * Dynamic resolution for the WebGL scenes: watches the real frame time and lowers the render resolution when the
 * device struggles (and raises it again when there is headroom), so slower phones and laptops stay smooth instead of
 * stuttering. Call `tick(dt)` once per rendered frame.
 */
export function adaptiveResolution(renderer: Three.WebGLRenderer, opts: { max: number; min: number; target?: number }) {
  const target = opts.target ?? 1 / 50; // aim for ~50 fps or better
  let ratio = opts.max;
  let acc = 0;
  let n = 0;
  let cool = 0;
  renderer.setPixelRatio(ratio);
  return {
    get ratio() {
      return ratio;
    },
    tick(dt: number) {
      acc += dt;
      n++;
      cool = Math.max(0, cool - dt);
      if (n < 30 || cool > 0) return;
      const avg = acc / n;
      acc = 0;
      n = 0;
      let next = ratio;
      if (avg > target * 1.25 && ratio > opts.min) next = Math.max(opts.min, ratio - 0.15);
      else if (avg < target * 0.7 && ratio < opts.max) next = Math.min(opts.max, ratio + 0.1);
      if (next !== ratio) {
        ratio = next;
        renderer.setPixelRatio(ratio);
        cool = 1.5;
      }
    },
  };
}
