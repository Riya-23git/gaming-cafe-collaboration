import { useData } from 'vike-react/useData';
import { FilterChips } from '../../src/components/blocks.js';
import { Img } from '../../src/components/Img.js';
import { breadcrumb, Meta } from '../../src/components/Meta.js';
import { Empty, PageHeader } from '../../src/components/Section.js';
import { fmtDate } from '../../src/lib/format.js';
import { useT } from '../../src/lib/i18n.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  const t = useT();
  const tz = d.site.tenant.timezone;
  const [lead, ...rest] = d.posts;
  const link = (page: number) => `/blog?${new URLSearchParams({ ...(d.category ? { category: d.category } : {}), page: String(page) })}`;
  return (
    <main id="main">
      <Meta title={d.page > 1 ? `${t('nav_blog')}, page ${d.page}` : t('nav_blog')} description={`News, guides and game picks from ${d.site.tenant.name}.`} jsonLd={[breadcrumb(d.origin, [[t('nav_blog'), '/blog']])]} />
      <PageHeader title={t('nav_blog')}>
        {d.categories.length > 1 && <div className="mt-8"><FilterChips base="/blog" param="category" current={d.category} options={d.categories.map((c) => [c.name, c.name])} /></div>}
      </PageHeader>
      <div className="mx-auto max-w-7xl px-5 py-12 md:px-8 md:py-16">
        {!lead && <Empty>No posts yet.</Empty>}
        {lead && (
          <a href={`/blog/${lead.slug}`} className="group grid gap-8 lg:grid-cols-[1.2fr_0.8fr] lg:items-center">
            {lead.coverImageUrl ? <Img src={lead.coverImageUrl} alt="" priority sizes="(min-width:1024px) 60vw, 100vw" width={1600} height={900} className="aspect-[16/9] w-full rounded-[1.75rem] object-cover" /> : <div aria-hidden className="aspect-[16/9] rounded-[1.75rem] bg-elevated" />}
            <div>
              <p className="text-sm text-muted"><time dateTime={lead.publishedAt}>{fmtDate(lead.publishedAt, tz)}</time>{lead.category ? `, ${lead.category}` : ''}</p>
              <h2 className="mt-2 text-[clamp(1.75rem,3.5vw,2.75rem)] font-bold leading-[1.08] group-hover:text-brand-2">{lead.title}</h2>
              {lead.excerpt && <p className="mt-4 text-lg leading-relaxed text-muted">{lead.excerpt}</p>}
            </div>
          </a>
        )}
        {rest.length > 0 && (
          <ul className="mt-16 grid gap-x-8 gap-y-12 md:grid-cols-2 lg:grid-cols-3">
            {rest.map((p) => (
              <li key={p.id}>
                <a href={`/blog/${p.slug}`} className="group block">
                  {p.coverImageUrl && <Img src={p.coverImageUrl} alt="" sizes="(min-width:1024px) 33vw, 100vw" width={960} height={540} className="aspect-[16/9] w-full rounded-2xl object-cover" />}
                  <p className="mt-4 text-sm text-muted"><time dateTime={p.publishedAt}>{fmtDate(p.publishedAt, tz)}</time></p>
                  <h3 className="mt-1 text-xl font-semibold group-hover:text-brand-2">{p.title}</h3>
                  {p.excerpt && <p className="mt-2 line-clamp-3 text-muted">{p.excerpt}</p>}
                </a>
              </li>
            ))}
          </ul>
        )}
        {(d.page > 1 || d.hasNext) && (
          <nav aria-label="Pagination" className="mt-16 flex justify-between text-sm">
            {d.page > 1 ? <a rel="prev" href={link(d.page - 1)} className="text-brand-2 hover:underline">Newer posts</a> : <span />}
            {d.hasNext && <a rel="next" href={link(d.page + 1)} className="text-brand-2 hover:underline">Older posts</a>}
          </nav>
        )}
      </div>
    </main>
  );
}
