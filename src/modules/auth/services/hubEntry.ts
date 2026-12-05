/**
 * hubEntry.ts — Agent Hub entry mode (Phase 4, Mahadi 2026-12-06).
 * ------------------------------------------------------------------
 * When a user opens LeadFlow FROM Agent Hub, the Hub token is
 * exchanged server-side (POST /api/auth/hub-exchange) for a
 * LeadFlow session token carrying `entry: 'hub'` + the Hub's
 * current `theme`. In Hub-entry mode LeadFlow shows no separate
 * profile / settings / user-management pages — the Hub controls
 * them (unified-identity design, Addendum) — and renders in the
 * Hub's theme so it reads as one app (Addendum 3).
 *
 * This module only DECODES the session token's claims for display
 * (never verifies — the server already did) and mirrors them onto
 * <html> dataset attributes so CSS can respond. Standalone entry
 * is untouched: no claims, no dataset, every page as today.
 */

export type HubEntryMode = 'standalone' | 'hub';
export type HubTheme = 'dark' | 'light';

export interface HubEntryClaims {
  entry: HubEntryMode;
  theme: HubTheme;
}

const DEFAULT_CLAIMS: HubEntryClaims = { entry: 'standalone', theme: 'dark' };

/** Decode (not verify) the entry/theme claims of a session token. */
export function readHubEntryClaims(token: string | null | undefined): HubEntryClaims {
  if (!token) return DEFAULT_CLAIMS;
  try {
    const payload = JSON.parse(
      atob(String(token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
    );
    return {
      entry: payload?.entry === 'hub' ? 'hub' : 'standalone',
      theme: payload?.theme === 'light' ? 'light' : 'dark',
    };
  } catch {
    return DEFAULT_CLAIMS;
  }
}

/**
 * Mirror the entry mode + theme onto <html> so CSS and tests can
 * key off them. Standalone removes the attributes entirely.
 */
export function applyHubEntryDom(claims: HubEntryClaims): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (claims.entry === 'hub') {
    root.dataset.entry = 'hub';
    root.dataset.theme = claims.theme;
  } else {
    delete root.dataset.entry;
    delete root.dataset.theme;
  }
}

/** Nav paths the Hub owns in Hub-entry mode (profile/settings/users). */
export function isHubOwnedPath(path: string): boolean {
  const p = String(path || '');
  return p === '/settings' || p.startsWith('/settings/') || p === '/users' || p.startsWith('/users/');
}
