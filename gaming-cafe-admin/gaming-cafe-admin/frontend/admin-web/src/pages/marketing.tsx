import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, Checkbox, Field, Input, Modal, Select, Textarea } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { useAuth } from '../context/auth.js';
import { DataTable, errText, PageHeader } from '../components/kit.js';

/* ------------------------------------------------------------------ campaigns --------------------------------------- */

interface Campaign {
  id: string;
  name: string;
  templateKey: string;
  params: string[];
  segment: Segment;
  segmentDays: number | null;
  status: 'DRAFT' | 'SCHEDULED' | 'SENDING' | 'SENT' | 'CANCELLED';
  scheduledAt: string | null;
  completedAt: string | null;
  recipientCount: number;
  createdAt: string;
  stats: Record<string, number>;
}
interface Template {
  id: string;
  key: string;
  category: 'AUTHENTICATION' | 'UTILITY' | 'MARKETING';
  locale: string;
  body: string;
  providerTemplateName: string | null;
  isActive: boolean;
}
type Segment = 'ALL_CONSENTED' | 'INACTIVE' | 'ACTIVE_RECENTLY' | 'MEMBERS' | 'BIRTHDAY_MONTH';
const SEGMENTS: Record<Segment, string> = {
  ALL_CONSENTED: 'Everyone who opted in to offers',
  INACTIVE: 'Haven’t visited recently',
  ACTIVE_RECENTLY: 'Visited recently',
  MEMBERS: 'Active members',
  BIRTHDAY_MONTH: 'Birthday this month',
};
const STATUS_TONE = { DRAFT: 'muted', SCHEDULED: 'brand', SENDING: 'warning', SENT: 'success', CANCELLED: 'muted' } as const;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const vars = (body: string) => [...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort((a, b) => a - b);

function NewCampaign({ open, onClose, templates }: { open: boolean; onClose: () => void; templates: Template[] }) {
  const qc = useQueryClient();
  const marketing = templates.filter((t) => t.category === 'MARKETING' && t.isActive);
  const [name, setName] = useState('');
  const [templateKey, setTemplateKey] = useState('');
  const [params, setParams] = useState<string[]>([]);
  const [segment, setSegment] = useState<Segment>('ALL_CONSENTED');
  const [days, setDays] = useState('30');
  const [schedule, setSchedule] = useState(false);
  const [at, setAt] = useState('');
  const tpl = marketing.find((t) => t.key === templateKey);
  const slots = tpl ? vars(tpl.body) : [];
  useEffect(() => setParams(slots.map((_, i) => params[i] ?? '')), [templateKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const needsDays = segment === 'INACTIVE' || segment === 'ACTIVE_RECENTLY';
  const audience = useQuery({
    queryKey: ['campaign-audience', segment, needsDays ? days : ''],
    queryFn: () => api.post<{ recipients: number; totalCustomers: number }>('/api/v1/admin/campaigns/audience', { segment, ...(needsDays ? { segmentDays: Number(days) } : {}) }),
    enabled: open && (!needsDays || Number(days) > 0),
  });
  const create = useMutation({
    mutationFn: () =>
      api.post<Campaign>('/api/v1/admin/campaigns', { name, templateKey, params, segment, ...(needsDays ? { segmentDays: Number(days) } : {}), ...(schedule && at ? { scheduledAt: new Date(at).toISOString() } : {}) }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['campaigns'] });
      onClose();
    },
  });
  const preview = tpl ? tpl.body.replace(/\{\{(\d+)\}\}/g, (_m, i: string) => params[Number(i) - 1] || `{{${i}}}`) : '';
  return (
    <Modal open={open} onClose={onClose} title="New campaign" size="lg">
      {marketing.length === 0 ? (
        <Alert tone="info">Add a marketing message template first (Message templates). WhatsApp only lets businesses send promotions with an approved marketing template.</Alert>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          <Field label="Campaign name">{(ids) => <Input {...ids} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />}</Field>
          <Field label="Message template">
            {(ids) => (
              <Select {...ids} value={templateKey} onChange={(e) => setTemplateKey(e.target.value)}>
                <option value="">Choose…</option>
                {marketing.map((t) => <option key={t.id} value={t.key}>{t.key}</option>)}
              </Select>
            )}
          </Field>
          {slots.map((n, i) => (
            <Field key={n} label={`Value for {{${n}}}`}>{(ids) => <Input {...ids} value={params[i] ?? ''} maxLength={200} onChange={(e) => setParams((p) => p.map((x, j) => (j === i ? e.target.value : x)))} />}</Field>
          ))}
          {tpl && <p className="rounded-xl border border-line bg-bg-2 p-3 text-sm">{preview}</p>}
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <Field label="Who receives it">
              {(ids) => (
                <Select {...ids} value={segment} onChange={(e) => setSegment(e.target.value as Segment)}>
                  {Object.entries(SEGMENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              )}
            </Field>
            {needsDays && <Field label="Days">{(ids) => <Input {...ids} inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, '').slice(0, 3))} />}</Field>}
          </div>
          <p className="text-sm text-muted" role="status">
            {audience.data ? `${audience.data.recipients} of ${audience.data.totalCustomers} customers will receive it. Only customers who agreed to offers on WhatsApp are included.` : 'Counting recipients…'}
          </p>
          <Checkbox label="Schedule for later" checked={schedule} onChange={(e) => setSchedule(e.target.checked)} />
          {schedule && <Field label="Send at">{(ids) => <Input {...ids} type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />}</Field>}
          {create.error && <Alert>{errText(create.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={create.isPending || name.trim().length < 3 || !tpl || params.some((p) => !p.trim()) || (schedule && !at)}>{schedule ? 'Schedule' : 'Save as draft'}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function CampaignsPage() {
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const list = useQuery({ queryKey: ['campaigns'], queryFn: () => api.get<Campaign[]>('/api/v1/admin/campaigns'), refetchInterval: (q) => (q.state.data?.some((c) => c.status === 'SENDING' || c.stats.QUEUED) ? 4000 : false) });
  const templates = useQuery({ queryKey: ['message-templates'], queryFn: () => api.get<Template[]>('/api/v1/admin/message-templates'), retry: false });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: 'send' | 'cancel' }) => api.post(`/api/v1/admin/campaigns/${id}/${action}`, {}),
    onSettled: () => qc.invalidateQueries({ queryKey: ['campaigns'] }),
  });
  if (list.error instanceof ApiClientError && list.error.code === 'FEATURE_NOT_AVAILABLE') return <Alert tone="info">WhatsApp campaigns are part of a higher plan. See Subscription to upgrade.</Alert>;
  return (
    <section>
      <PageHeader title="Campaigns" description="Promotional WhatsApp messages to customers who opted in. Customers can reply STOP to opt out at any time." actions={<Button onClick={() => setCreating(true)}>New campaign</Button>} />
      {(act.error || list.error) && <Alert className="mb-4">{errText(act.error ?? list.error)}</Alert>}
      <DataTable
        loading={list.isPending}
        rows={list.data}
        empty="No campaigns yet."
        columns={[
          { header: 'Campaign', cell: (c) => <><p className="font-medium">{c.name}</p><p className="text-xs text-muted">{c.templateKey} · {SEGMENTS[c.segment]}{c.segmentDays ? ` (${c.segmentDays} days)` : ''}</p></> },
          { header: 'Status', cell: (c) => <><Badge tone={STATUS_TONE[c.status]}>{c.status.toLowerCase()}</Badge>{c.status === 'SCHEDULED' && <p className="mt-1 text-xs text-muted">{when(c.scheduledAt)}</p>}</> },
          {
            header: 'Delivery',
            cell: (c) =>
              c.status !== 'SENT' && c.status !== 'SENDING' ? (
                <span className="text-muted">-</span>
              ) : (
                <span className="text-sm">
                  {c.recipientCount} sent · {(c.stats.DELIVERED ?? 0) + (c.stats.READ ?? 0)} delivered · {c.stats.READ ?? 0} read{c.stats.FAILED ? ` · ${c.stats.FAILED} failed` : ''}{c.stats.SKIPPED ? ` · ${c.stats.SKIPPED} skipped` : ''}
                </span>
              ),
          },
          {
            header: '',
            className: 'text-right',
            cell: (c) =>
              c.status === 'DRAFT' || c.status === 'SCHEDULED' ? (
                <div className="flex justify-end gap-2">
                  <Button size="sm" disabled={act.isPending} onClick={() => window.confirm(`Send "${c.name}" now?`) && act.mutate({ id: c.id, action: 'send' })}>Send now</Button>
                  <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ id: c.id, action: 'cancel' })}>Cancel</Button>
                </div>
              ) : null,
          },
        ]}
      />
      <NewCampaign open={creating} onClose={() => setCreating(false)} templates={templates.data ?? []} />
      <div className="mt-8 max-w-xl"><ReferralsCard /></div>
    </section>
  );
}

