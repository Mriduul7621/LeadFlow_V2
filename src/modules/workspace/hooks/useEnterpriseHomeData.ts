import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../../auth/store/authStore';
import { useCallerTeam, type CallerTeamState } from '../../team/hooks/useCallerTeam';
import { dashboardService, type DashboardMetrics } from '../../dashboard/services/dashboardService';
import { leadService, type FollowUpQueueItem } from '../../leads/services/leadService';
import { metadataService } from '../../metadata/services/metadataService';
import type { DropdownOption } from '../../shared/types';
import {
  markCriticalStartupSettled,
  waitForCriticalStartup,
} from '../../shared/api/startupPriority';
import { isForbiddenError } from '../../shared/api/forbidden';
import {
  readPersistentCache,
  writePersistentCache,
} from '../../shared/api/persistentCache';

/**
 * useEnterpriseHomeData — the shared data load for the enterprise
 * role homes (Enterprise Preview redesign, 2026-11-19).
 * ------------------------------------------------------------------
 * One hook, one loading pattern, all homes: the scoped team
 * overview (KPIs), the dashboard metrics (conversion, NCP, team
 * stats, status counts), the follow-up queue buckets (attention
 * lists), and the FollowUpStatus dictionary (terminal flags for
 * the pipeline bottleneck).
 *
 * Removed 2026-11-20 (Team Lead / Manager / Admin workspace):
 * the 7-day chart pipeline (chartDays / chartTruncated, built
 * from the queue buckets) and the `withUsers` roster read — the
 * shared Team Overview home charts team activity from the loaded
 * leads list instead, and the Active users KPI is gone with the
 * old Admin home. Nothing reads them anymore.
 *
 * Startup sequencing mirrors the old Dashboard: GET /api/dashboard
 * is the session's critical request — it releases the startup gate
 * in `finally` (success or failure) and every deferred read waits
 * for it, so the home never competes with itself on a slow
 * connection. The queue reads are three bounded bucket reads
 * (overdue / today / upcoming, 50 each) — never one bucket=all
 * read, which would truncate.
 *
 * Instant-load (Mahadi 2026-12-09): metrics + queue seed
 * synchronously from the identity-keyed persistent cache, so a
 * cold open paints the last confirmed home instantly (with an
 * "Updated HH:MM" honesty line) while the same sequenced loads
 * revalidate in the background. The startup gate is unchanged —
 * cache-first only removes the wait from the user's eyes, never
 * the request ordering that fixed the 47.6 s contention incident.
 * A failed revalidation keeps the seeded figures; only a server
 * 403 (access revoked) replaces them, via the forbidden state.
 *
 * Nothing here invents a number: every figure the homes show comes
 * from one of these server payloads (current or last-confirmed).
 */

export interface EnterpriseHomeData {
  callerTeam: CallerTeamState;
  metrics: DashboardMetrics | null;
  metricsLoading: boolean;
  metricsError: string | null;
  forbidden: boolean;
  queueLoading: boolean;
  overdueItems: FollowUpQueueItem[];
  todayItems: FollowUpQueueItem[];
  upcomingItems: FollowUpQueueItem[];
  overdueTotal: number;
  todayTotal: number;
  statusOptions: DropdownOption[];
  /** True while a background revalidation runs over seeded data. */
  refreshing: boolean;
  /** Epoch ms the shown metrics were server-confirmed, or null. */
  updatedAt: number | null;
  refresh: () => void;
}

interface HomeQueueCache {
  overdueItems: FollowUpQueueItem[];
  todayItems: FollowUpQueueItem[];
  upcomingItems: FollowUpQueueItem[];
  overdueTotal: number;
  todayTotal: number;
  statusOptions: DropdownOption[];
}

export const HOME_METRICS_CACHE_RESOURCE = 'home-metrics';
export const HOME_QUEUE_CACHE_RESOURCE = 'home-queue';

