/**
 * Home page design: "classic" (default) or the full "3d" game world. The visitor's choice is remembered in this browser
 * (localStorage) and switched with the 3D View / Classic View button in the menu bar.
 */
export type ViewMode = 'classic' | '3d';
const KEY = 'gcs-world';

export function getViewMode(): ViewMode {
  if (typeof window === 'undefined') return 'classic';
  try {
    return window.localStorage.getItem(KEY) === '3d' ? '3d' : 'classic';
  } catch {
    return 'classic';
  }
}

/** The 3D world needs WebGL, and is not offered to visitors who asked for reduced motion. */
export function can3D(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

/** Save the choice and open the home page in that design (a full load, so the right scene starts cleanly). */
export function setViewMode(mode: ViewMode) {
  try {
    window.localStorage.setItem(KEY, mode);
  } catch {
    /* storage blocked: still switch for this load via the query below */
  }
  window.location.href = mode === '3d' ? '/?view=3d' : '/?view=classic';
}