/* ------------------------------------------------------------------ message templates ------------------------------- */

export function TemplatesPage() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['message-templates'], queryFn: () => api.get<Template[]>('/api/v1/admin/message-templates') });
  const [editing, setEditing] = useState<Template | 'new' | null>(null);
  const [form, setForm] = useState({ key: '', category: 'MARKETING' as Template['category'], body: '', providerTemplateName: '', isActive: true });
  useEffect(() => {
    if (editing === 'new') setForm({ key: '', category: 'MARKETING', body: '', providerTemplateName: '', isActive: true });
    else if (editing) setForm({ key: editing.key, category: editing.category, body: editing.body, providerTemplateName: editing.providerTemplateName ?? '', isActive: editing.isActive });
  }, [editing]);
  const save = useMutation({
    mutationFn: () => {
      const body = { category: form.category, body: form.body, isActive: form.isActive, ...(form.providerTemplateName ? { providerTemplateName: form.providerTemplateName } : {}) };
      return editing === 'new' ? api.post('/api/v1/admin/message-templates', { ...body, key: form.key }) : api.put(`/api/v1/admin/message-templates/${(editing as Template).id}`, body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['message-templates'] });
      setEditing(null);
    },
  });
  return (
    <section>
      <PageHeader
        title="Message templates"
        description="WhatsApp templates must be approved in your Meta Business account with the same name and wording. Marketing templates are only sent to customers who opted in."
        actions={<Button onClick={() => setEditing('new')}>New template</Button>}
      />
      {list.error && <Alert className="mb-4">{errText(list.error)}</Alert>}
      <DataTable
        loading={list.isPending}
        rows={list.data}
        onRowClick={(t) => t.category !== 'AUTHENTICATION' && setEditing(t)}
        columns={[
          { header: 'Name', cell: (t) => <span className="font-mono text-xs">{t.providerTemplateName ?? t.key}</span> },
          { header: 'Type', cell: (t) => <Badge tone={t.category === 'MARKETING' ? 'brand' : 'muted'}>{t.category.toLowerCase()}</Badge> },
          { header: 'Message', cell: (t) => <span className="line-clamp-2 text-sm text-muted">{t.body}</span> },
          { header: 'Status', cell: (t) => <Badge tone={t.isActive ? 'success' : 'muted'}>{t.isActive ? 'active' : 'off'}</Badge> },
        ]}
      />
      <Modal open={editing !== null} onClose={() => setEditing(null)} title={editing === 'new' ? 'New template' : 'Edit template'}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {editing === 'new' && <Field label="Name" hint="Lowercase letters, digits and _ (as in Meta)">{(ids) => <Input {...ids} value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value.toLowerCase() })} />}</Field>}
          <Field label="Type">
            {(ids) => (
              <Select {...ids} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as Template['category'] })}>
                <option value="MARKETING">Marketing (offers, news)</option>
                <option value="UTILITY">Utility (about a booking or order)</option>
              </Select>
            )}
          </Field>
          <Field label="Message" hint="Use {{1}}, {{2}}… for values filled in when sending">{(ids) => <Textarea {...ids} rows={4} value={form.body} maxLength={1024} onChange={(e) => setForm({ ...form, body: e.target.value })} />}</Field>
          <Checkbox label="Active" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} />
          {save.error && <Alert>{errText(save.error)}</Alert>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button type="submit" disabled={save.isPending || form.body.trim().length < 5 || (editing === 'new' && !/^[a-z0-9_]{2,80}$/.test(form.key))}>Save</Button>
          </div>
        </form>
      </Modal>
    </section>
  );
}

