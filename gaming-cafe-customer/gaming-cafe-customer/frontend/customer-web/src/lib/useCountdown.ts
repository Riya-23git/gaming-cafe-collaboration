import { useEffect, useState } from 'react';

/** Seconds left until `iso` (ticks every second on the client; null on the server). */
export function useCountdown(iso: string | null | undefined): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!iso) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [iso]);
  if (!iso || now === null) return null;
  return Math.max(0, Math.floor((Date.parse(iso) - now) / 1000));
}
export const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
