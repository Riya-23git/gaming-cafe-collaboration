import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Controller, useFieldArray, useForm, type Control, type UseFormRegister } from 'react-hook-form';
import { CONTENT_KEYS, schemaForContentKey, type ContentKey } from '@gcs/validation';
import { Alert, Badge, Button, Card, Field, Input, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth, useProfile } from '../context/auth.js';
import { ImageUpload, type Purpose } from '../components/image-upload.js';
import { CAFE_BRANDING_KEY } from '../components/cafe-logo.js';
import { errText, fieldError, Loading, PageHeader } from '../components/kit.js';

/** Declarative layouts for each content block; validation comes from the shared Zod schemas. */
type Leaf = { name: string; label: string; kind: 'text' | 'textarea' | 'color' | 'image' | 'number' | 'select'; options?: string[]; hint?: string; purpose?: Purpose };
type ListDef = { name: string; label: string; kind: 'list'; item: Leaf[]; max: number };
type Def = Leaf | ListDef;

const LAYOUTS: Record<string, Def[]> = {
  branding: [
    { name: 'primaryColor', label: 'Primary colour', kind: 'color' },
    { name: 'secondaryColor', label: 'Secondary colour', kind: 'color' },
    { name: 'accentColor', label: 'Accent colour', kind: 'color' },
    { name: 'logoUrl', label: 'Logo', kind: 'image' },
    { name: 'faviconUrl', label: 'App icon / favicon', kind: 'image' },
    { name: 'headingFont', label: 'Heading font', kind: 'select', options: ['Space Grotesk', 'Rajdhani', 'Inter'] },
    { name: 'bodyFont', label: 'Body font', kind: 'select', options: ['Inter', 'Space Grotesk'] },
  ],
  hero: [
    { name: 'eyebrow', label: 'Small line above the headline', kind: 'text' },
    { name: 'headline', label: 'Headline', kind: 'text' },
    { name: 'subheadline', label: 'Supporting text', kind: 'textarea' },
    { name: 'primaryCta.label', label: 'Main button text', kind: 'text' },
    { name: 'primaryCta.href', label: 'Main button link', kind: 'text' },
    { name: 'secondaryCta.label', label: 'Second button text', kind: 'text' },
    { name: 'secondaryCta.href', label: 'Second button link', kind: 'text' },
    { name: 'media.type', label: 'Background type', kind: 'select', options: ['image', 'video'] },
    { name: 'media.url', label: 'Background image', kind: 'image' },
    { name: 'media.alt', label: 'Image description (for screen readers)', kind: 'text' },
  ],
  facilities: [
    {
      name: 'items',
      label: 'Cards under the homepage headline (e.g. AC Environment, Free Wi-Fi, Snacks Available, Premium Seating)',
      kind: 'list',
      max: 6,
      item: [
        { name: 'label', label: 'Label', kind: 'text' },
        { name: 'photoUrl', label: 'Background photo', kind: 'image', purpose: 'hero' },
        { name: 'href', label: 'Link (optional)', kind: 'text', hint: 'e.g. /menu' },
      ],
    },
  ],
  priceList: [
    { name: 'title', label: 'Heading', kind: 'text', hint: 'e.g. Price list' },
    {
      name: 'items',
      label: 'Price cards on the Pricing page (one per group size)',
      kind: 'list',
      max: 6,
      item: [
        { name: 'players', label: 'Persons', kind: 'number', hint: '1 = 1 person, 2 = 2 persons…' },
        { name: 'price30', label: '30 minutes (₹)', kind: 'number' },
        { name: 'price60', label: '1 hour (₹)', kind: 'number' },
      ],
    },
  ],
  seo: [
    { name: 'title', label: 'Page title (≤ 70 characters)', kind: 'text' },
    { name: 'description', label: 'Search description (≤ 160 characters)', kind: 'textarea' },
    { name: 'ogImageUrl', label: 'Share image (WhatsApp, Facebook)', kind: 'image' },
  ],
  contact: [
    { name: 'phone', label: 'Phone', kind: 'text' },
    { name: 'whatsapp', label: 'WhatsApp', kind: 'text' },
    { name: 'email', label: 'Email', kind: 'text' },
    { name: 'note', label: 'Note (e.g. parking info)', kind: 'textarea' },
  ],
  social: ['instagram', 'facebook', 'youtube', 'x', 'discord'].map((n) => ({ name: n, label: n[0]!.toUpperCase() + n.slice(1), kind: 'text' as const, hint: 'https://…' })),
  stats: [{ name: 'items', label: 'Statistics (only real numbers)', kind: 'list', max: 6, item: [{ name: 'label', label: 'Label', kind: 'text' }, { name: 'value', label: 'Value', kind: 'number' }, { name: 'suffix', label: 'Suffix', kind: 'text', hint: 'e.g. +' }] }],
  experience: [{ name: 'items', label: 'Experience sections', kind: 'list', max: 8, item: [{ name: 'kind', label: 'Type', kind: 'select', options: ['PLAYSTATION', 'PC', 'VR', 'RACING', 'MULTIPLAYER', 'LOUNGE'] }, { name: 'title', label: 'Title', kind: 'text' }, { name: 'description', label: 'Description', kind: 'textarea' }, { name: 'imageUrl', label: 'Image', kind: 'image' }] }],
  faq: [{ name: 'items', label: 'Questions', kind: 'list', max: 40, item: [{ name: 'q', label: 'Question', kind: 'text' }, { name: 'a', label: 'Answer', kind: 'textarea' }] }],
  offers: [
    {
      name: 'items',
      label: 'Offers (shown on the Offers page and homepage)',
      kind: 'list',
      max: 12,
      item: [
        { name: 'kind', label: 'Type', kind: 'select', options: ['FIRST_BOOKING', 'WEEKDAY', 'GROUP', 'BIRTHDAY', 'LOYALTY', 'REFERRAL', 'PREPAID', 'OTHER'] },
        { name: 'title', label: 'Title', kind: 'text' },
        { name: 'description', label: 'Description', kind: 'textarea' },
        { name: 'code', label: 'Coupon code (optional)', kind: 'text', hint: 'Only if customers type a code' },
        { name: 'terms', label: 'Terms', kind: 'textarea' },
        { name: 'imageUrl', label: 'Image', kind: 'image', purpose: 'offer' },
      ],
    },
  ],
  footer: [
    { name: 'brandName', label: 'Brand name (big text in the middle of the footer)', kind: 'text', hint: 'Empty = cafe name' },
    { name: 'about', label: 'About text', kind: 'textarea' },
  ],
  policy: [{ name: 'title', label: 'Title', kind: 'text' }, { name: 'body', label: 'Policy text', kind: 'textarea' }],
};

