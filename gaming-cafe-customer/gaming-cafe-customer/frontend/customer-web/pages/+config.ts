import type { Config } from 'vike/types';
import vikeReact from 'vike-react/config';

export default {
  extends: [vikeReact],
  lang: 'en',
  // Every page is server-rendered (SEO). No prerendering: content is tenant-specific per host.
  ssr: true,
  prerender: false,
} satisfies Config;
