import { waitForCriticalStartup } from './startupPriority';
import { writePersistentCache } from './persistentCache';
import type { EnterpriseRole } from '../../../layouts/enterpriseRole';

/**
 * Idle prefetch (instant-load, Mahadi 2026-12-09).
 * ------------------------------------------------------------------
 * After the first dashboard settles, warm the bottom-nav route
 * chunks for the caller's role plus the two data payloads every
 * role reaches for first (lead list mirror + overdue queue), so
 * the first tap on a tab paints from cache instead of waiting on
 * a chunk download + API round-trip.
 *
 * Discipline (the 47.6s contention incident): nothing here runs
 * before `waitForCriticalStartup()` resolves, everything runs in
 * idle time, once per user per session, and every failure is
 * swallowed — prefetch must never surface an error or compete
 * with the page the user is actually looking at. Data Saver /
 * save-data connections skip prefetch entirely.
 */

const prefetchedFor = new Set<string>();

/** Bottom-nav chunk loaders per role (mirrors BOTTOM_NAV_TABS in
 *  layouts/enterpriseNav.ts; home itself is already loaded). */
const ROLE_CHUNK_LOADERS: Record<EnterpriseRole, Array<() => Promise<unknown>>> = {
  admin: [
    () => import('../../leads/pages/LeadList'),
    () => import('../../users/pages/UserManagement'),
    () => import('../../dashboard/pages/ExecutionIntelligence'),
  ],
  manager: [
    () => import('../../leads/pages/LeadList'),
    () => import('../../team/pages/TeamOverview'),
    () => import('../../dashboard/pages/ExecutionIntelligence'),
  ],
  teamLead: [
    () => import('../../leads/pages/LeadList'),
    () => import('../../leads/pages/FollowUpStrategy'),
    () => import('../../team/pages/TeamOverview'),
  ],
  agent: [
    () => import('../../leads/pages/LeadList'),
    () => import('../../workbench/pages/DailyWorkbench'),
    () => import('../../leads/pages/LeadGenerate'),
  ],
};

function idle(callback: () => void): void {
  const ric = (window as any).requestIdleCallback as
    | ((cb: () => void, opts?: { timeout: number }) => void)
    | undefined;
  if (typeof ric === 'function') ric(callback, { timeout: 4000 });
  else window.setTimeout(callback, 1200);
}

export function scheduleInstantPrefetch(userId: string, role: EnterpriseRole): void {
  if (!userId || prefetchedFor.has(userId)) return;
  if (typeof window === 'undefined') return;
  const connection = (navigator as any).connection;
  if (connection?.saveData) return;
  prefetchedFor.add(userId);

  void waitForCriticalStartup().then(() => {
    idle(() => {
      for (const load of ROLE_CHUNK_LOADERS[role] ?? []) {
        void load().catch(() => undefined);
      }
      // Warm the lead mirror (LeadList + Lead360 + home seed from
      // it) and the overdue queue cache (Queue tab seed). The
      // service itself loads lazily so it stays out of the entry
      // chunk until idle time.
      void import('../../leads/services/leadService')
        .then(({ leadService }) => {
          void leadService.getLeads().catch(() => undefined);
          void leadService
            .getFollowUpQueue({ bucket: 'overdue', limit: 100 })
            .then(result => writePersistentCache(userId, 'queue:overdue:team', result))
            .catch(() => undefined);
        })
        .catch(() => undefined);
    });
  });
}
