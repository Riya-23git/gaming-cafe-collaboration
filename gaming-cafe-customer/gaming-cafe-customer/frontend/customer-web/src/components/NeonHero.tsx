import type { ReactNode } from 'react';
import { themePosterUrl, themeVideoUrl } from '../lib/theme-video.js';
import { GradTitle } from './GradTitle.js';

/**
 * Page header in the site's neon style: a game clip glowing behind a gradient title, with a kicker line and intro.
 * Same look as the booking page hero (.bk-hero). `video` is a theme key from lib/theme-video (e.g. "fc").
 */
export function NeonHero({ kicker, title, intro, video, children }: { kicker?: string; title: string; intro?: ReactNode; video?: string; children?: ReactNode }) {
  return (
    <header className="bk-hero nh">
      {video && <video className="bk-hero-bg" src={themeVideoUrl(video)} poster={themePosterUrl(video)} autoPlay muted loop playsInline aria-hidden="true" />}
      <div className="bk-hero-inner mx-auto max-w-7xl px-5 md:px-8">
        {kicker && <p className="bk-kicker nh-rise">● {kicker}</p>}
        <div className="nh-rise" style={{ animationDelay: '80ms' }}><GradTitle as="h1" text={title} className="nh-title" /></div>
        {intro && <p className="bk-sub nh-rise" style={{ animationDelay: '180ms' }}>{intro}</p>}
        {children && <div className="nh-rise" style={{ animationDelay: '280ms' }}>{children}</div>}
      </div>
    </header>
  );
}
