import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Select, Textarea } from '@gcs/ui';
import { api } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { MembersList, RegistrationsDialog } from './growth-admin.js';
import { ImageUpload, MultiImageUpload } from '../components/image-upload.js';
import { apiFieldErrors, DataTable, errText, PageHeader, ResourcePage, SaveBar } from '../components/kit.js';
import type { BranchRow, GameRow } from '../types.js';

/*
 * Website content managed by the cafe: gallery, blog, tournaments, party packages + enquiries,
 * memberships and review moderation. Validation is enforced by the shared Zod schemas on the API;
 * field errors from the API are shown next to the inputs.
 */

type FormProps<T> = { initial: T | null; save: (b: unknown) => Promise<void>; saving: boolean; error: unknown };
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 60);
const lines = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean);
const numOrNull = (v: unknown) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
/** <input type="datetime-local"> works in the browser's timezone; convert to/from ISO with offset. */
const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);
const fmt = (iso: string) => new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

function useBranches() {
  return useQuery({ queryKey: ['branches-all'], queryFn: () => api.get<BranchRow[]>('/api/v1/admin/branches?pageSize=100') });
}

// ---------------------------------------------------------------- Gallery
interface GalleryRow { id: string; category: string; title: string | null; altText: string; imageUrl: string; branchId: string | null; sortOrder: number; isPublished: boolean }
const GALLERY_CATS = [['INTERIOR', 'The space'], ['STATIONS', 'Stations'], ['TOURNAMENTS', 'Tournaments'], ['EVENTS', 'Events'], ['CUSTOMERS', 'Players']] as const;

