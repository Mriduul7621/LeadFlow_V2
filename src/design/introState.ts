/**
 * introState — the first-launch intro's "seen" flag, split out of
 * IntroFlow.tsx (Instant-load, Mahadi 2026-12-09) so App can decide
 * whether the intro is needed WITHOUT statically importing the
 * intro screen — and its 409 KB of embedded photos — into every
 * launch's initial bundle. IntroFlow itself is lazy-loaded and
 * only downloads on the one launch that shows it.
 */

export const INTRO_DONE_KEY = 'leadflow-intro-done-v1';

export function isIntroDone(): boolean {
  try {
    return localStorage.getItem(INTRO_DONE_KEY) === '1';
  } catch {
    return true; // locked storage: never trap the user in the intro
  }
}

export function markIntroDone(): void {
  try {
    localStorage.setItem(INTRO_DONE_KEY, '1');
  } catch {
    // storage unavailable; the intro simply shows again next launch
  }
}
