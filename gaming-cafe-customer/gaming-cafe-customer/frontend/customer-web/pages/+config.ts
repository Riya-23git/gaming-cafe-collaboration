import type { Config } from 'vike/types';
import vikeReact from 'vike-react/config';

/** `vike build --mode demo` (pnpm build:demo): pre-render every page to static HTML with the demo data, for free static
 *  hosting (Netlify, Vercel, GitHub Pages, Cloudflare Pages …). Normal builds stay fully server-rendered. */
const argv = typeof process !== 'undefined' ? process.argv : [];
const DEMO = argv.some((a, i) => a === '--mode=demo' || (a === '--mode' && argv[i + 1] === 'demo'));

export default {
  extends: [vikeReact],
  lang: 'en',
  // Every page is server-rendered (SEO). No prerendering: content is tenant-specific per host (except the demo build).
  ssr: true,
  prerender: DEMO ? { partial: true } : false,
} satisfies Config;
