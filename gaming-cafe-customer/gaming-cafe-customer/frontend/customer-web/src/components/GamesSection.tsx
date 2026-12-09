import { useT } from '../lib/i18n.js';
import { themeKey, themePosterUrl } from '../lib/theme-video.js';
import type { Game, LiveBoardData, Station } from '../lib/types.js';
import { Img } from './Img.js';
import { LiveBoard } from './LiveBoard.js';
import { Section } from './Section.js';

/**
 * The games section: a bento of up to five games plus the "Right Now" live board under it. Shared by the home page
 * and the /games page (which the navbar's Games link opens), so both look the same.
 * `more` adds the "View all" link to /games (home only; on /games it would point at itself).
 */
export function GamesSection({ games, stations, live, timeZone, more = false }: {
  games: Game[];
  stations: Station[];
  live: LiveBoardData;
  timeZone: string;
  more?: boolean;
}) {
  const t = useT();

  if (!games.length) {
    // No games listed: the live board still shows on its own.
    return live.stations.length > 0 ? (
      <div id="right-now" className="live-strip relative z-10 mx-auto max-w-7xl px-5 pb-12 pt-4 md:px-8">
        <LiveBoard initial={live} timeZone={timeZone} />
      </div>
    ) : null;
  }

  return (
    <Section id="games" title={t('nav_games')} {...(more ? { more: { href: '/games', label: t('view_all') } } : {})} gradTitle>
      {/* Bento: first game large on the left, the next four in a 2x2 grid; each tile is tagged with the game name and
          jumps to that game's card in Right Now below (Book now there opens booking).
          Image: the game's cover, else the photo of the station with the same name, else the bundled game picture. */}
      <ul className="games-bento">
        {games.slice(0, 5).map((g, i) => {
          const same = (name: string) => name.trim().toLowerCase() === g.title.trim().toLowerCase();
          const key = themeKey(g.title);
          const img = g.coverImageUrl ?? stations.find((s) => same(s.name))?.images?.[0] ?? (key ? themePosterUrl(key) : '/images/default-station.webp');
          const board = live.stations.find((s) => same(s.name));
          return (
            <li key={g.id} className={i === 0 ? 'games-bento-big' : ''}>
              <a href={board ? `#rn-${board.id}` : '#right-now'} className="games-bento-tile" aria-label={`${g.title}: see if it is free right now`}>
                {img ? <Img src={img} alt={`${g.title}`} sizes={i === 0 ? '(min-width:768px) 50vw, 100vw' : '(min-width:768px) 25vw, 50vw'} className="h-full w-full object-cover" /> : <span aria-hidden className="games-bento-fallback" />}
                <span className="games-bento-tag">{g.title}</span>
              </a>
            </li>
          );
        })}
      </ul>
      {/* Right Now (live board) sits inside the games section, right under the bento. */}
      {live.stations.length > 0 && (
        <div id="right-now" className="live-strip live-in-games relative z-10 mt-14">
          <LiveBoard initial={live} timeZone={timeZone} />
        </div>
      )}
    </Section>
  );
}
