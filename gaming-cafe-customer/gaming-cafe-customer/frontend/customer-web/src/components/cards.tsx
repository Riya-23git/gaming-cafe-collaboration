import { consoleLabel, fmtDateTime, inr } from '../lib/format.js';
import { useT } from '../lib/i18n.js';
import type { EventPackage, Game, Station, Tournament } from '../lib/types.js';
import { Img } from './Img.js';
import { themeKey, themePosterUrl } from '../lib/theme-video.js';
import { useHourFrom } from '../lib/price-list.js';
import { setupSlotMinutes } from '@gcs/shared';

const GENRE: Record<string, string> = { ACTION: 'Action', ADVENTURE: 'Adventure', RACING: 'Racing', SPORTS: 'Sports', FIGHTING: 'Fighting', MULTIPLAYER: 'Multiplayer', SIMULATION: 'Simulation', SHOOTING: 'Shooter', OTHER: 'Other' };
export const genreLabel = (g: string) => GENRE[g] ?? g;

/** Setup type names shown on cards ("PS5 Gaming"), same as the admin Setup management cards. */
export const SETUP_TYPE: Record<string, string> = { PS4: 'PS4 Gaming', PS5: 'PS5 Gaming', PS5_PRO: 'PS5 Pro Gaming', PC: 'PC Gaming', VR: 'VR Gaming', RACING_SIM: 'Racing Simulator' };

/** 🎮 PS5 Gaming · ⏱ 1 hour · 👥 1 to 4 players — the same three tags as the admin setup cards. */
export function SetupTags({ consoleType, maxPlayers, slot = 60, className = '' }: { consoleType: string; maxPlayers: number; slot?: number; className?: string }) {
  return (
    <span className={`setup-tags ${className}`}>
      <span>🎮 {SETUP_TYPE[consoleType] ?? consoleLabel(consoleType)}</span>
      <span>⏱ {slot === 30 ? '30 min slots' : '1 hour slots'}</span>
      <span>👥 {maxPlayers > 1 ? `1 to ${maxPlayers} players` : '1 player'}</span>
    </span>
  );
}

export function StationCard({ s, live, className = '', priority }: { s: Station; live?: 'FREE' | 'IN_USE' | 'MAINTENANCE'; className?: string; priority?: boolean }) {
  const hour = useHourFrom();
  const t = useT();
  const img = s.images?.[0] ?? '/images/default-station.webp';
  const screen = s.screenSizeInches ? `${Number(s.screenSizeInches)}″ ${s.screenType ?? ''}`.trim() : '';
  return (
    <a href={`/book?setup=${encodeURIComponent(s.id)}#bk-date`} className={`group relative flex h-full flex-col overflow-hidden rounded-[1.5rem] border border-line bg-card transition-[border-color,transform] duration-300 hover:-translate-y-1 hover:border-brand/70 focus-visible:-translate-y-1 ${className}`}>
      <div className="relative aspect-[4/3] overflow-hidden bg-elevated">
        {img ? (
          <Img src={img} alt={`${s.name} station`} priority={priority} sizes="(min-width:1024px) 25vw, 80vw" width={960} height={720} className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-[1.04]" />
        ) : (
          <div aria-hidden className="grid h-full place-items-center" style={{ background: 'radial-gradient(circle at 30% 20%, color-mix(in oklab, var(--brand-primary) 28%, transparent), transparent 65%), var(--color-elevated)' }}>
            <span className="max-w-[90%] truncate font-stat text-5xl font-bold text-ink/80">{s.code}</span>
          </div>
        )}
        <span className="absolute left-3 top-3 rounded-full bg-bg/80 px-3 py-1 text-xs font-semibold backdrop-blur">{consoleLabel(s.consoleType)}</span>
        {live === 'FREE' && <span className="absolute right-3 top-3 rounded-full bg-brand-3 px-3 py-1 text-xs font-bold text-black">{t('live_free')}</span>}
      </div>
      <div className="flex flex-1 flex-col p-5">
        <h3 className="text-lg font-semibold">{s.name}</h3>
        <SetupTags consoleType={s.consoleType} maxPlayers={s.maxPlayers} slot={setupSlotMinutes(s)} className="mt-3" />
        {screen && <p className="mt-2 text-sm text-muted">{screen}</p>}
        <p className="mt-auto pt-5 font-stat text-3xl font-bold leading-none">
          {inr(hour)}
          <span className="ml-1 font-body text-sm font-normal text-muted">{t('per_hour')}</span>
        </p>
      </div>
    </a>
  );
}

