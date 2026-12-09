import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import AppLayout from '../../../layouts/AppLayout';
import {
  embeddedAuthFailureTarget,
  hubOwnedRouteRedirect,
  resolveEmbeddedHubMode,
} from '../services/hubEntry';

/**
 * ProtectedRoute.tsx
 * ------------------------------------------------------------------
 * The gate in front of every authenticated route. Its only job is to make
 * the startup sequence deterministic:
 *
 *   initializing    -> neutral loading screen (NOT a redirect to /login)
 *   optimistic      -> shell + this user's cached data, painted instantly
 *                      while the session validates in the background
 *   unauthenticated -> /login
 *   granted         -> the app
 *
 * `isInitialized` only turns true after authFlow has hydrated the persisted
 * snapshot and (when a token exists) had the server confirm or reject it.
 * Redirecting before that is exactly what made logged-in users land back on
 * /login: the router evaluated `isAuthenticated` while it was still `false`.
 *
 * Optimistic shell (Instant-load, Mahadi-approved 2026-12-09): when a
 * persisted session snapshot exists, the shell and the user's own
 * identity-keyed cached data paint immediately instead of a full-screen
 * spinner, while `GET /api/auth/session` validates in the background.
 * This trusts nothing new: the cache only repaints what this same user
 * already saw on this device, every API call is still server-authorized,
 * and an invalid/expired session runs the existing logout path — which
 * clears every cache and flips this gate to /login. With no snapshot
 * (first-ever login, signed out) the neutral initializing screen shows
 * briefly, exactly as before.
 */

export type ProtectedAccess = 'initializing' | 'optimistic' | 'unauthenticated' | 'granted';

export interface AuthGateState {
  isInitialized: boolean;
  isAuthenticated: boolean;
  /** A persisted session snapshot (user + token) exists on this device. */
  hasPersistedSession?: boolean;
}

/** Pure decision, so the ordering rule is directly testable. */
export function resolveProtectedAccess(state: AuthGateState): ProtectedAccess {
  if (state.isInitialized) {
    return state.isAuthenticated ? 'granted' : 'unauthenticated';
  }
  if (state.hasPersistedSession) return 'optimistic';
  return 'initializing';
}

/**
 * Synchronous read of the persisted auth snapshot (zustand persist
 * shape `{ state: { user, token, isAuthenticated } }`). Used only to
 * decide whether the optimistic shell may paint — never as proof of
 * authentication; the server validation in authFlow decides that.
 */
export function hasPersistedSessionSnapshot(): boolean {
  try {
    const raw = localStorage.getItem('leadflow-auth');
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { state?: Record<string, unknown> };
    const snapshot: Record<string, unknown> =
      parsed.state ?? (parsed as Record<string, unknown>);
    const user = snapshot.user as { id?: unknown } | null | undefined;
    return Boolean(snapshot.isAuthenticated && snapshot.token && user?.id);
  } catch {
    return false;
  }
}

export default function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const isInitialized = useAuthStore(state => state.isInitialized);
  const isAuthenticated = useAuthStore(state => state.isAuthenticated);
  const user = useAuthStore(state => state.user);
  const location = useLocation();
  // Embedded via Agent Hub (Mahadi 2026-12-10): Hub-owned pages
  // (profile/settings/user management) redirect home on direct
  // URL access — never a blank/"controlled by Hub" page — and an
  // invalid/expired session returns to Agent Hub home instead of
  // stranding the user on a LeadFlow sign-in screen.
  const [embeddedHub] = React.useState(() => resolveEmbeddedHubMode());
  const hubReturnTarget = embeddedAuthFailureTarget(embeddedHub);
  React.useEffect(() => {
    if (hubReturnTarget && isInitialized && !isAuthenticated) {
      window.location.assign(hubReturnTarget);
    }
  }, [hubReturnTarget, isInitialized, isAuthenticated]);

  const access = resolveProtectedAccess({
    isInitialized,
    isAuthenticated,
    // The hydrated store snapshot counts too (persist may land
    // before the first render); the localStorage read covers the
    // pre-hydration frame.
    hasPersistedSession: Boolean(isAuthenticated && user?.id) || hasPersistedSessionSnapshot(),
  });

  if (access === 'initializing') {
    return (
      <div
        data-testid="auth-initializing"
        className="min-h-screen bg-white flex items-center justify-center"
      >
        <div className="w-10 h-10 border-4 border-slate-100 border-t-[#978C21] rounded-full animate-spin"></div>
      </div>
    );
  }

  if (access === 'unauthenticated') {
    if (hubReturnTarget) {
      return (
        <div
          data-testid="hub-returning"
          className="min-h-screen bg-white flex items-center justify-center"
          role="status"
        >
          <p className="text-sm font-semibold text-stone-600">Returning to Agent Hub…</p>
        </div>
      );
    }
    return <Navigate to="/login" replace />;
  }

  const hubOwnedRedirect = hubOwnedRouteRedirect(location.pathname, embeddedHub);
  if (hubOwnedRedirect) return <Navigate to={hubOwnedRedirect} replace />;

  return <AppLayout>{children}</AppLayout>;
}
