import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Badge, Button, Card, Field, Input } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText, PageHeader } from '../components/kit.js';

interface Domain {
  id: string;
  hostname: string;
  type: 'SUBDOMAIN' | 'CUSTOM';
  status: 'PENDING_VERIFICATION' | 'VERIFIED' | 'FAILED' | 'DISABLED';
  isPrimary: boolean;
  verifiedAt: string | null;
  sslStatus: 'NONE' | 'PENDING' | 'ACTIVE' | 'EXPIRING' | 'FAILED';
  sslExpiresAt: string | null;
  lastCheckedAt: string | null;
  dns: { txt: { name: string; value: string }; cname: { name: string; value: string }; a: string[] } | null;
}
interface Check { ownership: boolean; routing: boolean; found: { txt: string[]; cname: string[]; a: string[] } }
const STATUS: Record<Domain['status'], [string, 'success' | 'warning' | 'danger' | 'muted']> = {
  VERIFIED: ['verified', 'success'],
  PENDING_VERIFICATION: ['waiting for DNS', 'warning'],
  FAILED: ['not verified', 'danger'],
  DISABLED: ['disabled', 'muted'],
};
const SSL: Record<Domain['sslStatus'], string> = { NONE: '', PENDING: 'Certificate is issued on the first visit', ACTIVE: 'HTTPS active', EXPIRING: 'Certificate renewing soon', FAILED: 'HTTPS not reachable yet' };

function Copy({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="rounded-lg border border-line px-2 py-0.5 text-xs text-muted hover:text-ink"
      onClick={() => void navigator.clipboard.writeText(value).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); })}
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

function DnsRow({ type, name, value }: { type: string; name: string; value: string }) {
  return (
    <tr>
      <td className="py-2 pr-3 font-mono text-xs">{type}</td>
      <td className="py-2 pr-3 font-mono text-xs break-all">{name} <Copy value={name} /></td>
      <td className="py-2 font-mono text-xs break-all">{value} <Copy value={value} /></td>
    </tr>
  );
}

/** Custom domains (plan feature): add, prove ownership with a TXT record, point it at the platform, make it primary. */
export function DomainsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['domains'], queryFn: () => api.get<{ domains: Domain[]; available: boolean; maxCustom: number }>('/api/v1/admin/domains') });
  const [hostname, setHostname] = useState('');
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const refresh = () => qc.invalidateQueries({ queryKey: ['domains'] });
  const add = useMutation({ mutationFn: () => api.post('/api/v1/admin/domains', { hostname }), onSuccess: () => { setHostname(''); void refresh(); } });
  const verify = useMutation({ mutationFn: (id: string) => api.post<Domain & { check: Check }>(`/api/v1/admin/domains/${id}/verify`, {}), onSuccess: (d) => { setChecks((c) => ({ ...c, [d.id]: d.check })); void refresh(); } });
  const primary = useMutation({ mutationFn: (id: string) => api.post(`/api/v1/admin/domains/${id}/primary`, {}), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => api.del(`/api/v1/admin/domains/${id}`), onSuccess: refresh });
  const error = add.error ?? verify.error ?? primary.error ?? remove.error;
  const d = q.data;
  const custom = d?.domains.filter((x) => x.type === 'CUSTOM') ?? [];
  return (
    <section className="max-w-4xl">
      <PageHeader title="Domains" description="Your website is always available on your platform address. Add your own domain (like www.mycafe.in) to use it instead." />
      {q.error && <Alert>{errText(q.error)}</Alert>}
      {error && <Alert className="mb-4">{errText(error)}</Alert>}
      {d && (
        <div className="space-y-4">
          {d.domains.filter((x) => x.type === 'SUBDOMAIN').map((x) => (
            <Card key={x.id} className="flex flex-wrap items-center justify-between gap-3 p-5">
              <div>
                <p className="font-medium">{x.hostname}</p>
                <p className="text-xs text-muted">Platform address · always on</p>
              </div>
              {x.isPrimary ? <Badge tone="brand">primary</Badge> : <Button size="sm" variant="ghost" onClick={() => primary.mutate(x.id)}>Make primary</Button>}
            </Card>
          ))}

          {custom.map((x) => {
            const [label, tone] = STATUS[x.status];
            const check = checks[x.id];
            return (
              <Card key={x.id} className="space-y-4 p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-lg font-semibold">{x.hostname}</p>
                    <p className="text-xs text-muted">{SSL[x.sslStatus]}{x.sslExpiresAt ? ` · certificate valid to ${new Date(x.sslExpiresAt).toLocaleDateString('en-IN')}` : ''}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={tone}>{label}</Badge>
                    {x.isPrimary && <Badge tone="brand">primary</Badge>}
                  </div>
                </div>
                {x.dns && x.status !== 'VERIFIED' && (
                  <div>
                    <p className="text-sm">Add these records at your domain provider (GoDaddy, Hostinger, Cloudflare…), then press Check. DNS changes can take up to an hour.</p>
                    <table className="mt-3 w-full text-left">
                      <thead className="text-xs uppercase text-muted"><tr><th className="pb-1">Type</th><th className="pb-1">Name / host</th><th className="pb-1">Value</th></tr></thead>
                      <tbody className="divide-y divide-line">
                        <DnsRow type="TXT" name={x.dns.txt.name} value={x.dns.txt.value} />
                        <DnsRow type="CNAME" name={x.dns.cname.name} value={x.dns.cname.value} />
                        {x.dns.a.map((ip) => <DnsRow key={ip} type="A (apex only)" name={x.hostname} value={ip} />)}
                      </tbody>
                    </table>
                  </div>
                )}
                {check && (
                  <ul className="space-y-1 text-sm" role="status">
                    <li className={check.ownership ? 'text-success' : 'text-danger'}>{check.ownership ? '✓ Ownership confirmed (TXT record found)' : `✗ TXT record not found${check.found.txt.length ? ` (found: ${check.found.txt.join(', ')})` : ''}`}</li>
                    <li className={check.routing ? 'text-success' : 'text-warning'}>{check.routing ? '✓ Domain points to the platform' : `! The domain does not point to the platform yet${check.found.cname.length ? ` (CNAME: ${check.found.cname.join(', ')})` : check.found.a.length ? ` (A: ${check.found.a.join(', ')})` : ''}`}</li>
                  </ul>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="glass" disabled={verify.isPending} onClick={() => verify.mutate(x.id)}>{verify.isPending && verify.variables === x.id ? 'Checking…' : 'Check DNS'}</Button>
                  {x.status === 'VERIFIED' && !x.isPrimary && <Button size="sm" variant="ghost" onClick={() => primary.mutate(x.id)}>Make primary</Button>}
                  <Button size="sm" variant="ghost" disabled={remove.isPending} onClick={() => window.confirm(`Remove ${x.hostname}? Visitors using it will no longer reach your site.`) && remove.mutate(x.id)}>Remove</Button>
                </div>
              </Card>
            );
          })}

          {d.available ? (
            custom.length < d.maxCustom && (
              <Card className="p-5">
                <form
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    add.mutate();
                  }}
                >
                  <Field label="Add a domain" className="min-w-0 flex-1 sm:min-w-64">{(ids) => <Input {...ids} placeholder="www.mycafe.in" value={hostname} onChange={(e) => setHostname(e.target.value.trim().toLowerCase())} />}</Field>
                  <Button type="submit" disabled={add.isPending || hostname.length < 4}>Add domain</Button>
                </form>
              </Card>
            )
          ) : (
            <Alert tone="info">Custom domains are part of a higher plan. See Subscription to upgrade.</Alert>
          )}
        </div>
      )}
    </section>
  );
}
