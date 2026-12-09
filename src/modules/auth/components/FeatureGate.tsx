import React, { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { adminService, readCachedRoles } from '../../admin/services/adminService';
import { readSessionCache, writeSessionCache } from '../../shared/api/sessionCache';
import { ROLES_CACHE_CHANGED_EVENT } from '../../shared/utils/localCacheEvents';
import { useCallerTeam } from '../../team/hooks/useCallerTeam';
import { callerHasTeam } from '../../team/services/teamOverviewService';
import { useEnterpriseRole } from '../../../layouts/useEnterpriseRole';
import type { RolePermission } from '../../shared/types';
import {
  canResolveRouteAccess,
  resolveFeatureRouteAccess,
} from '../../../layouts/featureRouteAccess';

/**
 * FeatureGate.tsx
 * ------------------------------------------------------------------
 * Route-level Feature Access (Layer B) gate. Wraps every page route in
 * App.tsx and applies the SAME decision the sidebar applies
 * (`resolveFeatureRouteAccess` = `resolveMenuVisibility` + static
 * fallback), so a disabled module cannot be reached by typing the URL.
 *
 * Data source (identical to AppLayout's sidebar):
 *   - the session-scoped role cache under `roles:<userId>` (written by
 *     AppLayout / adminService, shared by coalesced GET /api/roles),
 *   - refreshed on the same-tab roles-cache-changed event so an admin
 *     save takes effect on the next render without a reload.
 *   - the session-cached team overview (useCallerTeam, shared with
 *     AppLayout's role derivation — no extra network request): the
 *     `teamLeadAllowed` predicate needs the has-subordinate fact, and
 *     deciding before it lands would bounce a team lead out of Lead
 *     Intake on a cold load. The wait below covers the team fetch
 *     exactly like the matrix fetch. The same applies to the
 *     `managerAllowed` predicate (useEnterpriseRole, shared caches
 *     — no extra network request): a Manager must not be bounced
 *     out of Lead Intake / User Management while the derived role
 *     is still loading.
 *
 * Three outcomes, not two:
 *   granted -> render the page
 *   denied  -> redirect to the dashboard (unchanged)
 *   pending -> the role matrix has not arrived yet, so the static
 *              fallback would be a GUESS for a role that only its own
 *              menuAccess row can authorize. Rendering a neutral
 *              placeholder (instead of redirecting) is what makes a
 *              direct URL / hard reload work: the cold-load bounce to
 *              Home came from deciding on that guess. Admin, unknown
 *              routes and ANY_ROLE routes never wait. (The same
 *              applies to the team overview on `teamLeadAllowed`
 *              routes: undecided means wait, never bounce.)
 *
 * This is a visibility gate, not a security boundary: the server keeps
 * enforcing canonical Action Permissions and Data Visibility on every
 * API call regardless of what any page renders.
 */

function matchRole(roles: RolePermission[], user: { role?: string; id: string } | null): RolePermission | undefined {
  if (!user) return undefined;
  const role = String(user.role || '');
  const normalized = role.toUpperCase();
  return roles.find(rp => rp.roleId === role || rp.roleId === normalized);
}

/** Neutral, shell-preserving placeholder shown only while access is undecided. */
function AccessResolving() {
  return (
    <div className="space-y-4" role="status" aria-label="Checking access">
      <div className="h-9 w-60 bg-stone-100 rounded-[10px] animate-pulse" />
      <div className="h-44 bg-stone-100 rounded-[12px] animate-pulse" />
    </div>
  );
}

export default function FeatureGate({ route, children }: { route: string; children: React.ReactNode }) {
  const user = useAuthState();
  const userId = user?.id;
  // The tree fact for `teamLeadAllowed` routes (Lead Intake). The
  // overview is session-cached and shared with AppLayout, so this
  // hook adds no network request; `teamSettled` is true once the
  // fetch attempt finished (success or failure — a failed load
  // settles as no team, fail closed, exactly like the matrix).
  const callerTeam = useCallerTeam();
  const hasSubordinates = callerHasTeam(callerTeam.overview?.people);
  const teamSettled = !callerTeam.loading;
  // The derived enterprise role for `managerAllowed` routes
  // (Lead Intake, User Management). Route access always uses
  // the REAL role, never a super-admin preview.
  const enterpriseRole = useEnterpriseRole();
  const isManager = enterpriseRole.role === 'manager';
  const roleSettled = !enterpriseRole.loading;
  // Seed from the session cache synchronously: an in-session navigation
  // (and a reload in a tab that already fetched the matrix) decides on the
  // first paint, with no placeholder frame. Instant-load: a cold open
  // seeds from the last server-confirmed matrix in localStorage instead,
  // and the effect below revalidates it in the background — the gate
  // paints the page immediately rather than an access skeleton.
  const [roles, setRoles] = useState<RolePermission[]>(() => {
    if (!userId) return [];
    return readSessionCache<RolePermission[]>(`roles:${userId}`)?.value ?? readCachedRoles();
  });
  const [settled, setSettled] = useState(() =>
    Boolean(userId && (readSessionCache<RolePermission[]>(`roles:${userId}`) || readCachedRoles().length > 0))
  );

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const cacheKey = `roles:${userId}`;

    const cached = readSessionCache<RolePermission[]>(cacheKey);
    if (cached) {
      setRoles(cached.value);
      // A cache hit is a real answer — no need to wait for the network.
      setSettled(true);
    }

    const load = async () => {
      try {
        const rp = await adminService.getRoles();
        if (cancelled) return;
        writeSessionCache(cacheKey, rp);
        setRoles(rp);
      } catch {
        // Network/5xx: keep whatever is on screen; the static fallback
        // already applied, and the sidebar shows the same data.
      } finally {
        // The attempt finished: an empty answer is still an answer (the
        // static fallback then applies, exactly as before this change).
        if (!cancelled) setSettled(true);
      }
    };

    if (!cached) void load();
    window.addEventListener(ROLES_CACHE_CHANGED_EVENT, load);
    return () => {
      cancelled = true;
      window.removeEventListener(ROLES_CACHE_CHANGED_EVENT, load);
    };
  }, [userId]);

  if (!user) {
    // ProtectedRoute guarantees an authenticated user above this gate;
    // anything else falls through to the login redirect via that gate.
    return <Navigate to="/login" replace />;
  }

  const matched = matchRole(roles, user);

  if (!canResolveRouteAccess(route, user.role, matched, { teamSettled, roleSettled })) {
    // Nothing to decide on yet — wait, do NOT redirect. `settled`
    // marks a finished matrix fetch attempt, `teamSettled` a
    // finished team fetch attempt and `roleSettled` a finished
    // enterprise-role derivation, so this can never hang: once
    // all attempts resolve (success or failure) the decision
    // below runs.
    if (!settled || !teamSettled || !roleSettled) return <AccessResolving />;
  }

  if (!resolveFeatureRouteAccess(route, user.role, matched, { hasSubordinates, isManager })) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}

/** Indirection so the component body stays a pure render (testable). */
function useAuthState() {
  return useAuthStore(state => state.user);
}