const LABELS: Record<ContentKey, string> = {
  branding: 'Brand colours & logo', hero: 'Homepage hero', facilities: 'Homepage facility cards', priceList: 'Price list (Pricing page)', seo: 'Search & sharing (SEO)', contact: 'Contact', social: 'Social links', stats: 'Statistics', experience: 'Gaming experiences', offers: 'Offers', faq: 'FAQ', footer: 'Footer', 'policies.privacy': 'Privacy policy', 'policies.terms': 'Terms', 'policies.refund': 'Refund policy',
};

const layoutFor = (key: string) => LAYOUTS[key.startsWith('policies.') ? 'policy' : key]!;

function emptyFor(defs: Def[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const d of defs) {
    const path = d.name.split('.');
    let node = out;
    path.slice(0, -1).forEach((p) => (node = (node[p] ??= {}) as Record<string, unknown>));
    node[path[path.length - 1]!] = d.kind === 'list' ? [] : d.kind === 'image' ? null : d.kind === 'number' ? 0 : d.kind === 'color' ? '#F6C453' : d.kind === 'select' ? d.options![0] : '';
  }
  return out;
}

type Form = Record<string, unknown>;

function LeafField({ def, prefix, register, control, errors }: { def: Leaf; prefix: string; register: UseFormRegister<Form>; control: Control<Form>; errors: object }) {
  const name = `${prefix}${def.name}`;
  const err = fieldError(errors as never, name);
  if (def.kind === 'image') return <Controller control={control} name={name} render={({ field }) => <ImageUpload purpose={def.purpose ?? (name.includes('ogImage') ? 'og' : name.includes('items') ? 'experience' : name.startsWith('media') ? 'hero' : 'branding')} label={def.label} value={field.value as string | null} onChange={field.onChange} />} />;
  return (
    <Field label={def.label} hint={def.hint} error={err}>
      {(ids) =>
        def.kind === 'textarea' ? <Textarea {...ids} {...register(name)} rows={name.endsWith('body') ? 12 : 3} />
        : def.kind === 'select' ? <Select {...ids} {...register(name)}>{def.options!.map((o) => <option key={o} value={o}>{o}</option>)}</Select>
        : def.kind === 'color' ? (
          <div className="flex items-center gap-3">
            <Controller control={control} name={name} render={({ field }) => <input type="color" aria-label={`${def.label} picker`} className="h-10 w-14 rounded border border-line bg-transparent" value={String(field.value ?? '#000000')} onChange={field.onChange} />} />
            <Input {...ids} className="max-w-32 font-mono" {...register(name)} />
          </div>
        )
        : def.kind === 'number' ? <Input {...ids} type="number" {...register(name, { valueAsNumber: true })} />
        : <Input {...ids} {...register(name, def.hint === 'https://…' ? { setValueAs: (v: string) => v || '' } : {})} />
      }
    </Field>
  );
}