/* ------------------------------------------------------------------ referrals & waitlist ---------------------------- */

export function ReferralsCard() {
  const q = useQuery({ queryKey: ['referrals'], queryFn: () => api.get<{ referred: number; rewarded: number; top: Array<{ id?: string; name?: string | null; phone?: string; invited: number }> }>('/api/v1/admin/referrals') });
  if (!q.data) return null;
  return (
    <Card className="p-5">
      <h2 className="font-semibold">Referrals</h2>
      <p className="mt-1 text-sm text-muted">{q.data.referred} customers joined with a friend’s code · {q.data.rewarded} rewarded after their first paid visit.</p>
      {q.data.top.length > 0 && (
        <ol className="mt-3 divide-y divide-line text-sm">
          {q.data.top.map((t, i) => (
            <li key={t.id ?? i} className="flex justify-between py-2"><span>{t.name ?? t.phone}</span><span className="text-muted">{t.invited} invited</span></li>
          ))}
        </ol>
      )}
    </Card>
  );
}

interface WaitRow {
  id: string;
  status: 'WAITING' | 'NOTIFIED' | 'CONVERTED' | 'EXPIRED' | 'CANCELLED';
  desiredStartAt: string;
  durationMinutes: number;
  players: number;
  phone: string;
  consoleType: string | null;
  createdAt: string;
  user: { name: string | null } | null;
  station: { name: string } | null;
  branch: { name: string };
}
const WAIT_TONE = { WAITING: 'warning', NOTIFIED: 'brand', CONVERTED: 'success', EXPIRED: 'muted', CANCELLED: 'muted' } as const;

