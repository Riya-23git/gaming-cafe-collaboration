import { useConfig } from 'vike-react/useConfig';
import { metaDescription } from '../lib/format.js';
import { useSite, seoOf } from '../lib/site.js';

interface MetaProps {
  title?: string;
  description?: string;
  image?: string | null;
  /** JSON-LD objects for this page (built only from real configured data). */
  jsonLd?: object[];
  type?: 'website' | 'article';
  noindex?: boolean;
}

const json = (o: object) => JSON.stringify(o).replace(/</g, '\\u003c');

/** Per-page SEO: title, description, canonical, Open Graph, Twitter and JSON-LD — rendered on the server. */
export function Meta({ title, description, image, jsonLd = [], type = 'website', noindex }: MetaProps) {
  const config = useConfig();
  const { site, origin, path, locale } = useSite();
  const seo = seoOf(site);
  const fullTitle = title ? `${title} | ${site.tenant.name}` : (seo?.title ?? site.tenant.name);
  const desc = metaDescription(description ?? seo?.description ?? `${site.tenant.name}: gaming cafe in ${site.branches.map((b) => b.city).filter((c, i, a) => a.indexOf(c) === i).join(', ')}.`);
  const canonical = `${origin}${path === '/' ? '/' : path.replace(/\/$/, '')}`;
  // Fallback: the cafe's generated share card (name, cities, brand colour), so every page has a preview.
  const img = image ?? seo?.ogImageUrl ?? '/og-image.png';
  const absImg = img.startsWith('/') ? `${origin}${img}` : img;
  config({
    title: fullTitle,
    description: desc,
    lang: locale === 'ta' ? 'ta' : 'en-IN',
    Head: (
      <>
        <link rel="canonical" href={canonical} />
        {noindex && <meta name="robots" content="noindex" />}
        <meta property="og:type" content={type} />
        <meta property="og:site_name" content={site.tenant.name} />
        <meta property="og:title" content={fullTitle} />
        <meta property="og:description" content={desc} />
        <meta property="og:url" content={canonical} />
        <meta property="og:locale" content={locale === 'ta' ? 'ta_IN' : 'en_IN'} />
        {absImg && <meta property="og:image" content={absImg} />}
        <meta name="twitter:card" content={absImg ? 'summary_large_image' : 'summary'} />
        <meta name="twitter:title" content={fullTitle} />
        <meta name="twitter:description" content={desc} />
        {absImg && <meta name="twitter:image" content={absImg} />}
        {site.tenant.supportedLocales.length > 1 &&
          site.tenant.supportedLocales.map((l) => <link key={l} rel="alternate" hrefLang={l === 'ta' ? 'ta' : 'en-IN'} href={`${canonical}?lang=${l}`} />)}
        {jsonLd.map((o, i) => (
          <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: json(o) }} />
        ))}
      </>
    ),
  });
  return null;
}

/** schema.org BreadcrumbList for inner pages. */
export function breadcrumb(origin: string, trail: Array<[string, string]>) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [['Home', '/'] as [string, string], ...trail].map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: `${origin}${path}` })),
  };
}
