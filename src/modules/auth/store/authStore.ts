import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { User } from '../../shared/types';
import { clearSessionCache } from '../../shared/api/sessionCache';
import { clearAllPersistentCache } from '../../shared/api/persistentCache';
import { clearCoalescing } from '../../shared/api/coalesce';
import { resetStartupPriority } from '../../shared/api/startupPriority';
import {
  setLocalDbUserIdProvider,
  clearUserCaches,
  clearLegacyGlobalCaches,
} from '../../../services/localDb';
import {
  markHubEmbeddedSession,
  readHubEntryClaims,
} from '../services/hubEntry';

/**
 * authStore.ts
 * ------------------------------------------------------------------
 * Auth state + its persistence. The persisted snapshot is a CACHE of the
 * session (so a reload does not flash an empty shell); it is never proof of
 * anything. Proof comes from the server: `services/authFlow.ts` validates the
 * persisted token on every cold load before `isInitialized` turns true, and
 * `shared/api/http.ts` ends the session whenever the server rejects it.
 */

interface AuthState {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  /** True once startup session validation has settled (see authFlow.ts). */
  isInitialized: boolean;
  isOfflineMode: boolean;
  login: (user: User, token?: string, isOffline?: boolean) => void;
  logout: () => void;
  /** Replace the cached profile with the server's authoritative one. */
  setUser: (user: User) => void;
  setInitialized: (val: boolean) => void;
  setOfflineMode: (val: boolean) => void;
}

/**
 * Hydration signal.
 * ------------------------------------------------------------------
 * `persist` restores the snapshot asynchronously (a promise around the
 * storage read), so components must not decide "am I logged in?" before it
 * lands. `onRehydrateStorage` fires on the SUCCESS and the FAILURE path of
 * that read, which makes this promise always settle - a broken/locked
 * localStorage can therefore never strand the app on the startup gate.
 */
let markHydrationSettled: () => void = () => undefined;
export const authHydrationSettled: Promise<void> = new Promise<void>(resolve => {
  markHydrationSettled = resolve;
});

/** Synchronous snapshot seed (instant-load optimistic shell,
 *  Mahadi-approved 2026-12-09): zustand persist rehydrates
 *  asynchronously, so without this the first frame has no user
 *  and neither the shell nor the identity-keyed caches can paint.
 *  Reading the same snapshot synchronously lets frame one show
 *  the shell + this user's cached data while authFlow validates
 *  the token against the server in the background; an invalid
 *  session runs the normal logout path (caches cleared, /login).
 *  `isInitialized` stays false — the seed is presentation only,
 *  never proof of authentication. */
function readPersistedAuthSnapshot(): {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isOfflineMode: boolean;
} {
  const empty = { user: null, token: null, isAuthenticated: false, isOfflineMode: false };
  try {
    if (typeof localStorage === 'undefined') return empty;
    const raw = localStorage.getItem('leadflow-auth');
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as { state?: Record<string, unknown> };
    const snapshot = (parsed.state ?? parsed) as Record<string, unknown>;
    const user = snapshot.user as User | null | undefined;
    if (!snapshot.isAuthenticated || !snapshot.token || !user?.id) return empty;
    return {
      user,
      token: String(snapshot.token),
      isAuthenticated: true,
      isOfflineMode: Boolean(snapshot.isOfflineMode),
    };
  } catch {
    return empty;
  }
}

const persistedAuthSeed = readPersistedAuthSnapshot();

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: persistedAuthSeed.user,
      token: persistedAuthSeed.token,
      isAuthenticated: persistedAuthSeed.isAuthenticated,
      isInitialized: false,
      isOfflineMode: persistedAuthSeed.isOfflineMode,
      login: (user, token, isOffline = false) => {
        localStorage.setItem('leadflow_last_activity', Date.now().toString());
        // Embedded-mode marker (Mahadi update policy, 2026-12-09):
        // a hub-entry session marks this browser session embedded
        // (download/update cards suppressed — the Hub owns
        // updating). Mark-only here: standalone and reissued
        // tokens carry no entry claim, so clearing on a non-hub
        // token would wrongly end embedded mode after an in-embed
        // password change. The marker is sessionStorage-scoped —
        // it dies with the tab/webview session, so a later direct
        // standalone open shows the cards again.
        if (readHubEntryClaims(token).entry === 'hub') {
          markHubEmbeddedSession();
        }
        set({ user, token: token || null, isAuthenticated: true, isInitialized: true, isOfflineMode: isOffline });
      },
      logout: () => {
        // Capture the signing-out user FIRST: their browser caches must
        // be deleted while their identity is still resolvable.
        const signingOutUser = useAuthStore.getState().user;
        // Danger Zone re-lock trigger (DZ-0): signing out ends any
        // Danger Zone unlock server-side. Best-effort fire-and-forget
        // with the token that is about to be discarded — the unlock
        // also expires on its own within 10 minutes regardless.
        const signingOutToken = useAuthStore.getState().token;
        if (signingOutToken) {
          void fetch('/api/danger-zone/lock', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${signingOutToken}` },
            body: '{}',
          }).catch(() => undefined);
        }
        localStorage.removeItem('leadflow-auth');
        localStorage.removeItem('leadflow_last_activity');
        // Session-scoped data (roles, notifications, permission sheet)
        // belongs to the user being logged out: nothing may be carried
        // into the next session.
        clearSessionCache();
        // In-flight read coalescing belongs to the session too: a request
        // started for the signed-out user must not be joined by the next one.
        clearCoalescing();
        // First-dashboard sequencing must restart for the next login.
        resetStartupPriority();
        // Per-user localStorage business caches (leads, users,
        // notifications) belong to the signing-out user: delete them so
        // the next account on this browser can never fall back to this
        // user's previously visible data. Also sweep the pre-hardening
        // unscoped global keys one last time.
        clearUserCaches(signingOutUser?.id);
        clearLegacyGlobalCaches();
        // Instant-load persistent cache (lf-cache:v1:*): identity-keyed
        // page data must never survive sign-out into the next session.
        // Sweep every identity, not just the signing-out user's keys.
        clearAllPersistentCache();
        // `isInitialized` is deliberately preserved: logging out is a settled
        // state, and re-running validation after a logout is how a page ends
        // up in a redirect loop.
        set({ user: null, token: null, isAuthenticated: false, isOfflineMode: false });
      },
      setUser: (user) => set({ user }),
      setInitialized: (val) => set({ isInitialized: val }),
      setOfflineMode: (val) => set({ isOfflineMode: val }),
    }),
    {
      name: 'leadflow-auth',
      partialize: (state) => ({
        user: state.user,
        token: state.token,
        isAuthenticated: state.isAuthenticated,
        isOfflineMode: state.isOfflineMode,
      }),
      onRehydrateStorage: () => () => {
        markHydrationSettled();
      },
    }
  )
);

/**
 * localDb business-data caches are keyed per authenticated user. The
 * provider is registered here (one-way dependency: authStore ->
 * localDb) so every cache read/write resolves the CURRENT user's scope;
 * when logged out the scope is null and business data is neither read
 * nor persisted.
 */
setLocalDbUserIdProvider(() => useAuthStore.getState().user?.id ?? null);
