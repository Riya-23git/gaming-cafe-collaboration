import { api } from './api.js';
import { openCheckout, type OnlineCheckout } from './razorpay.js';

/** Opens Razorpay Checkout and has the server verify the result. Returns false if the customer closed it. */
export async function payOnline(checkout: OnlineCheckout, color: string): Promise<boolean> {
  const r = await openCheckout(checkout, color);
  if (!r) return false;
  await api.post('/api/v1/me/payments/verify', r);
  return true;
}

export const errorText = (e: unknown, fallback = 'Something went wrong') => (e instanceof Error && e.message ? e.message : fallback);
