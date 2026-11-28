import { useData } from 'vike-react/useData';
import { Img } from '../../../src/components/Img.js';
import { Markdown } from '../../../src/components/Markdown.js';
import { breadcrumb, Meta } from '../../../src/components/Meta.js';
import { fmtDate } from '../../../src/lib/format.js';
import { useT } from '../../../src/lib/i18n.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const p = d.post;
  const tz = d.site.tenant.timezone;
  const abs = (u: string | null) => (u ? (u.startsWith('/') ? `${d.origin}${u}` : u) : undefined);
  const article = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: p.title,
    datePublished: p.publishedAt,
    dateModified: p.updatedAt,
    author: { '@type': 'Person', name: p.authorName },
    publisher: { '@type': 'Organization', name: d.site.tenant.name, url: d.origin },
    mainEntityOfPage: `${d.origin}/blog/${p.slug}`,
    inLanguage: p.locale === 'ta' ? 'ta' : 'en-IN',
    ...(p.coverImageUrl ? { image: abs(p.coverImageUrl) } : {}),
    ...(p.excerpt ? { description: p.excerpt } : {}),
  };
  return (
    <main id="main" className="pb-24">
      <Meta title={p.seoTitle ?? p.title} description={p.seoDescription ?? p.excerpt ?? undefined} image={p.coverImageUrl} type="article" jsonLd={[breadcrumb(d.origin, [[t('nav_blog'), '/blog'], [p.title, `/blog/${p.slug}`]]), article]} />
      <article lang={p.locale === 'ta' ? 'ta' : undefined}>
        <header className="mx-auto max-w-3xl px-5 pt-32 md:pt-40">
          <nav aria-label="Breadcrumb" className="text-sm text-muted"><a href="/blog" className="hover:text-ink">{t('nav_blog')}</a>{p.category && <> / <a href={`/blog?category=${encodeURIComponent(p.category)}`} className="hover:text-ink">{p.category}</a></>}</nav>
          <h1 className="mt-5 text-[clamp(2.25rem,5vw,3.75rem)] font-bold leading-[1.05]">{p.title}</h1>
          <p className="mt-5 text-muted">{p.authorName}, <time dateTime={p.publishedAt}>{fmtDate(p.publishedAt, tz, { day: 'numeric', month: 'long', year: 'numeric' })}</time></p>
        </header>
        {p.coverImageUrl && <div className="mx-auto mt-10 max-w-5xl px-5"><Img src={p.coverImageUrl} alt="" priority sizes="(min-width:1024px) 1024px, 100vw" width={1600} height={900} className="aspect-[16/9] w-full rounded-[1.75rem] object-cover" /></div>}
        <div className="mx-auto mt-12 max-w-3xl px-5">
          <Markdown source={p.content} />
          {p.tags && p.tags.length > 0 && <ul className="mt-12 flex flex-wrap gap-2">{p.tags.map((tag) => <li key={tag} className="rounded-full border border-line px-3 py-1 text-xs text-muted">{tag}</li>)}</ul>}
        </div>
      </article>
    </main>
  );
}