function GalleryForm({ initial, save, saving, error }: FormProps<GalleryRow>) {
  const branches = useBranches();
  const { register, handleSubmit, control } = useForm({ defaultValues: initial ?? { category: 'INTERIOR', title: '', altText: '', imageUrl: '', branchId: '', sortOrder: 0, isPublished: true } });
  const fe = apiFieldErrors(error);
  return (
    <form className="space-y-4" noValidate onSubmit={handleSubmit((v) => save({ ...v, branchId: v.branchId || null, sortOrder: Number(v.sortOrder) || 0 }))}>
      <Controller control={control} name="imageUrl" render={({ field }) => <ImageUpload purpose="gallery" label="Photo" value={field.value || null} onChange={(u) => field.onChange(u ?? '')} />} />
      {fe.imageUrl && <p className="text-xs text-danger">{fe.imageUrl}</p>}
      <Field label="Describe the photo" hint="Read aloud by screen readers and used by Google Images." error={fe.altText}>{(ids) => <Input {...ids} {...register('altText')} />}</Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Caption (optional)" error={fe.title}>{(ids) => <Input {...ids} {...register('title')} />}</Field>
        <Field label="Category">{(ids) => <Select {...ids} {...register('category')}>{GALLERY_CATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>}</Field>
        {(branches.data?.length ?? 0) > 1 && <Field label="Branch">{(ids) => <Select {...ids} {...register('branchId')}><option value="">All branches</option>{branches.data!.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>}
        <Field label="Order" hint="Lower numbers show first.">{(ids) => <Input {...ids} type="number" min={0} {...register('sortOrder')} />}</Field>
      </div>
      <Checkbox label="Show on website" {...register('isPublished')} />
      <SaveBar saving={saving} error={error} />
    </form>
  );
}

export function GalleryAdminPage() {
  const { can } = useAuth();
  return (
    <ResourcePage<GalleryRow>
      title="Gallery"
      description="Photos for the website gallery. Only real photos of your cafe."
      endpoint="/gallery"
      archivable={false}
      canManage={can('content:manage')}
      newLabel="Add photo"
      columns={[
        { header: 'Photo', cell: (g) => <div className="flex items-center gap-3"><img src={g.imageUrl} alt="" className="h-12 w-16 rounded object-cover" /><span className="max-w-xs truncate">{g.title ?? g.altText}</span></div> },
        { header: 'Category', cell: (g) => GALLERY_CATS.find(([v]) => v === g.category)?.[1] ?? g.category },
        { header: '', cell: (g) => (g.isPublished ? <Badge tone="success">visible</Badge> : <Badge>hidden</Badge>) },
      ]}
      renderForm={(p) => <GalleryForm {...p} />}
    />
  );
}

// ---------------------------------------------------------------- Blog
interface BlogRow { id: string; title: string; slug: string; locale: string; excerpt: string | null; content: string; coverImageUrl: string | null; category: string | null; tags: string[]; authorName: string; status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'; publishedAt: string | null; seoTitle: string | null; seoDescription: string | null }

function BlogForm({ initial, save, saving, error }: FormProps<BlogRow>) {
  const { register, handleSubmit, control, getValues, setValue } = useForm({
    defaultValues: initial ? { ...initial, tags: initial.tags.join(', '), excerpt: initial.excerpt ?? '', category: initial.category ?? '', seoTitle: initial.seoTitle ?? '', seoDescription: initial.seoDescription ?? '' } : { title: '', slug: '', locale: 'en', excerpt: '', content: '', coverImageUrl: null as string | null, category: '', tags: '', authorName: '', status: 'DRAFT' as BlogRow['status'], seoTitle: '', seoDescription: '' },
  });
  const fe = apiFieldErrors(error);
  return (
    <form className="space-y-4" noValidate onSubmit={handleSubmit((v) => save({ ...v, tags: v.tags.split(',').map((t) => t.trim()).filter(Boolean) }))}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" error={fe.title}>{(ids) => <Input {...ids} {...register('title', { onBlur: (e: { target: { value: string } }) => !getValues('slug') && setValue('slug', slugify(e.target.value)) })} />}</Field>
        <Field label="URL name" error={fe.slug}>{(ids) => <Input {...ids} {...register('slug')} />}</Field>
        <Field label="Author" error={fe.authorName}>{(ids) => <Input {...ids} {...register('authorName')} />}</Field>
        <Field label="Language">{(ids) => <Select {...ids} {...register('locale')}><option value="en">English</option><option value="ta">தமிழ்</option></Select>}</Field>
        <Field label="Category" error={fe.category}>{(ids) => <Input {...ids} placeholder="Guides" {...register('category')} />}</Field>
        <Field label="Tags" hint="Comma separated" error={fe.tags}>{(ids) => <Input {...ids} {...register('tags')} />}</Field>
      </div>
      <Field label="Short summary" error={fe.excerpt}>{(ids) => <Textarea {...ids} rows={2} {...register('excerpt')} />}</Field>
      <Field label="Post" hint="Blank line between paragraphs. ## for a heading, - for a list, **bold**, [link](https://…)." error={fe.content}>{(ids) => <Textarea {...ids} rows={12} {...register('content')} />}</Field>
      <Controller control={control} name="coverImageUrl" render={({ field }) => <ImageUpload purpose="blog" label="Cover image" value={field.value} onChange={field.onChange} />} />
      <details className="rounded-xl border border-line p-4">
        <summary className="cursor-pointer text-sm font-medium">Search & sharing (optional)</summary>
        <div className="mt-4 space-y-4">
          <Field label="Search title" error={fe.seoTitle}>{(ids) => <Input {...ids} {...register('seoTitle')} />}</Field>
          <Field label="Search description" error={fe.seoDescription}>{(ids) => <Textarea {...ids} rows={2} {...register('seoDescription')} />}</Field>
        </div>
      </details>
      <Field label="Status">{(ids) => <Select {...ids} {...register('status')}><option value="DRAFT">Draft (not visible)</option><option value="PUBLISHED">Published</option><option value="ARCHIVED">Archived</option></Select>}</Field>
      <SaveBar saving={saving} error={error} />
    </form>
  );
}

export function BlogAdminPage() {
  const { can } = useAuth();
  return (
    <ResourcePage<BlogRow>
      title="Blog"
      endpoint="/blog"
      archivable={false}
      canManage={can('content:manage')}
      newLabel="New post"
      columns={[
        { header: 'Post', cell: (p) => <div><p className="font-medium">{p.title}</p><p className="text-xs text-muted">/blog/{p.slug}</p></div> },
        { header: 'Published', cell: (p) => (p.publishedAt ? fmt(p.publishedAt) : '—') },
        { header: '', cell: (p) => <Badge tone={p.status === 'PUBLISHED' ? 'success' : 'muted'}>{p.status.toLowerCase()}</Badge> },
      ]}
      renderForm={(p) => <BlogForm {...p} />}
    />
  );
}

// ---------------------------------------------------------------- Tournaments
interface TournamentRow { id: string; title: string; slug: string; gameId: string | null; branchId: string | null; bannerUrl: string | null; description: string | null; rules: string | null; format: 'SOLO' | 'TEAM'; teamSize: number; entryFee: string; prizeInfo: { summary: string; places: Array<{ place: string; prize: string }> }; maxSlots: number; registeredCount: number; registrationOpensAt: string | null; registrationClosesAt: string; startsAt: string; endsAt: string | null; status: string; game: { title: string } | null }
const T_STATUS = ['DRAFT', 'PUBLISHED', 'REGISTRATION_CLOSED', 'ONGOING', 'COMPLETED', 'CANCELLED'];

function TournamentForm({ initial, save, saving, error }: FormProps<TournamentRow>) {
  const games = useQuery({ queryKey: ['games-all'], queryFn: () => api.get<GameRow[]>('/api/v1/admin/games?pageSize=100') });
  const branches = useBranches();
  const { register, handleSubmit, control, getValues, setValue, watch } = useForm({
    defaultValues: {
      title: initial?.title ?? '', slug: initial?.slug ?? '', gameId: initial?.gameId ?? '', branchId: initial?.branchId ?? '', bannerUrl: initial?.bannerUrl ?? null,
      description: initial?.description ?? '', rules: initial?.rules ?? '', format: initial?.format ?? 'SOLO', teamSize: initial?.teamSize ?? 1, entryFee: initial?.entryFee ?? '0',
      prizeSummary: initial?.prizeInfo.summary ?? '', prizePlaces: (initial?.prizeInfo.places ?? []).map((p) => `${p.place}: ${p.prize}`).join('\n'), maxSlots: initial?.maxSlots ?? 16,
      registrationOpensAt: toLocalInput(initial?.registrationOpensAt), registrationClosesAt: toLocalInput(initial?.registrationClosesAt), startsAt: toLocalInput(initial?.startsAt), endsAt: toLocalInput(initial?.endsAt), status: initial?.status ?? 'DRAFT',
    },
  });
  const fe = apiFieldErrors(error);
  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={handleSubmit((v) =>
        save({
          title: v.title, slug: v.slug, gameId: v.gameId || null, branchId: v.branchId || null, bannerUrl: v.bannerUrl, description: v.description, rules: v.rules,
          format: v.format, teamSize: Number(v.teamSize), entryFee: String(v.entryFee), maxSlots: Number(v.maxSlots), status: v.status,
          prizeInfo: { summary: v.prizeSummary, places: lines(v.prizePlaces).map((l) => { const [place, ...prize] = l.split(':'); return { place: place!.trim(), prize: prize.join(':').trim() }; }) },
          registrationOpensAt: fromLocalInput(v.registrationOpensAt), registrationClosesAt: fromLocalInput(v.registrationClosesAt), startsAt: fromLocalInput(v.startsAt), endsAt: fromLocalInput(v.endsAt),
        }),
      )}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" error={fe.title}>{(ids) => <Input {...ids} {...register('title', { onBlur: (e: { target: { value: string } }) => !getValues('slug') && setValue('slug', slugify(e.target.value)) })} />}</Field>
        <Field label="URL name" error={fe.slug}>{(ids) => <Input {...ids} {...register('slug')} />}</Field>
        <Field label="Game">{(ids) => <Select {...ids} {...register('gameId')}><option value="">—</option>{games.data?.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</Select>}</Field>
        <Field label="Branch">{(ids) => <Select {...ids} {...register('branchId')}><option value="">—</option>{branches.data?.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>}</Field>
        <Field label="Format">{(ids) => <Select {...ids} {...register('format')}><option value="SOLO">Solo</option><option value="TEAM">Teams</option></Select>}</Field>
        {watch('format') === 'TEAM' && <Field label="Players per team" error={fe.teamSize}>{(ids) => <Input {...ids} type="number" min={2} {...register('teamSize')} />}</Field>}
        <Field label="Entry fee (₹)" error={fe.entryFee}>{(ids) => <Input {...ids} inputMode="decimal" {...register('entryFee')} />}</Field>
        <Field label={watch('format') === 'TEAM' ? 'Max teams' : 'Max players'} error={fe.maxSlots}>{(ids) => <Input {...ids} type="number" min={2} {...register('maxSlots')} />}</Field>
        <Field label="Registration opens" error={fe.registrationOpensAt}>{(ids) => <Input {...ids} type="datetime-local" {...register('registrationOpensAt')} />}</Field>
        <Field label="Registration closes" error={fe.registrationClosesAt}>{(ids) => <Input {...ids} type="datetime-local" {...register('registrationClosesAt')} />}</Field>
        <Field label="Starts" error={fe.startsAt}>{(ids) => <Input {...ids} type="datetime-local" {...register('startsAt')} />}</Field>
        <Field label="Ends (optional)" error={fe.endsAt}>{(ids) => <Input {...ids} type="datetime-local" {...register('endsAt')} />}</Field>
      </div>
      <Field label="Prize headline" hint="e.g. ₹10,000 prize pool" error={fe['prizeInfo.summary']}>{(ids) => <Input {...ids} {...register('prizeSummary')} />}</Field>
      <Field label="Prizes by place" hint="One per line, e.g. 1st: ₹6,000" error={fe['prizeInfo.places']}>{(ids) => <Textarea {...ids} rows={3} {...register('prizePlaces')} />}</Field>
      <Field label="Description" error={fe.description}>{(ids) => <Textarea {...ids} rows={4} {...register('description')} />}</Field>
      <Field label="Rules" error={fe.rules}>{(ids) => <Textarea {...ids} rows={6} {...register('rules')} />}</Field>
      <Controller control={control} name="bannerUrl" render={({ field }) => <ImageUpload purpose="tournament" label="Banner" value={field.value} onChange={field.onChange} />} />
      <Field label="Status">{(ids) => <Select {...ids} {...register('status')}>{T_STATUS.map((s) => <option key={s} value={s}>{s.replace('_', ' ').toLowerCase()}</option>)}</Select>}</Field>
      <SaveBar saving={saving} error={error} />
    </form>
  );
}

export function TournamentsAdminPage() {
  const { can } = useAuth();
  const [regs, setRegs] = useState<TournamentRow | null>(null);
  return (
    <>
    {regs && <RegistrationsDialog tournament={regs} onClose={() => setRegs(null)} />}
    <ResourcePage<TournamentRow>
      title="Tournaments"
      description="Published tournaments appear on the website. Players register and pay online (wallet or Razorpay); when it is full, new players join a waitlist."
      endpoint="/tournaments"
      archivable={false}
      canManage={can('content:manage')}
      newLabel="New tournament"
      columns={[
        { header: 'Tournament', cell: (t) => <div><p className="font-medium">{t.title}</p><p className="text-xs text-muted">{t.game?.title ?? ''}</p></div> },
        { header: 'Starts', cell: (t) => fmt(t.startsAt) },
        { header: 'Slots', cell: (t) => `${t.registeredCount}/${t.maxSlots}` },
        { header: '', cell: (t) => <Badge tone={t.status === 'PUBLISHED' ? 'success' : t.status === 'CANCELLED' ? 'danger' : 'muted'}>{t.status.replace('_', ' ').toLowerCase()}</Badge> },
        { header: ' ', cell: (t) => can('customer:view') && <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); setRegs(t); }}>Registrations</Button> },
      ]}
      renderForm={(p) => <TournamentForm {...p} />}
    />
    </>
  );
}

// ---------------------------------------------------------------- Event packages + enquiries
interface PackageRow { id: string; type: string; title: string; slug: string; description: string | null; priceFrom: string; inclusions: string[]; gallery: string[]; minGuests: number | null; maxGuests: number | null; durationMinutes: number | null; isActive: boolean; sortOrder: number }
interface EnquiryRow { id: string; name: string; phone: string; email: string | null; preferredDate: string | null; guests: number | null; message: string | null; status: 'NEW' | 'CONTACTED' | 'CONVERTED' | 'CLOSED'; createdAt: string; eventPackage: { title: string } | null; branch: { name: string } | null }
const PKG_TYPES = [['BIRTHDAY', 'Birthday'], ['CORPORATE', 'Corporate'], ['GROUP', 'Group'], ['PRIVATE', 'Private hire'], ['EDUCATION', 'School & college']] as const;

function PackageForm({ initial, save, saving, error }: FormProps<PackageRow>) {
  const { register, handleSubmit, control, getValues, setValue } = useForm({
    defaultValues: initial ? { ...initial, description: initial.description ?? '', inclusions: initial.inclusions.join('\n'), minGuests: initial.minGuests ?? '', maxGuests: initial.maxGuests ?? '', durationMinutes: initial.durationMinutes ?? '' } : { type: 'BIRTHDAY', title: '', slug: '', description: '', priceFrom: '', inclusions: '', gallery: [] as string[], minGuests: '' as number | '', maxGuests: '' as number | '', durationMinutes: '' as number | '', isActive: true, sortOrder: 0 },
  });
  const fe = apiFieldErrors(error);
  return (
    <form className="space-y-4" noValidate onSubmit={handleSubmit((v) => save({ ...v, priceFrom: String(v.priceFrom), inclusions: lines(v.inclusions), minGuests: numOrNull(v.minGuests), maxGuests: numOrNull(v.maxGuests), durationMinutes: numOrNull(v.durationMinutes), sortOrder: Number(v.sortOrder) || 0 }))}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={fe.title}>{(ids) => <Input {...ids} {...register('title', { onBlur: (e: { target: { value: string } }) => !getValues('slug') && setValue('slug', slugify(e.target.value)) })} />}</Field>
        <Field label="URL name" error={fe.slug}>{(ids) => <Input {...ids} {...register('slug')} />}</Field>
        <Field label="Type">{(ids) => <Select {...ids} {...register('type')}>{PKG_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>}</Field>
        <Field label="Price from (₹)" error={fe.priceFrom}>{(ids) => <Input {...ids} inputMode="decimal" {...register('priceFrom')} />}</Field>
        <Field label="Min guests" error={fe.minGuests}>{(ids) => <Input {...ids} type="number" min={1} {...register('minGuests')} />}</Field>
        <Field label="Max guests" error={fe.maxGuests}>{(ids) => <Input {...ids} type="number" min={1} {...register('maxGuests')} />}</Field>
        <Field label="Duration (minutes)" error={fe.durationMinutes}>{(ids) => <Input {...ids} type="number" min={30} step={30} {...register('durationMinutes')} />}</Field>
      </div>
      <Field label="Description" error={fe.description}>{(ids) => <Textarea {...ids} rows={3} {...register('description')} />}</Field>
      <Field label="What's included" hint="One per line" error={fe.inclusions}>{(ids) => <Textarea {...ids} rows={4} {...register('inclusions')} />}</Field>
      <Controller control={control} name="gallery" render={({ field }) => <MultiImageUpload purpose="event" value={field.value} onChange={field.onChange} />} />
      <Checkbox label="Show on website" {...register('isActive')} />
      <SaveBar saving={saving} error={error} />
    </form>
  );
}

const ENQ_TONE = { NEW: 'brand', CONTACTED: 'warning', CONVERTED: 'success', CLOSED: 'muted' } as const;

function Enquiries() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const list = useQuery({ queryKey: ['enquiries', status], queryFn: () => api.get<EnquiryRow[]>(`/api/v1/admin/enquiries?pageSize=100${status ? `&status=${status}` : ''}`) });
  const update = useMutation({ mutationFn: ({ id, s }: { id: string; s: string }) => api.put(`/api/v1/admin/enquiries/${id}/status`, { status: s }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['enquiries'] }) });
  return (
    <section aria-labelledby="enq-h" className="mt-12">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="enq-h" className="text-lg font-semibold">Enquiries from the website</h2>
        <Select aria-label="Filter by status" className="w-44" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All</option>
          {Object.keys(ENQ_TONE).map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}
        </Select>
      </div>
      {list.error && <Alert className="mb-3">{errText(list.error)}</Alert>}
      {errText(update.error) && <Alert className="mb-3">{errText(update.error)}</Alert>}
      <DataTable<EnquiryRow>
        rows={list.data}
        loading={list.isPending}
        empty="No enquiries yet. They arrive here from the Parties & events page."
        columns={[
          { header: 'From', cell: (e) => <div><p className="font-medium">{e.name}</p><a className="text-xs text-brand-2" href={`tel:${e.phone}`}>{e.phone}</a></div> },
          { header: 'Event', cell: (e) => <div className="text-sm"><p>{e.eventPackage?.title ?? 'Not specified'}{e.guests ? `, ${e.guests} guests` : ''}</p><p className="text-xs text-muted">{e.preferredDate ? new Date(e.preferredDate).toLocaleDateString('en-IN', { timeZone: 'UTC', dateStyle: 'medium' }) : 'Date flexible'}</p></div> },
          { header: 'Message', cell: (e) => <p className="max-w-xs text-sm text-muted">{e.message ?? ''}</p> },
          { header: 'Received', cell: (e) => fmt(e.createdAt) },
          {
            header: 'Status',
            cell: (e) =>
              can('customer:manage') ? (
                <Select aria-label={`Status for ${e.name}`} value={e.status} disabled={update.isPending} onChange={(ev) => update.mutate({ id: e.id, s: ev.target.value })} className="w-36">
                  {Object.keys(ENQ_TONE).map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}
                </Select>
              ) : (
                <Badge tone={ENQ_TONE[e.status]}>{e.status.toLowerCase()}</Badge>
              ),
          },
        ]}
      />
    </section>
  );
}

export function EventsAdminPage() {
  const { can } = useAuth();
  return (
    <>
      <ResourcePage<PackageRow>
        title="Parties & events"
        description="Packages shown on the website's events page. Visitors send enquiries, which appear below."
        endpoint="/event-packages"
        canManage={can('content:manage')}
        newLabel="Add package"
        columns={[
          { header: 'Package', cell: (p) => <div><p className="font-medium">{p.title}</p><p className="text-xs text-muted">{PKG_TYPES.find(([v]) => v === p.type)?.[1]}</p></div> },
          { header: 'From', cell: (p) => `₹${Number(p.priceFrom).toLocaleString('en-IN')}` },
          { header: 'Guests', cell: (p) => (p.minGuests || p.maxGuests ? `${p.minGuests ?? 1}–${p.maxGuests ?? '…'}` : '—') },
          { header: '', cell: (p) => !p.isActive && <Badge>hidden</Badge> },
        ]}
        renderForm={(p) => <PackageForm {...p} />}
      />
      {can('customer:view') && <Enquiries />}
    </>
  );
}

// ---------------------------------------------------------------- Memberships
interface MembershipRow { id: string; name: string; description: string | null; price: string; durationDays: number; discountPercent: string; includedHours: string; benefits: string[]; terms: string | null; isActive: boolean; sortOrder: number }

function MembershipForm({ initial, save, saving, error }: FormProps<MembershipRow>) {
  const { register, handleSubmit } = useForm({
    defaultValues: initial ? { ...initial, description: initial.description ?? '', terms: initial.terms ?? '', benefits: initial.benefits.join('\n') } : { name: '', description: '', price: '', durationDays: 30, discountPercent: '0', includedHours: '0', benefits: '', terms: '', isActive: true, sortOrder: 0 },
  });
  const fe = apiFieldErrors(error);
  return (
    <form className="space-y-4" noValidate onSubmit={handleSubmit((v) => save({ ...v, price: String(v.price), durationDays: Number(v.durationDays), discountPercent: Number(v.discountPercent), includedHours: Number(v.includedHours), benefits: lines(v.benefits), sortOrder: Number(v.sortOrder) || 0 }))}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" error={fe.name}>{(ids) => <Input {...ids} {...register('name')} />}</Field>
        <Field label="Price (₹)" error={fe.price}>{(ids) => <Input {...ids} inputMode="decimal" {...register('price')} />}</Field>
        <Field label="Valid for (days)" error={fe.durationDays}>{(ids) => <Input {...ids} type="number" min={1} {...register('durationDays')} />}</Field>
        <Field label="Discount on bookings (%)" error={fe.discountPercent}>{(ids) => <Input {...ids} type="number" min={0} max={100} step="0.5" {...register('discountPercent')} />}</Field>
        <Field label="Included play (hours)" error={fe.includedHours}>{(ids) => <Input {...ids} type="number" min={0} step="0.5" {...register('includedHours')} />}</Field>
      </div>
      <Field label="Description" error={fe.description}>{(ids) => <Textarea {...ids} rows={2} {...register('description')} />}</Field>
      <Field label="Benefits" hint="One per line" error={fe.benefits}>{(ids) => <Textarea {...ids} rows={4} {...register('benefits')} />}</Field>
      <Field label="Terms" error={fe.terms}>{(ids) => <Textarea {...ids} rows={3} {...register('terms')} />}</Field>
      <Checkbox label="Show on website" {...register('isActive')} />
      <SaveBar saving={saving} error={error} />
    </form>
  );
}

export function MembershipsAdminPage() {
  const { can } = useAuth();
  return (
    <>
    <ResourcePage<MembershipRow>
      title="Memberships"
      description="Plans shown on the Pricing page. Customers buy them online from their account; you can also sell one from a customer card."
      endpoint="/membership-plans"
      params={{ kind: 'plan' }}
      canManage={can('pricing:manage')}
      newLabel="Add plan"
      columns={[
        { header: 'Plan', cell: (m) => <p className="font-medium">{m.name}</p> },
        { header: 'Price', cell: (m) => `₹${Number(m.price).toLocaleString('en-IN')} / ${m.durationDays} days` },
        { header: 'Discount', cell: (m) => (Number(m.discountPercent) ? `${Number(m.discountPercent)}%` : '—') },
        { header: '', cell: (m) => !m.isActive && <Badge>hidden</Badge> },
      ]}
      renderForm={(p) => <MembershipForm {...p} />}
    />
    {can('customer:view') && <MembersList />}
    </>
  );
}

// ---------------------------------------------------------------- Reviews moderation
interface ReviewRow { id: string; rating: number; comment: string | null; status: 'PENDING' | 'PUBLISHED' | 'REJECTED'; createdAt: string; user: { name: string | null; phone: string }; booking: { bookingNumber: string; startAt: string } }

export function ReviewsAdminPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<'PENDING' | 'PUBLISHED' | 'REJECTED'>('PENDING');
  const list = useQuery({ queryKey: ['reviews', status], queryFn: () => api.get<ReviewRow[]>(`/api/v1/admin/reviews?status=${status}`) });
  const act = useMutation({ mutationFn: ({ id, s }: { id: string; s: 'PUBLISHED' | 'REJECTED' }) => api.put(`/api/v1/admin/reviews/${id}`, { status: s }), onSuccess: () => void qc.invalidateQueries({ queryKey: ['reviews'] }) });
  const tabs: Array<[typeof status, string]> = [['PENDING', 'Waiting'], ['PUBLISHED', 'On website'], ['REJECTED', 'Hidden']];
  return (
    <section aria-label="Reviews">
      <PageHeader title="Reviews" description="Customers can review a booking after it is completed. You choose which reviews appear on the website; you can't edit what they wrote." />
      <div role="tablist" aria-label="Review status" className="mb-5 flex gap-2">
        {tabs.map(([v, l]) => (
          <Button key={v} role="tab" aria-selected={status === v} size="sm" variant={status === v ? 'primary' : 'ghost'} onClick={() => setStatus(v)}>{l}</Button>
        ))}
      </div>
      {list.error && <Alert className="mb-3">{errText(list.error)}</Alert>}
      {errText(act.error) && <Alert className="mb-3">{errText(act.error)}</Alert>}
      {list.data?.length === 0 && <p className="text-muted">Nothing here.</p>}
      <ul className="space-y-3">
        {list.data?.map((r) => (
          <li key={r.id}>
            <Card className="flex flex-wrap items-start justify-between gap-4 p-5">
              <div className="min-w-0 flex-1">
                <p className="text-warning" aria-label={`${r.rating} out of 5`}>{'★'.repeat(r.rating)}<span className="text-line">{'★'.repeat(5 - r.rating)}</span></p>
                {r.comment ? <p className="mt-2">{r.comment}</p> : <p className="mt-2 text-sm text-muted">No comment</p>}
                <p className="mt-2 text-xs text-muted">{r.user.name ?? r.user.phone}, booking {r.booking.bookingNumber}, {fmt(r.createdAt)}</p>
              </div>
              <Actions>
                {r.status !== 'PUBLISHED' && <Button size="sm" disabled={act.isPending} onClick={() => act.mutate({ id: r.id, s: 'PUBLISHED' })}>Show on website</Button>}
                {r.status !== 'REJECTED' && <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ id: r.id, s: 'REJECTED' })}>Hide</Button>}
              </Actions>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

const Actions = ({ children }: { children: ReactNode }) => <div className="flex shrink-0 gap-2">{children}</div>;
