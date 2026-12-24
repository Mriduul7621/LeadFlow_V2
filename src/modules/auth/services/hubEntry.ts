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
    try { localStorage.setItem('leadflow-theme', claims.theme); } catch { /* ignore */ }
  } else {
    delete root.dataset.entry;
    /* Standalone keeps saved/device theme (Mahadi 2026-12-25):
       deleting data-theme forced light, breaking Hub sync. */
    let saved: string | null = null;
    try { saved = localStorage.getItem('leadflow-theme'); } catch { /* ignore */ }
    root.dataset.theme = saved === 'dark' || saved === 'light' ? saved
      : (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }
}

/**
 * Nav paths the Hub owns in Hub-entry mode (profile/settings/users).
 * Data Sync lives in Agent Hub (Mahadi, 2026-12-10): its LeadFlow
 * surfaces — Settings "Network & Sync", directory sync in User
 * Management, the Administration directory's System entry — sit on
 * these Hub-owned paths, so nav/directory filtering plus the route
 * redirect hide them embedded; the pages also guard their sync
 * sections directly. Standalone keeps Data Sync exactly as-is, and
 * background auto-sync is untouched (UI surfaces only).
 */
export function isHubOwnedPath(path: string): boolean {
  const p = String(path || '');
  return p === '/settings' || p.startsWith('/settings/') || p === '/users' || p.startsWith('/users/');
}

/**
 * Embedded-session marker (Mahadi update policy, 2026-12-09):
 * update push reaches LH/LF only through Agent Hub, so when
 * LeadFlow is entered embedded via the Hub it must not show its
 * own download/update card — the Hub owns updating. Standalone
 * LeadFlow keeps the cards exactly as before.
 *
 * The marker is SESSION-scoped (sessionStorage): it is set on a
 * Hub hand-off arrival and whenever a hub-entry session token is
 * established, survives in-app navigation and refresh inside the
 * embedded session, and dies with the tab/webview session. A
 * later direct (standalone) open therefore shows the cards again
 * even if a persisted hub-entry token is restored — the token
 * claim alone never suppresses. Signing out inside the embed
 * keeps the marker (still embedded context); it ends only with
 * the browser session.
 */
export const HUB_EMBEDDED_SESSION_KEY = 'lf-hub-embedded-session';

export type SessionStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultSessionStorage(): SessionStorageLike | null {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  } catch {
    return null;
  }
}

export function markHubEmbeddedSession(storage: SessionStorageLike | null = defaultSessionStorage()): void {
  try {
    storage?.setItem(HUB_EMBEDDED_SESSION_KEY, '1');
  } catch {
    // Storage unavailable (private mode etc.) — suppression is
    // best-effort; the cards failing open is the safe direction.
  }
}

export function clearHubEmbeddedSession(storage: SessionStorageLike | null = defaultSessionStorage()): void {
  try {
    storage?.removeItem(HUB_EMBEDDED_SESSION_KEY);
  } catch {
    // See markHubEmbeddedSession.
  }
}

