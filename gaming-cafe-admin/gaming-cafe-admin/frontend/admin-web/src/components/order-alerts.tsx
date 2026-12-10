import { useLive } from '../services/live.js';
import { useToast } from './admin-ui.js';

interface OrderCreated { orderNumber: string; total: string; byCustomer: boolean; customer: string | null; station: string | null }

/** Pops an alert on every admin screen when a customer orders food to their station from the customer site. */
export function OrderAlerts() {
  const toast = useToast();
  useLive(['order'], (_e, p) => {
    const c = p.created as OrderCreated | undefined;
    if (!c?.byCustomer) return;
    const who = [c.customer, c.station].filter(Boolean).join(' · ');
    toast({
      title: 'New food order',
      body: `${who ? `${who} · ` : ''}Order ${c.orderNumber} · ₹${Number(c.total).toLocaleString('en-IN')}. Sent to the kitchen.`,
      ms: 10000,
    });
  });
  return null;
}