export function useEnterpriseHomeData(): EnterpriseHomeData {
  const user = useAuthStore(state => state.user);
  const userId = user?.id;
  const callerTeam = useCallerTeam();

  const seedRef = useRef<{
    metrics: DashboardMetrics | null;
    metricsAt: number | null;
    queue: HomeQueueCache | null;
  } | null>(null);
  if (seedRef.current === null) {
    const metricsSeed = readPersistentCache<DashboardMetrics>(userId, HOME_METRICS_CACHE_RESOURCE);
    const queueSeed = readPersistentCache<HomeQueueCache>(userId, HOME_QUEUE_CACHE_RESOURCE);
    seedRef.current = {
      metrics: metricsSeed?.data ?? null,
      metricsAt: metricsSeed?.fetchedAt ?? null,
      queue: queueSeed?.data ?? null,
    };
  }
  const seed = seedRef.current;

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(seed.metrics);
  const [metricsLoading, setMetricsLoading] = useState(!seed.metrics);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [updatedAt, setUpdatedAt] = useState<number | null>(seed.metricsAt);
  const [refreshing, setRefreshing] = useState(false);
  const metricsRef = useRef(metrics);
  metricsRef.current = metrics;

  const [queueLoading, setQueueLoading] = useState(!seed.queue);
  const [overdueItems, setOverdueItems] = useState<FollowUpQueueItem[]>(seed.queue?.overdueItems ?? []);
  const [todayItems, setTodayItems] = useState<FollowUpQueueItem[]>(seed.queue?.todayItems ?? []);
  const [upcomingItems, setUpcomingItems] = useState<FollowUpQueueItem[]>(seed.queue?.upcomingItems ?? []);
  const [overdueTotal, setOverdueTotal] = useState(seed.queue?.overdueTotal ?? 0);
  const [todayTotal, setTodayTotal] = useState(seed.queue?.todayTotal ?? 0);
  const [statusOptions, setStatusOptions] = useState<DropdownOption[]>(seed.queue?.statusOptions ?? []);
  const queueSeededRef = useRef(Boolean(seed.queue));

  const [reloadTick, setReloadTick] = useState(0);
  const refresh = useCallback(() => {
    callerTeam.refresh();
    setReloadTick(tick => tick + 1);
  }, [callerTeam]);

  const loadDashboardData = useCallback(async () => {
    if (!user) {
      markCriticalStartupSettled();
      setMetricsLoading(false);
      return;
    }
    if (metricsRef.current) setRefreshing(true);
    else setMetricsLoading(true);
    setMetricsError(null);
    setForbidden(false);
    try {
      const data = await dashboardService.getDashboard({ period: 'ALL' });
      setMetrics(data);
      setUpdatedAt(Date.now());
      writePersistentCache(user.id, HOME_METRICS_CACHE_RESOURCE, data);
    } catch (err) {
      if (isForbiddenError(err)) {
        // Access revoked server-side: seeded figures must not stand.
        setMetrics(null);
        setForbidden(true);
      } else if (!metricsRef.current) {
        setMetricsError('Dashboard data could not be loaded.');
      }
      // With seeded metrics, a failed refresh keeps them on screen
      // under their "Updated HH:MM" line — never a blank home.
    } finally {
      setMetricsLoading(false);
      setRefreshing(false);
      // STARTUP_CRITICAL = GET /api/dashboard — release Tier 2/3
      // waiters whether the KPI read succeeded or failed so they
      // cannot hang.
      markCriticalStartupSettled();
    }
  }, [user]);

  const loadQueue = useCallback(async () => {
    if (!user) {
      setQueueLoading(false);
      return;
    }
    if (!queueSeededRef.current) setQueueLoading(true);
    try {
      await waitForCriticalStartup();
      const [overdueRes, todayRes, upcomingRes, options] = await Promise.all([
        leadService.getFollowUpQueue({ bucket: 'overdue', limit: 50 }),
        leadService.getFollowUpQueue({ bucket: 'today', limit: 50 }),
        leadService.getFollowUpQueue({ bucket: 'upcoming', limit: 50 }),
        metadataService.getAllValues('FollowUpStatus'),
      ]);
      const next: HomeQueueCache = {
        overdueItems: overdueRes.items ?? [],
        todayItems: todayRes.items ?? [],
        upcomingItems: upcomingRes.items ?? [],
        overdueTotal: overdueRes.counts?.overdue ?? (overdueRes.items ?? []).length,
        todayTotal: todayRes.counts?.today ?? (todayRes.items ?? []).length,
        statusOptions: options ?? [],
      };
      setOverdueItems(next.overdueItems);
      setTodayItems(next.todayItems);
      setUpcomingItems(next.upcomingItems);
      setOverdueTotal(next.overdueTotal);
      setTodayTotal(next.todayTotal);
      setStatusOptions(next.statusOptions);
      queueSeededRef.current = true;
      writePersistentCache(user.id, HOME_QUEUE_CACHE_RESOURCE, next);
    } catch {
      if (!queueSeededRef.current) {
        setOverdueItems([]);
        setTodayItems([]);
        setUpcomingItems([]);
        setOverdueTotal(0);
        setTodayTotal(0);
        setStatusOptions([]);
      }
      // Seeded queue stays visible on a failed revalidation.
    } finally {
      setQueueLoading(false);
    }
  }, [user]);

  useEffect(() => {
    // Optimistic-shell first frame may render before the auth
    // snapshot hydrates (userId undefined at seed time): seed from
    // the persistent cache as soon as identity is known.
    if (userId && !metricsRef.current) {
      const metricsSeed = readPersistentCache<DashboardMetrics>(userId, HOME_METRICS_CACHE_RESOURCE);
      if (metricsSeed) {
        setMetrics(metricsSeed.data);
        setUpdatedAt(metricsSeed.fetchedAt);
        setMetricsLoading(false);
      }
    }
    if (userId && !queueSeededRef.current) {
      const queueSeed = readPersistentCache<HomeQueueCache>(userId, HOME_QUEUE_CACHE_RESOURCE);
      if (queueSeed) {
        setOverdueItems(queueSeed.data.overdueItems);
        setTodayItems(queueSeed.data.todayItems);
        setUpcomingItems(queueSeed.data.upcomingItems);
        setOverdueTotal(queueSeed.data.overdueTotal);
        setTodayTotal(queueSeed.data.todayTotal);
        setStatusOptions(queueSeed.data.statusOptions);
        queueSeededRef.current = true;
        setQueueLoading(false);
      }
    }
    void loadDashboardData();
  }, [loadDashboardData, reloadTick, userId]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue, reloadTick]);

  return {
    callerTeam,
    metrics,
    metricsLoading,
    metricsError,
    forbidden,
    queueLoading,
    overdueItems,
    todayItems,
    upcomingItems,
    overdueTotal,
    todayTotal,
    statusOptions,
    refreshing,
    updatedAt,
    refresh,
  };
}