export function GameCard({ g }: { g: Game }) {
  // Uploaded cover first; otherwise the bundled picture for the game (public/videos/live-<key>.jpg, the same one the
  // booking page and "Right Now" cards use), so known games never show a blank card even before a cover is uploaded.
  const key = themeKey(g.title);
  const cover = g.coverImageUrl || (key ? themePosterUrl(key) : null);
  return (
    <article className="group overflow-hidden rounded-2xl border border-line bg-card">
      <div className="relative aspect-[3/4] overflow-hidden bg-elevated">
        {cover ? (
          <Img src={cover} alt={`${g.title} cover`} sizes="(min-width:1024px) 16vw, 45vw" width={480} height={640} className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105" />
        ) : (
          <div aria-hidden className="grid h-full place-items-end p-4" style={{ background: 'linear-gradient(160deg, color-mix(in oklab, var(--brand-primary) 30%, var(--color-card)), var(--color-card) 70%)' }}>
            <span className="font-heading text-xl font-bold leading-tight">{g.title}</span>
          </div>
        )}
      </div>
      <div className="p-4">
        <h3 className="truncate font-semibold">{g.title}</h3>
        <p className="mt-1 text-xs text-muted">
          {genreLabel(g.genre)}, {g.supportedConsoles.map(consoleLabel).join(' / ')}
          {g.maxPlayers > 1 ? `, up to ${g.maxPlayers}` : ''}
        </p>
      </div>
    </article>
  );
}

export function TournamentCard({ x, timeZone }: { x: Tournament; timeZone: string }) {
  const t = useT();
  const left = Math.max(0, x.maxSlots - x.registeredCount);
  const status = x.status === 'COMPLETED' ? 'Finished' : x.status === 'ONGOING' ? 'Live now' : x.status === 'REGISTRATION_CLOSED' || new Date(x.registrationClosesAt) < new Date() ? 'Registration closed' : 'Registration open';
  return (
    <a href={`/tournaments/${x.slug}`} className="group grid overflow-hidden rounded-[1.5rem] border border-line bg-card transition-colors hover:border-brand/70 sm:grid-cols-[0.9fr_1.1fr]">
      <div className="relative aspect-[16/10] bg-elevated sm:aspect-auto">
        {x.bannerUrl ? <Img src={x.bannerUrl} alt="" sizes="(min-width:640px) 40vw, 100vw" className="absolute inset-0 h-full w-full object-cover" width={960} height={600} /> : <div aria-hidden className="absolute inset-0" style={{ background: 'radial-gradient(circle at 20% 30%, color-mix(in oklab, var(--brand-secondary) 30%, transparent), transparent 60%)' }} />}
      </div>
      <div className="p-6">
        <p className="text-sm text-brand-2">{status}</p>
        <h3 className="mt-1 text-2xl font-bold">{x.title}</h3>
        {x.game && <p className="mt-1 text-sm text-muted">{x.game.title}</p>}
        <dl className="mt-5 grid grid-cols-2 gap-4 text-sm">
          <div><dt className="text-muted">{t('starts')}</dt><dd className="mt-0.5 font-medium">{fmtDateTime(x.startsAt, timeZone)}</dd></div>
          <div><dt className="text-muted">{t('entry')}</dt><dd className="mt-0.5 font-stat text-xl font-bold">{Number(x.entryFee) ? inr(x.entryFee) : 'Free'}</dd></div>
          {x.prizeInfo?.summary && <div className="col-span-2"><dt className="text-muted">Prize</dt><dd className="mt-0.5 font-medium">{x.prizeInfo.summary}</dd></div>}
          {x.status === 'PUBLISHED' && <div className="col-span-2"><dt className="sr-only">Slots</dt><dd className="text-muted">{t('slots_left', { n: left, m: x.maxSlots })}</dd></div>}
        </dl>
      </div>
    </a>
  );
}

const EVENT_LABEL: Record<EventPackage['type'], string> = { BIRTHDAY: 'Birthday', CORPORATE: 'Corporate', GROUP: 'Group', PRIVATE: 'Private', EDUCATION: 'School & college' };
export function EventCard({ e }: { e: EventPackage }) {
  const t = useT();
  const guests = e.minGuests && e.maxGuests ? `${e.minGuests} to ${e.maxGuests} guests` : e.maxGuests ? `Up to ${e.maxGuests} guests` : e.minGuests ? `${e.minGuests}+ guests` : null;
  return (
    <article className="flex h-full flex-col overflow-hidden rounded-[1.5rem] border border-line bg-card">
      {e.gallery[0] && <Img src={e.gallery[0]} alt="" sizes="(min-width:1024px) 33vw, 100vw" width={960} height={600} className="aspect-[16/10] w-full object-cover" />}
      <div className="flex flex-1 flex-col p-6">
        <p className="text-sm text-brand-2">{EVENT_LABEL[e.type]}</p>
        <h3 className="mt-1 text-xl font-semibold">{e.title}</h3>
        {e.description && <p className="mt-2 text-sm leading-relaxed text-muted">{e.description}</p>}
        {e.inclusions.length > 0 && (
          <ul className="mt-4 space-y-1.5 text-sm">
            {e.inclusions.map((i) => <li key={i} className="flex gap-2"><span aria-hidden className="mt-2 h-1 w-1 shrink-0 rounded-full bg-brand-2" />{i}</li>)}
          </ul>
        )}
        <div className="mt-auto flex items-end justify-between gap-4 pt-6">
          <p><span className="text-xs text-muted">{t('from')} </span><span className="font-stat text-2xl font-bold">{inr(e.priceFrom)}</span></p>
          {guests && <p className="text-right text-xs text-muted">{guests}</p>}
        </div>
        <a href={`/events?package=${e.id}#enquire`} className="mt-4 rounded-xl border border-line px-4 py-2.5 text-center text-sm font-medium transition-colors hover:border-brand-2">{t('enquire')}</a>
      </div>
    </article>
  );
}
