import { useData } from 'vike-react/useData';
import { Markdown } from '../../../src/components/Markdown.js';
import { breadcrumb, Meta } from '../../../src/components/Meta.js';
import type { Data } from './+data.js';

export default function Page() {
  const d = useData<Data>();
  return (
    <main id="main" className="mx-auto max-w-3xl px-5 pb-24 pt-32 md:pt-40">
      <Meta title={d.policy.title} description={`${d.policy.title} for ${d.site.tenant.name}.`} jsonLd={[breadcrumb(d.origin, [[d.policy.title, `/policies/${d.key}`]])]} />
      <h1 className="text-[clamp(2.25rem,5vw,3.5rem)] font-bold leading-[1.05]">{d.policy.title}</h1>
      <div className="mt-10"><Markdown source={d.policy.body} /></div>
    </main>
  );
}
