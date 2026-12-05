import { useEffect, useRef } from 'react';
import type { ExperienceContent } from '../lib/types.js';
import { Img } from './Img.js';

/**
 * Pinned scroll story (GSAP ScrollTrigger) for the cafe's experiences. The server renders a plain list;
 * on wide screens with motion allowed, the section pins and each experience takes over in turn.
 */
export function ExperienceStory({ items, title }: { items: ExperienceContent['items']; title: string }) {
  const root = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = root.current;
    if (!el || items.length < 2) return;
    if (document.documentElement.dataset.world) return; // inside the 3D game world it is a holo-panel, not a pinned story
    const mq = window.matchMedia('(min-width: 1024px) and (prefers-reduced-motion: no-preference)');
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    const setup = async () => {
      cleanup?.();
      cleanup = undefined;
      if (!mq.matches) return;
      const [{ gsap }, { ScrollTrigger }] = await Promise.all([import('gsap'), import('gsap/ScrollTrigger')]);
      if (cancelled) return;
      gsap.registerPlugin(ScrollTrigger);
      el.classList.add('is-pinned');
      const panels = [...el.querySelectorAll<HTMLElement>('[data-panel]')];
      const ticks = [...el.querySelectorAll<HTMLElement>('[data-tick]')];
      const ctx = gsap.context(() => {
        gsap.set(panels.slice(1), { autoAlpha: 0, yPercent: 8 });
        const tl = gsap.timeline({
          scrollTrigger: {
            trigger: el,
            start: 'top top',
            end: () => `+=${window.innerHeight * (panels.length - 0.4)}`,
            pin: true,
            scrub: 0.6,
            onUpdate: (st) => {
              const idx = Math.min(panels.length - 1, Math.floor(st.progress * panels.length));
              ticks.forEach((t, i) => t.toggleAttribute('data-on', i === idx));
            },
          },
        });
        panels.slice(1).forEach((p, i) => {
          tl.to(panels[i]!, { autoAlpha: 0, yPercent: -8, duration: 1 }).to(p, { autoAlpha: 1, yPercent: 0, duration: 1 }, '<0.2');
        });
      }, el);
      cleanup = () => {
        ctx.revert();
        el.classList.remove('is-pinned');
      };
    };
    void setup();
    const onChange = () => void setup();
    mq.addEventListener('change', onChange);
    return () => {
      cancelled = true;
      mq.removeEventListener('change', onChange);
      cleanup?.();
    };
  }, [items.length]);

  return (
    <section ref={root} id="experience" aria-labelledby="experience-title" className="experience relative">
      <div className="experience-inner mx-auto grid max-w-7xl gap-10 px-5 py-20 md:px-8 lg:min-h-dvh lg:grid-cols-[0.8fr_1.2fr] lg:items-center lg:py-0">
        <div>
          <h2 id="experience-title" className="text-[clamp(2rem,4.2vw,3.25rem)] font-bold leading-[1.05]">{title}</h2>
          <ol className="experience-ticks mt-8 hidden gap-3 lg:grid" aria-hidden>
            {items.map((it, i) => (
              <li key={i} data-tick data-on={i === 0 ? '' : undefined} className="flex items-center gap-3 text-sm text-muted transition-colors">
                <span className="h-px w-8 bg-current transition-[width]" />
                {it.title}
              </li>
            ))}
          </ol>
        </div>
        <div className="experience-stage relative grid gap-8">
          {items.map((it, i) => (
            <article
              key={i}
              data-panel
              className="experience-panel flex flex-col overflow-hidden rounded-[1.75rem] border border-line bg-card"
              style={it.imageUrl ? undefined : { background: `radial-gradient(circle at ${i % 2 ? '80% 20%' : '20% 20%'}, color-mix(in oklab, var(--brand-${i % 2 ? 'secondary' : 'primary'}) 22%, transparent), transparent 60%), var(--color-card)` }}
            >
              {it.imageUrl && <Img src={it.imageUrl} alt="" sizes="(min-width:1024px) 60vw, 100vw" className="aspect-[16/9] w-full object-cover" width={1600} height={900} />}
              <div className={`p-6 md:p-8 ${it.imageUrl ? '' : 'mt-auto lg:p-12'}`}>
                <h3 className={it.imageUrl ? 'text-2xl font-semibold md:text-3xl' : 'text-3xl font-bold md:text-5xl'}>{it.title}</h3>
                {it.description && <p className="mt-3 max-w-xl leading-relaxed text-muted">{it.description}</p>}
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}
