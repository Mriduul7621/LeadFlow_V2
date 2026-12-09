import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../../auth/store/authStore';
import { leadService } from '../../leads/services/leadService';
import { localDb } from '../../../services/localDb';
import type { Lead } from '../../shared/types';
import { waitForCriticalStartup } from '../../shared/api/startupPriority';

/**
 * useAgentHomeLeads — the Agent home's own lead list (Agent
 * workspace rebuild, 2026-11-20).
 * ------------------------------------------------------------------
 * The Recent leads strip and the Weekly activity chart need
 * lead-level data (timestamps, statusHistory) that neither the
 * dashboard metrics nor the queue buckets carry — so the Agent
 * home loads the caller's visible leads once, through the same
 * scoped read the lead pages use (the server enforces visibility;
 * nothing here can widen it).
 *
 * Deliberately NOT in useEnterpriseHomeData: that hook is shared
 * by all four homes and is pinned (by test) to never call
 * getLeads. This load waits for the critical startup gate (GET
 * /api/dashboard) so it never competes with the home's KPIs on a
 * slow connection.
 *
 * Instant-load (Mahadi 2026-12-09): the strip/chart seed from the
 * identity-keyed localDb lead mirror on first paint; the gated
 * revalidation replaces them in place. A failed refresh keeps the
 * seeded leads instead of blanking the sections.
 */
export interface AgentHomeLeads {
  leads: Lead[];
  loading: boolean;
  error: boolean;
  refresh: () => void;
}

export function useAgentHomeLeads(): AgentHomeLeads {
  const user = useAuthStore(state => state.user);
  const seedRef = useRef<{ leads: Lead[]; seeded: boolean } | null>(null);
  if (seedRef.current === null) {
    seedRef.current = user
      ? { leads: localDb.getLeads(), seeded: localDb.hasCachedLeads() }
      : { leads: [], seeded: false };
  }
  const [leads, setLeads] = useState<Lead[]>(seedRef.current.leads);
  const [loading, setLoading] = useState(!seedRef.current.seeded);
  const [error, setError] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const refresh = useCallback(() => setReloadTick(tick => tick + 1), []);
  const seededRef = useRef(seedRef.current.seeded);

  useEffect(() => {
    if (!user) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    // Optimistic-shell first frame may render before the auth
    // snapshot hydrates (user null at seed time): seed from the
    // mirror as soon as identity is known, before revalidating.
    if (!seededRef.current && localDb.hasCachedLeads()) {
      setLeads(localDb.getLeads());
      seededRef.current = true;
      setLoading(false);
    }
    if (!seededRef.current) setLoading(true);
    setError(false);
    void (async () => {
      try {
        await waitForCriticalStartup();
        const visible = await leadService.getLeads();
        if (cancelled) return;
        setLeads(visible ?? []);
        seededRef.current = true;
      } catch {
        if (cancelled) return;
        if (!seededRef.current) {
          setLeads([]);
          setError(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, reloadTick]);

  return { leads, loading, error, refresh };
}
