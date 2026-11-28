/**
 * Looping clip per game, served from /public/videos/live-<key>.mp4 (+ .jpg poster), picked by keywords in a
 * station or game name. Used by the home "Right Now" cards and the booking page.
 */
const THEME_VIDEOS: [RegExp, string][] = [
  [/\bgta\b|grand theft/i, 'gta'],
  [/\bwwe\b|wrestl|2k\d\d/i, 'wwe'],
  [/\bfc\s?\d|fifa|football|soccer/i, 'fc'],
  [/spider|spidey/i, 'spidey'],
  [/god of war|\bgow\b/i, 'gow'],
];

/** Theme key for a name (e.g. "GTA 6" -> "gta"), or null when no clip matches. */
export function themeKey(name: string): string | null {
  return THEME_VIDEOS.find(([re]) => re.test(name))?.[1] ?? null;
}

export const themeVideoUrl = (key: string) => `/videos/live-${key}.mp4`;
export const themePosterUrl = (key: string) => `/videos/live-${key}.jpg`;