export function WaitlistPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const q = useQuery({ queryKey: ['waitlist', status], queryFn: () => api.get<WaitRow[]>(`/api/v1/admin/waitlist${status ? `?status=${status}` : ''}`), refetchInterval: 30_000 });
  const cancel = useMutation({ mutationFn: (id: string) => api.post(`/api/v1/admin/waitlist/${id}/cancel`, {}), onSettled: () => qc.invalidateQueries({ queryKey: ['waitlist'] }) });
  return (
    <section>
      <PageHeader
        title="Waitlist"
        description="Customers waiting for a full time slot. When a matching station frees up, the earliest one gets a WhatsApp message with a booking link."
        actions={
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-44">
            <option value="">Upcoming</option>
            {Object.keys(WAIT_TONE).map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}
          </Select>
        }
      />
      {cancel.error && <Alert className="mb-4">{errText(cancel.error)}</Alert>}
      <DataTable
        loading={q.isPending}
        rows={q.data}
        empty="Nobody is waiting."
        columns={[
          { header: 'Wanted', cell: (w) => <><p className="font-medium">{new Date(w.desiredStartAt).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</p><p className="text-xs text-muted">{w.durationMinutes} min · {w.players} player{w.players > 1 ? 's' : ''}</p></> },
          { header: 'Station', cell: (w) => w.station?.name ?? w.consoleType ?? '-' },
          { header: 'Customer', cell: (w) => <><p>{w.user?.name ?? 'Customer'}</p><p className="text-xs text-muted">{w.phone}</p></> },
          { header: 'Status', cell: (w) => <Badge tone={WAIT_TONE[w.status]}>{w.status.toLowerCase()}</Badge> },
          { header: '', className: 'text-right', cell: (w) => (can('booking:manage') && (w.status === 'WAITING' || w.status === 'NOTIFIED') ? <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(w.id)}>Remove</Button> : null) },
        ]}
      />
    </section>
  );
}