export function isHubEmbeddedSession(storage: SessionStorageLike | null = defaultSessionStorage()): boolean {
  try {
    return storage?.getItem(HUB_EMBEDDED_SESSION_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Embedded Hub-controlled pages (Mahadi, 2026-12-10): in embedded
 * mode the Hub owns profile / settings / user management. Those
 * destinations leave the nav AND direct URL access redirects home
 * — never a blank or "controlled by Hub" placeholder page. A
 * sign-in failure inside the embedded flow likewise never strands
 * the user on a LeadFlow fail/login screen: it routes back to
 * Agent Hub home with at most a brief notice. "Back to Agent Hub"
 * always lands directly on Hub home, no intermediate page.
 *
 * Embedded mode is the session-scoped marker above (set on Hub
 * hand-off arrival and on hub-entry login), NOT the token claim
 * alone: a later direct standalone open shows everything normally
 * even with a persisted hub-entry token restored, while an
 * in-embed password change (reissued token, no entry claim) stays
 * embedded because the marker survives.
 */
export const AGENT_HUB_HOME_URL = 'https://agenthub-sli.vercel.app/';

export function resolveEmbeddedHubMode(
  storage: SessionStorageLike | null = defaultSessionStorage(),
): boolean {
  return isHubEmbeddedSession(storage);
}

/** Nav items visible in the current mode (Hub-owned hidden embedded). */
export function visibleNavItems<T extends { path: string }>(items: T[], embedded: boolean): T[] {
  return embedded ? items.filter(item => !isHubOwnedPath(item.path)) : items;
}

/** Direct URL to a Hub-owned page in embedded mode → LeadFlow home. */
export function hubOwnedRouteRedirect(pathname: string, embedded: boolean): '/' | null {
  return embedded && isHubOwnedPath(pathname) ? '/' : null;
}

/**
 * Embedded auth failure (hub-exchange rejected, invalid/expired
 * session, sign-out inside the embed) → Agent Hub home directly.
 * Standalone keeps the normal LeadFlow login (null).
 */
export function embeddedAuthFailureTarget(embedded: boolean): string | null {
  return embedded ? AGENT_HUB_HOME_URL : null;
}

/**
 * Explicit sign-out → Agent Hub login (Mahadi, 2026-12-25):
 * signing out of LeadFlow — standalone OR embedded in Agent Hub —
 * lands on the Agent Hub login, never the LeadFlow login. The Hub
 * root IS its login when no Hub session exists.
 *
 * Embedded, the LeadFlow session ending is not enough: the parent
 * Hub session must end too, or the user lands back inside a
 * signed-in Hub. So the embed first postMessages the parent
 * ({ type: 'leadflow:sign-out' }, exact Hub origin — the Hub signs
 * itself out and shows its login), then falls back to top-level
 * navigation to the Hub root if the parent does not act on it.
 * Standalone navigates straight there.
 */
export const AGENT_HUB_LOGIN_URL = AGENT_HUB_HOME_URL;
export const AGENT_HUB_ORIGIN = 'https://agenthub-sli.vercel.app';
export const HUB_SIGN_OUT_MESSAGE_TYPE = 'leadflow:sign-out';
/** Grace for the parent Hub to handle the sign-out message. */
export const HUB_SIGN_OUT_FALLBACK_MS = 400;

export interface SignOutWindowLike {
  parent?: SignOutWindowLike | null;
  top?: SignOutWindowLike | null;
  location: { assign: (url: string) => void };
  postMessage?: (message: unknown, targetOrigin: string) => void;
}

export type SignOutRedirectRoute = 'postMessage+top-fallback' | 'top' | 'self';

/**
 * Leave LeadFlow for the Agent Hub login after an explicit
 * sign-out. Call AFTER the local session is cleared. Returns the
 * route taken (tests / diagnostics).
 */
export function redirectToAgentHubLogin(
  win: SignOutWindowLike = window as unknown as SignOutWindowLike,
  schedule: (fn: () => void, ms: number) => void = (fn, ms) => { setTimeout(fn, ms); },
): SignOutRedirectRoute {
  const embedded = Boolean(win.parent) && win.parent !== win;
  if (embedded) {
    try {
      win.parent!.postMessage?.(
        { type: HUB_SIGN_OUT_MESSAGE_TYPE, source: 'leadflow', redirect: AGENT_HUB_LOGIN_URL },
        AGENT_HUB_ORIGIN,
      );
    } catch {
      // Parent unreachable — the top-nav fallback below still runs.
    }
    schedule(() => {
      try {
        (win.top ?? win).location.assign(AGENT_HUB_LOGIN_URL);
      } catch {
        win.location.assign(AGENT_HUB_LOGIN_URL);
      }
    }, HUB_SIGN_OUT_FALLBACK_MS);
    return 'postMessage+top-fallback';
  }
  try {
    (win.top ?? win).location.assign(AGENT_HUB_LOGIN_URL);
    return win.top && win.top !== win ? 'top' : 'self';
  } catch {
    win.location.assign(AGENT_HUB_LOGIN_URL);
    return 'self';
  }
}
