import { useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { Badge } from '@gcs/ui';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { api } from '../../../src/services/api.js';
import { Meta } from '../../../src/components/Meta.js';
import { fmtDateTime } from '../../../src/lib/format.js';
import type { Data } from './+data.js';

interface Note {
  id: string;
  title: string;
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED' | 'SKIPPED';
  createdAt: string;
  campaignId: string | null;
}
const STATUS: Record<Note['status'], [string, 'success' | 'muted' | 'danger' | 'brand']> = {
  QUEUED: ['Sending', 'muted'],
  SENT: ['Sent', 'brand'],
  DELIVERED: ['Delivered', 'success'],
  READ: ['Read', 'success'],
  FAILED: ['Not delivered', 'danger'],
  SKIPPED: ['Not sent', 'muted'],
};

/** WhatsApp messages the cafe sent this customer, with delivery status. */
export default function Page() {
  const { site } = useData<Data>();
  const profile = useCustomer();
  const [rows, setRows] = useState<Note[] | null>(null);
  useEffect(() => void (profile && api.get<Note[]>('/api/v1/me/notifications').then(setRows)), [profile]);
  if (!profile || !rows) return <Loading />;
  return (
    <AccountShell title="Messages">
      <Meta title="Messages" noindex />
      <p className="mb-6 text-sm text-muted">
        Messages from the cafe on WhatsApp. {profile.marketingConsent ? 'You receive offers too; turn them off on the overview page or reply STOP.' : 'You only get messages about your bookings and orders.'}
      </p>
      {rows.length === 0 ? (
        <p className="text-muted">No messages yet.</p>
      ) : (
        <ul className="divide-y divide-line/60 rounded-2xl border border-line">
          {rows.map((n) => {
            const [label, tone] = STATUS[n.status];
            return (
              <li key={n.id} className="flex items-center justify-between gap-4 px-5 py-3">
                <span>
                  <span className="block font-medium">{n.title}{n.campaignId ? ' (offer)' : ''}</span>
                  <span className="text-sm text-muted">{fmtDateTime(n.createdAt, site.tenant.timezone)}</span>
                </span>
                <Badge tone={tone}>{label}</Badge>
              </li>
            );
          })}
        </ul>
      )}
    </AccountShell>
  );
}
