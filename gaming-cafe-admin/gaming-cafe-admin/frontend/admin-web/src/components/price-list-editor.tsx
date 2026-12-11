import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { DEFAULT_PRICE_LIST } from '@gcs/shared';
import { Alert, Button } from '@gcs/ui';
import { api } from '../services/api.js';
import { errText } from './kit.js';
import { useToast } from './admin-ui.js';

interface Row { players: number; price30: number; price60: number }
interface PriceList { title: string; items: Row[] }
interface Block { draft: PriceList | null; published: PriceList | null; version: number; publishedAt: string | null }

const MAX_ROWS = 6;
const clean = (v: string) => Math.max(0, Math.min(100000, Math.round(Number(v.replace(/[^\d]/g, '')) || 0)));

/**
 * The cafe's price list, shaped like the board customers see: one card per group size with a 30-minute and a 1-hour
 * price. Saving publishes it at once, and the website, the booking page, checkout and the counter all charge from it
 * (each full hour at the 1-hour price, a leftover half hour at the 30-minute price).
 */
export function PriceListEditor({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<{ defaultLocale: string }>('/api/v1/admin/settings') });
  const locale = settings.data?.defaultLocale ?? 'en';
  const q = useQuery({ queryKey: ['content', 'priceList', locale], queryFn: () => api.get<Block>(`/api/v1/admin/content/priceList?locale=${locale}`), enabled: Boolean(settings.data) });
  const [list, setList] = useState<PriceList | null>(null);
  useEffect(() => {
    if (!q.data) return;
    const src = q.data.draft ?? q.data.published ?? DEFAULT_PRICE_LIST;
    setList({ title: src.title || 'Price list', items: [...src.items].sort((a, b) => a.players - b.players) });
  }, [q.data]);

  const save = useMutation({
    mutationFn: async (v: PriceList) => {
      await api.put(`/api/v1/admin/content/priceList?locale=${locale}`, v);
      return api.post<{ version: number }>(`/api/v1/admin/content/priceList/publish?locale=${locale}`);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['content'] });
      void qc.invalidateQueries({ queryKey: ['content-list'] });
      toast({ title: 'Price list saved', body: 'The website and new bookings use these prices now.', tone: 'success' });
    },
  });

  if (q.error || settings.error) return <Alert>{errText(q.error ?? settings.error)}</Alert>;
  if (!list) return <div className="h-64 animate-pulse rounded-3xl bg-white/5" aria-busy="true" />;

  const players = list.items.map((r) => r.players);
  const dupes = players.filter((p, i) => players.indexOf(p) !== i);
  const setRow = (i: number, patch: Partial<Row>) => setList({ ...list, items: list.items.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const addRow = () => {
    const next = Math.max(0, ...players) + 1;
    const last = list.items[list.items.length - 1];
    setList({ ...list, items: [...list.items, { players: Math.min(10, next), price30: last ? last.price30 + 50 : 55, price60: last ? last.price60 + 50 : 99 }] });
  };
  const removeRow = (i: number) => setList({ ...list, items: list.items.filter((_, j) => j !== i) });
  const sorted = [...list.items].sort((a, b) => a.players - b.players);
  const valid = list.items.length > 0 && !dupes.length && list.items.every((r) => r.players >= 1 && r.players <= 10);
  const saved = q.data?.published ? JSON.stringify(q.data.published) === JSON.stringify({ ...list, items: sorted }) : false;

  return (
    <section aria-labelledby="pl-ed-title" className="pls">
      <div className="pls-head">
        <div>
          <h2 id="pl-ed-title" className="pls-title">Price list</h2>
          <p className="pls-sub">Price for the whole group. Longer bookings add up: 1½ hours = 1-hour price + 30-minute price.</p>
        </div>
        {canManage && (
          <div className="pls-actions">
            {saved && <span className="pls-saved">✓ Saved</span>}
            <Button onClick={() => save.mutate({ ...list, items: sorted })} disabled={!valid || save.isPending || saved}>{save.isPending ? 'Saving…' : 'Save'}</Button>
          </div>
        )}
      </div>

      <table className="pls-table">
        <thead>
          <tr><th scope="col">Persons</th><th scope="col">30 minutes</th><th scope="col">1 hour</th>{canManage && <th scope="col"><span className="sr-only">Remove</span></th>}</tr>
        </thead>
        <tbody>
          {list.items.map((r, i) => (
            <tr key={i}>
              <td>
                <input className="pls-in pls-in-n" type="number" min={1} max={10} value={r.players} disabled={!canManage} aria-label="Persons" onChange={(e) => setRow(i, { players: Math.max(1, Math.min(10, clean(e.target.value))) })} />
              </td>
              {(['price30', 'price60'] as const).map((k) => (
                <td key={k}>
                  <span className="pls-money">₹<input className="pls-in" inputMode="numeric" value={r[k]} disabled={!canManage} aria-label={`${r.players} ${r.players === 1 ? 'person' : 'persons'}, ${k === 'price30' ? '30 minutes' : '1 hour'}, price in rupees`} onChange={(e) => setRow(i, { [k]: clean(e.target.value) })} /></span>
                </td>
              ))}
              {canManage && (
                <td className="pls-x">
                  {list.items.length > 1 && <button type="button" onClick={() => removeRow(i)} aria-label={`Remove ${r.players} ${r.players === 1 ? 'person' : 'persons'}`}>✕</button>}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {canManage && list.items.length < MAX_ROWS && <button type="button" className="pls-add" onClick={addRow}>+ Add row</button>}
      {dupes.length > 0 && <p className="mt-2 text-sm text-danger" role="alert">Each persons number can be used only once ({[...new Set(dupes)].join(', ')} is repeated).</p>}
      {errText(save.error) && <Alert className="mt-3">{errText(save.error)}</Alert>}
    </section>
  );
}


/** Group sizes staff can book: exactly the sizes on the published price list (default list until one is saved). */
export function usePlayerSizes(): number[] {
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api.get<{ defaultLocale: string }>('/api/v1/admin/settings') });
  const locale = settings.data?.defaultLocale ?? 'en';
  const q = useQuery({ queryKey: ['content', 'priceList', locale], queryFn: () => api.get<Block>(`/api/v1/admin/content/priceList?locale=${locale}`), enabled: Boolean(settings.data) });
  const items = q.data?.published?.items?.length ? q.data.published.items : DEFAULT_PRICE_LIST.items;
  return [...new Set(items.map((r) => r.players))].filter((n) => n >= 1).sort((a, b) => a - b);
}
