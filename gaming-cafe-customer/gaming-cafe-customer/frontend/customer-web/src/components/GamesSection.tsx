import { useT } from '../lib/i18n.js';
import type { Game, LiveBoardData, Station } from '../lib/types.js';
import { GameClips } from './GameClips.js';
import { LiveBoard } from './LiveBoard.js';
import { Section } from './Section.js';

/**
 * The games section: every game as a clip card (video, consoles, Book now). Shared by the home page
 * and the /games page (which the navbar's Games link opens), so both look the same.
 * `more` adds the "View all" link to /games (home only; on /games it would point at itself).
 */
export function GamesSection({ games, live, timeZone, more = false }: {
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
      {/* Each game with its clip playing, consoles and Book now. */}
      <div id="right-now" className="relative z-10">
        <GameClips games={games} />
      </div>
    </Section>
  );
}
