/**
 * theme.ts — dark stays, DEFAULT LIGHT (Mahadi, 2026-12-09).
 * Precedence: saved user selection > device prefers-color-scheme
 * > light. Toggling saves the choice; live device changes apply
 * only while no saved choice exists.
 */
export type ThemeName = 'light' | 'dark';
export const THEME_STORAGE_KEY = 'leadflow-theme';

export function resolveTheme(saved: unknown, devicePrefersDark: boolean): ThemeName {
  if (saved === 'light' || saved === 'dark') return saved;
  return devicePrefersDark ? 'dark' : 'light';
}

export function savedTheme(): ThemeName | null {
  try {
    const v = localStorage.getItem(THEME_STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

export function currentTheme(): ThemeName {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function apply(theme: ThemeName) {
  document.documentElement.dataset.theme = theme;
}

/** Call once before first render (main.tsx). */
export function initTheme(): void {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  /* Hub fragment theme wins first paint (Mahadi 2026-12-25). */
  let fromHub: ThemeName | null = null;
  try { const t = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('theme'); if (t==='dark'||t==='light') fromHub=t; } catch { /* ignore */ }
  if (fromHub) { try { localStorage.setItem(THEME_STORAGE_KEY, fromHub); } catch { /* ignore */ } }
  apply(fromHub ?? resolveTheme(savedTheme(), media.matches));
  media.addEventListener?.('change', (e) => {
    if (!savedTheme()) apply(resolveTheme(null, e.matches));
  });
}

/** Toggle + save the user's choice (wins over device from now on). */
export function toggleTheme(): ThemeName {
  const next: ThemeName = currentTheme() === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Locked storage: theme still applies for this session.
  }
  apply(next);
  return next;
}
