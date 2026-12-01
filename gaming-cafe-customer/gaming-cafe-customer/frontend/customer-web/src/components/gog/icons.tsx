import type { SVGProps } from 'react';

/**
 * Line icons for the GOG black & gold theme. Inline SVG (the project's existing approach: no icon package),
 * 24×24, stroke = currentColor so the gold / ink colour comes from CSS.
 */
type P = SVGProps<SVGSVGElement>;
const base = (p: P) => ({ width: 24, height: 24, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true, focusable: false, ...p });

export const IconGamepad = (p: P) => (
  <svg {...base(p)}><path d="M6.5 8h11a4 4 0 0 1 3.9 4.9l-.9 3.9a2.3 2.3 0 0 1-4 1L14.8 16H9.2l-1.7 1.8a2.3 2.3 0 0 1-4-1l-.9-3.9A4 4 0 0 1 6.5 8Z" /><path d="M8 10.5v3M6.5 12h3" /><circle cx="15.5" cy="11.2" r=".6" fill="currentColor" /><circle cx="17.4" cy="13" r=".6" fill="currentColor" /></svg>
);
export const IconSnow = (p: P) => (
  <svg {...base(p)}><path d="M12 2v20M4.5 6.5l15 11M19.5 6.5l-15 11" /><path d="M9.5 3.5 12 6l2.5-2.5M9.5 20.5 12 18l2.5 2.5M3 9.7l3.4.9-.9 3.4M21 14.3l-3.4-.9.9-3.4M3.9 15.1l3.4-.9.9 3.4M20.1 8.9l-3.4.9-.9-3.4" /></svg>
);
export const IconWifi = (p: P) => (
  <svg {...base(p)}><path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.3a9.5 9.5 0 0 1 13 0M8.6 15.5a5 5 0 0 1 6.8 0" /><circle cx="12" cy="19" r="1.1" fill="currentColor" /></svg>
);
export const IconSnacks = (p: P) => (
  <svg {...base(p)}><path d="M4 9h7l-1 12H5L4 9ZM3.5 9h8M7 9l1.5-6" /><path d="M13 13h7l-.8 8h-5.4L13 13ZM12.5 13h8M14.5 13c0-2 1-3.5 3-3.5s3 1.5 3 3.5" /></svg>
);
export const IconSeat = (p: P) => (
  <svg {...base(p)}><path d="M5 11V7a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v4" /><path d="M3 12a2 2 0 0 1 4 0v2h10v-2a2 2 0 0 1 4 0v5H3v-5ZM6 17v3M18 17v3" /></svg>
);
export const IconClock = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
);
export const IconLayers = (p: P) => (
  <svg {...base(p)}><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5M3 17.5l9 5 9-5" /></svg>
);
export const IconUsers = (p: P) => (
  <svg {...base(p)}><circle cx="9" cy="8" r="3.2" /><path d="M3 20a6 6 0 0 1 12 0M16 4.8a3.2 3.2 0 0 1 0 6.4M17.5 14.2A6 6 0 0 1 21 20" /></svg>
);
export const IconPin = (p: P) => (
  <svg {...base(p)}><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z" /><circle cx="12" cy="9.5" r="2.5" /></svg>
);
export const IconHeadset = (p: P) => (
  <svg {...base(p)}><path d="M4 14v-2a8 8 0 0 1 16 0v2" /><rect x="3" y="13" width="4" height="6" rx="1.5" /><rect x="17" y="13" width="4" height="6" rx="1.5" /><path d="M19 19a3 3 0 0 1-3 3h-3" /></svg>
);
export const IconCalendar = (p: P) => (
  <svg {...base(p)}><rect x="3.5" y="5" width="17" height="15.5" rx="2.5" /><path d="M3.5 10h17M8 3v4M16 3v4M8 14h2M12 14h2M8 17h2" /></svg>
);
export const IconArrow = (p: P) => (
  <svg {...base(p)}><path d="M5 12h14M13 6l6 6-6 6" /></svg>
);
export const IconDirections = (p: P) => (
  <svg {...base(p)}><path d="m21 3-7.5 18-2.5-7.5L3.5 11 21 3Z" /></svg>
);
export const IconWhatsapp = (p: P) => (
  <svg {...base({ ...p, stroke: 'none', fill: 'currentColor' })}><path d="M12 2.2A9.8 9.8 0 0 0 3.6 17l-1.4 4.8 4.9-1.3A9.8 9.8 0 1 0 12 2.2Zm0 17.8c-1.5 0-3-.4-4.2-1.2l-.3-.2-2.9.8.8-2.8-.2-.3A8.1 8.1 0 1 1 12 20Zm4.5-6c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.6 6.6 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2c0 1.3 1 2.6 1.1 2.8.1.2 1.9 2.9 4.6 4 1.7.7 2.4.8 3.2.7.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.2-.2-.5-.3Z" /></svg>
);
export const IconInstagram = (p: P) => (
  <svg {...base(p)}><rect x="3" y="3" width="18" height="18" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.3" cy="6.7" r=".9" fill="currentColor" stroke="none" /></svg>
);
export const IconPhone = (p: P) => (
  <svg {...base(p)}><path d="M5 3.5h3l1.5 4.5-2 1.2a12 12 0 0 0 7.3 7.3l1.2-2 4.5 1.5v3a2 2 0 0 1-2.2 2A17 17 0 0 1 3 5.7a2 2 0 0 1 2-2.2Z" /></svg>
);
export const IconCheck = (p: P) => (
  <svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="m8 12.3 2.6 2.6L16.5 9" /></svg>
);
export const IconMap = (p: P) => (
  <svg {...base(p)}><path d="M9 4 3.5 6v14L9 18l6 2 5.5-2V4L15 6 9 4Z" /><path d="M9 4v14M15 6v14" /><circle cx="15" cy="10.5" r="1.6" fill="currentColor" stroke="none" /></svg>
);

/**
 * Coloured location pin (red gradient drop with a white centre, ripple rings at the base), drawn in-house for the
 * footer "Find us" link. Not a line icon: it carries its own colours. `id` keeps the gradient ids unique per use.
 */
export const IconLocationPin = ({ id = 'pin', ...p }: P & { id?: string }) => (
  <svg width={48} height={60} viewBox="0 0 48 60" aria-hidden focusable={false} {...p}>
    <defs>
      <linearGradient id={`${id}-g`} x1="0" y1="0" x2="1" y2="0">
        <stop offset="0" stopColor="#9f0d0d" />
        <stop offset="0.55" stopColor="#d21f1f" />
        <stop offset="1" stopColor="#e8302a" />
      </linearGradient>
    </defs>
    <g className="pin-rings">
      <ellipse cx="24" cy="53.5" rx="15" ry="4.6" fill={`url(#${id}-g)`} />
      <ellipse cx="24" cy="53.5" rx="10.5" ry="3.1" fill="#fff" />
      <ellipse cx="24" cy="53.5" rx="7.4" ry="2.1" fill={`url(#${id}-g)`} />
      <ellipse cx="24" cy="53.5" rx="3.9" ry="1.1" fill="#fff" />
    </g>
    <g className="pin-drop">
      <path d="M24 3C13.5 3 5 11.3 5 21.6c0 6.3 3.3 11.3 7.2 16.2L24 52l11.8-14.2c3.9-4.9 7.2-9.9 7.2-16.2C43 11.3 34.5 3 24 3Z" fill={`url(#${id}-g)`} />
      <circle cx="24" cy="21" r="8.6" fill="#fff" />
    </g>
  </svg>
);
