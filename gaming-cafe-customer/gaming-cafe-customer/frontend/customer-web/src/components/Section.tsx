import type { ReactNode } from 'react';
import { GradTitle } from './GradTitle.js';

/** Section shell: left-aligned heading, optional intro and a "see all" link. */
export function Section({ id, title, intro, more, children, className = '', gradTitle = false }: { id: string; title: string; intro?: ReactNode; more?: { href: string; label: string }; children: ReactNode; className?: string; gradTitle?: boolean }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={`section-band reveal mx-auto max-w-7xl px-5 py-16 md:px-8 md:py-24 ${className}`}>
      <div className={gradTitle ? 'sec-head-center' : 'flex flex-wrap items-end justify-between gap-4'}>
        <div className={gradTitle ? '' : 'max-w-2xl'}>
          {gradTitle ? <GradTitle id={`${id}-title`} text={title} /> : <SectionTitle id={`${id}-title`} title={title} />}
          {intro && <p className="mt-4 text-lg leading-relaxed text-muted">{intro}</p>}
        </div>
        {more && (
          <a href={more.href} className="section-more inline-flex items-center gap-2">
            {more.label}
            <span aria-hidden>→</span>
          </a>
        )}
      </div>
      <div className="mt-12">{children}</div>
    </section>
  );
}

/** Two-tone section heading: the last word in brand red (one-word titles get a short red bar under them instead). */
function SectionTitle({ id, title }: { id: string; title: string }) {
  const words = title.trim().split(/\s+/);
  const last = words.pop() ?? '';
  return (
    <h2 id={id} className={`section-title text-[clamp(2rem,4.2vw,3.25rem)] font-bold leading-[1.05]${words.length ? '' : ' is-single'}`}>
      {words.length > 0 && <>{words.join(' ')} </>}
      {words.length > 0 ? <span className="tw-hl">{last}</span> : last}
    </h2>
  );
}

/** `compact`: a centred heading with less space around it, for pages whose content should start close to the heading. */
export function PageHeader({ title, intro, children, compact = false }: { title: string; intro?: ReactNode; children?: ReactNode; compact?: boolean }) {
  return (
    <header className="relative overflow-hidden border-b border-line/60 bg-bg-2/40">
      <div aria-hidden className="pointer-events-none absolute -right-32 -top-40 h-96 w-96 rounded-full bg-brand/20 blur-3xl" />
      <div className={`relative mx-auto max-w-7xl px-5 md:px-8 ${compact ? 'pb-5 pt-28 text-center md:pb-6 md:pt-32' : 'pb-12 pt-32 md:pb-16 md:pt-40'}`}>
        <h1 className={`max-w-4xl text-[clamp(2.5rem,6vw,4.75rem)] font-bold leading-[1.02] ${compact ? 'mx-auto' : ''}`}>{title}</h1>
        {intro && <p className={`max-w-2xl text-lg leading-relaxed text-muted ${compact ? 'mx-auto mt-3' : 'mt-5'}`}>{intro}</p>}
        {children}
      </div>
    </header>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-card border border-dashed border-line px-6 py-12 text-center text-muted">{children}</p>;
}
