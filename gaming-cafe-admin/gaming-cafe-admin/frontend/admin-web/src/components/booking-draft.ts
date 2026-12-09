/**
 * New booking hand-off between pages: Bookings → (customer chosen) → Setup management → "Book this setup" →
 * Bookings (New booking at Date & Time). Kept in sessionStorage (this tab only), never in the URL.
 */
export interface BookingDraft {
  customer: { id: string; name: string; phone: string; isNew: boolean };
  setupId?: string;
  /** Day picked on Setup management (YYYY-MM-DD); the wizard opens on it. */
  date?: string;
}

const KEY = 'gcs.newBookingDraft';

export function saveBookingDraft(d: BookingDraft): void {
  try { sessionStorage.setItem(KEY, JSON.stringify(d)); } catch { /* storage blocked: the flow just starts over */ }
}

export function readBookingDraft(): BookingDraft | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as BookingDraft | null;
    return d?.customer?.id && d.customer.phone ? d : null;
  } catch {
    return null;
  }
}

export function clearBookingDraft(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}
