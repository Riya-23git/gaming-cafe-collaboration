import { useEffect, useState } from 'react';
import { consoleLabel, fmtTime } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import { themeKey } from '../lib/theme-video.js';
import type { LiveBoardData, LiveStation } from '../lib/types.js';

const POLL_MS = 30_000;
/** First paint shows the boot sequence; later state changes animate only the changed pill. */

/**
 * The hero's live station board — real occupancy from /public/live, refreshed every 30 s while the tab
 * is visible. Rows animate only when a station actually changes state.
 */
export function LiveBoard({
  initial,
  timeZone,
  limit = 8,
}: {
  initial: LiveBoardData;
  timeZone: string;
  limit?: number;
}) {
  const t = useT();
  const [board, setBoard] = useState(initial);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try {
          const res = await fetch('/api/v1/public/live', {
            headers: { accept: 'application/json' },
          });
          const body = (await res.json()) as { ok: boolean; data: LiveBoardData };
          if (body.ok && !stopped) setBoard(body.data);
        } catch {
          /* offline: keep last known board */
        }
      }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    const onVisible = () =>
      document.visibilityState === 'visible' && (clearTimeout(timer), void tick());
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const free = board.stations.filter((s) => s.state === 'FREE').length;
  const rows = board.stations.slice(0, limit);

  return (
    <section
      aria-labelledby="live-title"
      className="board relative overflow-hidden rounded-[1.75rem] border border-line/80 bg-bg/80 shadow-[0_30px_80px_-30px_rgba(0,0,0,0.8)] backdrop-blur-xl"
    >
      <div className="flex items-baseline justify-between gap-4 border-b border-line/70 px-5 py-4">
        <h2 id="live-title" className="text-base font-semibold">
          {t('live_title')}
        </h2>
        <p className="text-sm text-muted" aria-live="polite">
          <span className="font-stat text-2xl font-bold text-brand-3">{free}</span>
          <span className="font-stat text-lg text-muted">/{board.stations.length}</span>{' '}
          {t('live_free_count')}
        </p>
      </div>
      <ul className="divide-y divide-line/50">
        {rows.map((s, i) => (
          <Row key={s.id} s={s} timeZone={timeZone} index={i} />
        ))}
      </ul>
      <div className="flex items-center justify-between border-t border-line/70 px-5 py-3 text-xs text-muted">
        <span>
          {t('live_updated')} <time dateTime={board.at}>{fmtTime(board.at, timeZone)}</time>
        </span>
        {board.stations.length > limit && (
          <a href="/stations" className="text-brand-2 hover:underline">
            +{board.stations.length - limit} more
          </a>
        )}
      </div>
    </section>
  );
}

const themeVideo = (s: LiveStation) => themeKey(`${s.code} ${s.name}`);

function Row({ s, timeZone, index }: { s: LiveStation; timeZone: string; index: number }) {
  const t = useT();
  const theme = themeVideo(s);
  const detail =
    s.state === 'IN_USE' && s.freeAt
      ? `${t('live_free_at')} ${fmtTime(s.freeAt, timeZone)}`
      : s.state === 'FREE' && s.nextBookingAt
        ? `${t('live_booked_at')} ${fmtTime(s.nextBookingAt, timeZone)}`
        : null;
  return (
    <li
      id={`rn-${s.id}`}
      className="board-row grid grid-cols-[minmax(3rem,5.5rem)_1fr_auto] items-center gap-4 px-5 py-3"
      style={{ animationDelay: `${120 + index * 70}ms` }}
    >
      {theme && (
        <video className="board-row-bg" src={`/videos/live-${theme}.mp4`} poster={`/videos/live-${theme}.jpg`} autoPlay muted loop playsInline preload="metadata" aria-hidden="true" />
      )}
      <span
        className="truncate font-stat text-xl font-bold leading-none tracking-wide text-ink/90"
        title={s.code}
      >
        {s.code}
      </span>
      <a href={`/book?setup=${encodeURIComponent(s.id)}#bk-date`} className="min-w-0 hover:text-brand-2">
        <span className="block truncate text-sm font-medium">{s.name}</span>
        <span className="block truncate text-xs text-muted">
          {consoleLabel(s.consoleType)}
          {detail ? `, ${detail.toLowerCase()}` : ''}
        </span>
      </a>
      {/* Keyed on state: when a station changes state the pill re-mounts and flips in (CSS, reduced-motion aware). */}
      <span
        key={s.state}
        className={`state-pill inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-semibold ${
          s.state === 'FREE'
            ? 'bg-brand-3/15 text-brand-3'
            : s.state === 'IN_USE'
              ? 'bg-brand/20 text-[color-mix(in_oklab,var(--brand-primary)_55%,white)]'
              : 'bg-line/60 text-muted'
        }`}
      >
        <span
          aria-hidden
          className={`h-1.5 w-1.5 rounded-full ${s.state === 'FREE' ? 'bg-brand-3 shadow-[0_0_10px_var(--brand-accent)]' : s.state === 'IN_USE' ? 'bg-brand' : 'bg-muted'}`}
        />
        {s.state === 'FREE'
          ? t('live_free')
          : s.state === 'IN_USE'
            ? t('live_in_use')
            : t('live_maint')}
      </span>
      <a href={`/book?setup=${encodeURIComponent(s.id)}#bk-date`} className="board-row-book">
        {t('rn_book_now')} <span aria-hidden>→</span>
      </a>
    </li>
  );
}
