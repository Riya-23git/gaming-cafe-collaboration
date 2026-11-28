import { useEffect, useState } from 'react';
import { useData } from 'vike-react/useData';
import { AccountShell, Loading, useCustomer } from '../../../src/account/AccountShell.js';
import { api } from '../../../src/services/api.js';
import { Meta } from '../../../src/components/Meta.js';
import { fmtDate, inr } from '../../../src/lib/format.js';
import type { Data } from './+data.js';

interface Invoice {
  invoiceNumber: string;
  issuedAt: string;
  total: string;
  url: string;
  booking: { bookingNumber: string } | null;
  order: { orderNumber: string } | null;
}

/** GST invoices issued to the customer, as PDFs. */
export default function Page() {
  const { site } = useData<Data>();
  const profile = useCustomer();
  const [rows, setRows] = useState<Invoice[] | null>(null);
  useEffect(() => void (profile && api.get<Invoice[]>('/api/v1/me/invoices').then(setRows)), [profile]);
  if (!profile || !rows) return <Loading />;
  return (
    <AccountShell title="Invoices">
      <Meta title="Invoices" noindex />
      {rows.length === 0 ? (
        <p className="text-muted">No invoices yet. The cafe issues one when you settle a bill.</p>
      ) : (
        <ul className="divide-y divide-line/60 rounded-2xl border border-line">
          {rows.map((i) => (
            <li key={i.invoiceNumber} className="flex items-center justify-between gap-4 px-5 py-4">
              <span>
                <span className="block font-medium">{i.invoiceNumber}</span>
                <span className="text-sm text-muted">{fmtDate(i.issuedAt, site.tenant.timezone)}{i.booking ? ` · booking ${i.booking.bookingNumber}` : ''}{i.order ? ` · order ${i.order.orderNumber}` : ''}</span>
              </span>
              <span className="flex items-center gap-4">
                <span className="font-stat text-xl font-bold">{inr(i.total)}</span>
                <a href={i.url} target="_blank" rel="noopener" className="text-sm text-brand-2 hover:underline" aria-label={`Download invoice ${i.invoiceNumber} (PDF)`}>PDF</a>
              </span>
            </li>
          ))}
        </ul>
      )}
    </AccountShell>
  );
}
