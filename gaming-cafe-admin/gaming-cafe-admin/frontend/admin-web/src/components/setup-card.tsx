import type { ReactNode } from 'react';
import { SETUP_TYPE_LABEL, type StationRow } from '../types.js';
import { setupSlotMinutes } from '@gcs/shared';

/**
 * One gaming setup as a picture card: image (+ video chip), name, status badge, "PS5 Gaming · 1 hour · 1 to 4
 * players", description. Setup management shows it with View bookings / Edit; the New booking wizard shows the
 * same card as a selectable option.
 */
export function SetupCard({ setup: s, branchName, actions, selected, onSelect, availability }: {
  setup: StationRow;
  branchName?: string;
  actions?: ReactNode;
  /** Selectable mode (New booking): the whole card is one button. */
  selected?: boolean;
  onSelect?: () => void;
  /** Availability for the chosen day, e.g. { text: '5 slots free', tone: 'is-free' }. */
  availability?: { text: string; tone: string; title?: string };
}) {
  const status = !s.isActive ? ['Inactive', 'is-off'] : s.status === 'ACTIVE' ? ['Active', 'is-on'] : [s.status === 'MAINTENANCE' ? 'Maintenance' : 'Offline', 'is-warn'];
  const inner = (
    <>
      <span className="setup-card-img">
        <img src={s.images[0] ?? `${import.meta.env.BASE_URL}images/default-station.webp`} alt="" loading="lazy" />
        {s.videoUrl && <span className="setup-card-chip">▶ video</span>}
        {selected && <span className="setup-card-tick" aria-hidden>✓</span>}
      </span>
      <span className="setup-card-body">
        <span className="setup-card-top">
          <span className="setup-card-name">{s.name}</span>
          <span className={`setup-status ${status[1]}`}>{status[0]}</span>
        </span>
        <span className="setup-card-tags">
          <span>🎮 {SETUP_TYPE_LABEL[s.consoleType] ?? s.consoleType}</span>
          <span>⏱ {setupSlotMinutes(s) === 30 ? '30 min slots' : '1 hour slots'}</span>
          <span>👥 {s.maxPlayers > 1 ? `1 to ${s.maxPlayers} players` : '1 player'}</span>
        </span>
        {availability && <span className={`setup-avail ${availability.tone}`} title={availability.title}><i aria-hidden />{availability.text}</span>}
        {s.description && <span className="setup-card-desc">{s.description}</span>}
        {branchName && <span className="setup-card-desc">{branchName}</span>}
        {onSelect ? <span className="setup-card-pick">{selected ? 'Selected · continue ›' : 'Select this setup ›'}</span> : actions && <span className="setup-card-actions">{actions}</span>}
      </span>
    </>
  );
  return onSelect ? (
    <button type="button" role="radio" aria-checked={Boolean(selected)} className={`setup-card is-pickable${selected ? ' is-selected' : ''}`} onClick={onSelect}>{inner}</button>
  ) : (
    <article className="setup-card">{inner}</article>
  );
}