function ListField({ def, register, control, errors }: { def: ListDef; register: UseFormRegister<Form>; control: Control<Form>; errors: object }) {
  const { fields, append, remove, move } = useFieldArray({ control, name: def.name as never });
  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">{def.label}</legend>
      {fields.map((f, i) => (
        <Card key={f.id} className="space-y-3 p-4">
          {def.item.map((leaf) => <LeafField key={leaf.name} def={leaf} prefix={`${def.name}.${i}.`} register={register} control={control} errors={errors} />)}
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" disabled={i === 0} onClick={() => move(i, i - 1)}>Move up</Button>
            <Button size="sm" variant="ghost" className="text-danger" onClick={() => remove(i)}>Remove</Button>
          </div>
        </Card>
      ))}
      {fields.length < def.max && <Button size="sm" variant="glass" onClick={() => append(emptyFor(def.item) as never)}>Add</Button>}
    </fieldset>
  );
}

interface Block { key: string; locale: string; draft: Form | null; published: Form | null; version: number; publishedAt: string | null }

function Editor({ contentKey, locale }: { contentKey: ContentKey; locale: string }) {
  const qc = useQueryClient();
  const defs = layoutFor(contentKey);
  const q = useQuery({ queryKey: ['content', contentKey, locale], queryFn: () => api.get<Block>(`/api/v1/admin/content/${contentKey}?locale=${locale}`) });
  const { register, control, handleSubmit, reset, formState } = useForm<Form>({ resolver: zodResolver(schemaForContentKey(contentKey) as never) });
  useEffect(() => {
    if (q.data) reset(q.data.draft ?? emptyFor(defs));
  }, [q.data, reset, defs]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['content'] });
    void qc.invalidateQueries({ queryKey: ['content-list'] });
    void qc.invalidateQueries({ queryKey: CAFE_BRANDING_KEY }); // sidebar/login logo follows a newly published logo
  };
  const saveDraft = useMutation({ mutationFn: (v: Form) => api.put<Block>(`/api/v1/admin/content/${contentKey}?locale=${locale}`, v), onSuccess: refresh });
  const publish = useMutation({
    mutationFn: async (v: Form) => {
      await api.put(`/api/v1/admin/content/${contentKey}?locale=${locale}`, v);
      return api.post<{ version: number }>(`/api/v1/admin/content/${contentKey}/publish?locale=${locale}`);
    },
    onSuccess: refresh,
  });
  const discard = useMutation({ mutationFn: () => api.post(`/api/v1/admin/content/${contentKey}/discard?locale=${locale}`), onSuccess: refresh });
  if (q.isPending) return <Loading />;
  if (q.error) return <Alert>{errText(q.error)}</Alert>;
  const unpublished = JSON.stringify(q.data.draft) !== JSON.stringify(q.data.published);
  return (
    <form onSubmit={handleSubmit((v) => publish.mutate(v))} className="space-y-5" noValidate>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {q.data.publishedAt ? <Badge tone="success">live · v{q.data.version}</Badge> : <Badge>not published</Badge>}
        {unpublished && q.data.publishedAt && <Badge tone="warning">unpublished changes</Badge>}
        {q.data.publishedAt && <span className="text-muted">published {new Date(q.data.publishedAt).toLocaleString('en-IN')}</span>}
      </div>
      {defs.map((d) => (d.kind === 'list' ? <ListField key={d.name} def={d} register={register} control={control} errors={formState.errors} /> : <LeafField key={d.name} def={d} prefix="" register={register} control={control} errors={formState.errors} />))}
      {errText(saveDraft.error ?? publish.error ?? discard.error) && <Alert>{errText(saveDraft.error ?? publish.error ?? discard.error)}</Alert>}
      {publish.isSuccess && !formState.isDirty && <Alert tone="success">Published. Your website shows the new version now.</Alert>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={publish.isPending}>{publish.isPending ? 'Publishing…' : 'Publish'}</Button>
        <Button type="button" variant="glass" disabled={saveDraft.isPending} onClick={() => handleSubmit((v) => saveDraft.mutate(v))()}>Save draft</Button>
        {q.data.publishedAt && unpublished && <Button type="button" variant="ghost" onClick={() => discard.mutate()}>Discard changes</Button>}
      </div>
    </form>
  );
}

