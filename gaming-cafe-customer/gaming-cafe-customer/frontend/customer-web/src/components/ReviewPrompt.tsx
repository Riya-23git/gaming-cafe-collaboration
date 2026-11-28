import { useEffect, useState } from 'react';
import { Button, Card, Textarea } from '@gcs/ui';
import { api, ApiClientError } from '../services/api.js';
import { fmtDate } from '../lib/format.js';

interface Eligible { id: string; bookingNumber: string; startAt: string; station: { name: string } }

/** Lets a signed-in customer review their own completed bookings. Reviews go to moderation before publishing. */
export function ReviewPrompt({ timeZone }: { timeZone: string }) {
  const [items, setItems] = useState<Eligible[] | null>(null);
  const [rating, setRating] = useState<Record<string, number>>({});
  const [comment, setComment] = useState<Record<string, string>>({});
  const [done, setDone] = useState<Record<string, true>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api.get<Eligible[]>('/api/v1/me/reviews/eligible').then(setItems, () => setItems([]));
  }, []);

  if (!items?.length) return null;
  return (
    <Card className="mt-6 space-y-6 p-6">
      <div>
        <h2 className="font-semibold">Rate your recent sessions</h2>
        <p className="mt-1 text-sm text-muted">Reviews appear on the website after the cafe approves them. Only your first name and last initial are shown.</p>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {items.map((b) =>
        done[b.id] ? (
          <p key={b.id} role="status" className="text-sm text-success">Thanks! Your review of {b.station.name} was sent for approval.</p>
        ) : (
          <fieldset key={b.id} className="space-y-3 border-t border-line pt-5 first-of-type:border-0 first-of-type:pt-0">
            <legend className="text-sm">
              <span className="font-medium">{b.station.name}</span>
              <span className="text-muted">, {fmtDate(b.startAt, timeZone)}</span>
            </legend>
            <div className="flex gap-1" role="radiogroup" aria-label="Rating">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} type="button" role="radio" aria-checked={rating[b.id] === n} aria-label={`${n} star${n > 1 ? 's' : ''}`} onClick={() => setRating((r) => ({ ...r, [b.id]: n }))} className={`text-2xl ${n <= (rating[b.id] ?? 0) ? 'text-warning' : 'text-line'}`}>
                  ★
                </button>
              ))}
            </div>
            <Textarea aria-label="Comment (optional)" rows={2} maxLength={1000} value={comment[b.id] ?? ''} onChange={(e) => setComment((c) => ({ ...c, [b.id]: e.target.value }))} placeholder="What was good, what could be better?" />
            <Button
              disabled={!rating[b.id]}
              onClick={async () => {
                setError(null);
                try {
                  await api.post('/api/v1/me/reviews', { bookingId: b.id, rating: rating[b.id], ...(comment[b.id]?.trim() ? { comment: comment[b.id]!.trim() } : {}) });
                  setDone((d) => ({ ...d, [b.id]: true }));
                } catch (e) {
                  setError(e instanceof ApiClientError ? e.message : 'Could not send your review');
                }
              }}
            >
              Send review
            </Button>
          </fieldset>
        ),
      )}
    </Card>
  );
}
