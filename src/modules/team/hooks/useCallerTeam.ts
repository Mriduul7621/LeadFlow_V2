import { useEffect, useState } from 'react';
import { useAuthStore } from '../../auth/store/authStore';
import {
  callerSeesTeam,
  loadTeamOverview,
  readCachedTeamOverview,
  type TeamOverviewResponse,
} from '../services/teamOverviewService';

/**
 * useCallerTeam
 * ------------------------------------------------------------------
 * The caller's team overview + the derived "sees a team" fact
 * (callerSeesTeam: scope not 'Own', or >= 1 direct report), for
 * components that only need to know whether the caller gets the
 * team home (the Daily Workbench's Team toggle) or want the payload
 * itself (the TL+ team home, the KPI drill-down). Cache-first
 * through teamOverviewService: when HomeLanding already loaded the
 * overview for the landing decision this is a synchronous cache hit;
 * the network is touched at most once per session otherwise. A
 * failed load settles as `error` with hasTeam=false — callers fail
 * back to the member experience, never to a guessed team view.
 */
export interface CallerTeamState {
  loading: boolean;
  error: boolean;
  overview: TeamOverviewResponse | null;
  hasTeam: boolean;
  refresh: () => void;
}

export function useCallerTeam(): CallerTeamState {
  const userId = useAuthStore(state => state.user?.id);
  const [overview, setOverview] = useState<TeamOverviewResponse | null>(() =>
    userId ? readCachedTeamOverview(userId) : null
  );
  const [loading, setLoading] = useState<boolean>(() => Boolean(userId) && !overview);
  const [error, setError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!userId) {
      setOverview(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    // Instant-load: a cached overview (session or persistent seed)
    // paints immediately; the load below revalidates behind it.
    // loadTeamOverview no-ops on a session-confirmed payload, so
    // in-session navigations still cost no network request.
    const cached = readCachedTeamOverview(userId);
    if (cached) {
      setOverview(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(false);
    loadTeamOverview(userId, { force: reloadTick > 0 })
      .then(res => {
        if (cancelled) return;
        setOverview(res);
      })
      .catch(() => {
        // A failed revalidation keeps the seeded overview on screen;
        // error is only for the nothing-to-show case.
        if (!cancelled && !cached) setError(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, reloadTick]);

  return {
    loading,
    error,
    overview,
    // KPI drill-down (2026-11-13): the switch and the team home
    // follow the "sees a team" rule now, not direct reports alone —
    // an admin/CEO with no reports still sees the team home (and
    // this switch), because their scope is not 'Own'.
    hasTeam: callerSeesTeam(overview),
    refresh: () => setReloadTick(t => t + 1),
  };
}