export function WebsitePage() {
  const { can } = useAuth();
  const profile = useProfile();
  const [key, setKey] = useState<ContentKey>('hero');
  // Website is English only (Tamil removed), so content is always edited in English.
  const locale = 'en';
  const keys = CONTENT_KEYS.filter((k) => (k === 'branding' ? can('branding:manage') : can('content:manage')));
  if (!keys.length) return <p className="text-muted">You do not have access to website content.</p>;
  const current = keys.includes(key) ? key : keys[0]!;
  return (
    <section aria-label="Website">
      <PageHeader
        title="Website"
        description="Edit, save as draft, then publish. Visitors only see published content."
        actions={<a className="text-sm text-brand-2 hover:underline" href="/" target="_blank" rel="noreferrer">View {profile.tenant.name} site ↗</a>}
      />
      <div className="grid gap-6 lg:grid-cols-[14rem_1fr]">
        <nav aria-label="Website sections" className="flex gap-1 overflow-x-auto lg:block lg:space-y-1">
          {keys.map((k) => (
            <button key={k} type="button" onClick={() => setKey(k)} className={`block shrink-0 rounded-xl px-3 py-2 text-left text-sm ${k === current ? 'bg-white/5 text-ink' : 'text-muted hover:bg-white/5'}`}>{LABELS[k]}</button>
          ))}
        </nav>
        <Card className="p-6">
          <div className="mb-5 flex items-center justify-between gap-4">
            <h2 className="text-lg font-semibold">{LABELS[current]}</h2>
          </div>
          <Editor key={`${current}-${locale}`} contentKey={current} locale={locale} />
        </Card>
      </div>
    </section>
  );
}
