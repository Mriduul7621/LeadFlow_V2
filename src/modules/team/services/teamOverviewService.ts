import { apiRequest } from '../../shared/api/http';
import {
  invalidateSessionCache,
  readSessionCache,
  writeSessionCache,
} from '../../shared/api/sessionCache';
import {
  readPersistentCache,
  writePersistentCache,
} from '../../shared/api/persistentCache';

/**
 * teamOverviewService.ts
 * ------------------------------------------------------------------
 * The ONE client data path for GET /api/team/overview. The My Team
 * page, the landing decision (HomeLanding) and the TL+ team home all
 * read the same scoped payload through here — the server applies the
 * caller's existing visibility (resolveCallerVisibility, UM-1 tree
 * floor included), so nothing here can widen what a caller sees.
 *
 * The payload is cached in the in-memory session cache, keyed by
 * user (same lifetime rules as the roles cache: cold load / logout
 * refetch; a force reload after the user asks for one). Concurrent
 * callers share one in-flight request.
 *
 * Instant-load (Mahadi 2026-12-09): every server-confirmed payload
 * also writes through to the identity-keyed persistent cache, so a
 * cold open seeds the shell/home/lead-list scope instantly from the
 * last overview while the first load of the session revalidates in
 * the background. The seed only paints; scope decisions that gate
 * data still settle on the revalidated payload, and the server
 * enforces visibility on every call regardless.
 */

export interface TeamOverviewPerson {
  userId: string;
  employeeId: string;
  name: string;
  designation: string | null;
  roleName: string | null;
  department: string | null;
  managerEmployeeId: string | null;
  managerName: string | null;
  tier: 'manager' | 'teamLead' | 'teamMember';
  directReports: number;
  openLeads: number;
  convertedLeads: number;
  dueToday: number;
  overdue: number;
  totalLeads: number;
  todayLeads: number;
  noActionLeads: number;
  isSelf: boolean;
}

export interface TeamOverviewResponse {
  success: boolean;
  scope: string;
  people: TeamOverviewPerson[];
}

export function teamOverviewKey(userId: string): string {
  return `teamOverview:${userId}`;
}

/** Persistent-cache resource name for the overview payload. */
export const TEAM_OVERVIEW_CACHE_RESOURCE = 'team-overview';

/**
 * The cached overview for this user, or null when not loaded yet.
 * Session cache first; the persistent (cross-reload) cache seeds a
 * cold open so scope-dependent surfaces paint instantly.
 */
export function readCachedTeamOverview(userId: string): TeamOverviewResponse | null {
  const session = readSessionCache<TeamOverviewResponse>(teamOverviewKey(userId))?.value;
  if (session) return session;
  return readPersistentCache<TeamOverviewResponse>(userId, TEAM_OVERVIEW_CACHE_RESOURCE)?.data ?? null;
}

/** Drop the cached overview (e.g. after a roster-affecting change). */
export function invalidateTeamOverview(userId: string): void {
  invalidateSessionCache(teamOverviewKey(userId));
}

const inflight = new Map<string, Promise<TeamOverviewResponse>>();

/**
 * Load the caller's team overview: session cache first, one shared
 * network request otherwise. `force` bypasses (and refreshes) the
 * cache — the Refresh buttons use it.
 */
export function loadTeamOverview(
  userId: string,
  options: { force?: boolean } = {}
): Promise<TeamOverviewResponse> {
  if (!options.force) {
    // Only a SESSION-confirmed payload skips the network. A
    // persistent-cache seed paints instantly (readCachedTeamOverview)
    // but the first load of the session still revalidates behind it.
    const sessionCached = readSessionCache<TeamOverviewResponse>(teamOverviewKey(userId))?.value;
    if (sessionCached) return Promise.resolve(sessionCached);
    const pending = inflight.get(userId);
    if (pending) return pending;
  }
  const request = apiRequest<TeamOverviewResponse>('/api/team/overview')
    .then(res => {
      const normalized: TeamOverviewResponse = {
        success: Boolean(res?.success),
        scope: typeof res?.scope === 'string' ? res.scope : '',
        people: Array.isArray(res?.people) ? res.people : [],
      };
      writeSessionCache(teamOverviewKey(userId), normalized);
      writePersistentCache(userId, TEAM_OVERVIEW_CACHE_RESOURCE, normalized);
      return normalized;
    })
    .finally(() => {
      if (inflight.get(userId) === request) inflight.delete(userId);
    });
  inflight.set(userId, request);
  return request;
}

/** The caller's own row in the overview (undefined before load / when absent). */
export function getSelfPerson(
  people: TeamOverviewPerson[] | null | undefined
): TeamOverviewPerson | undefined {
  return people?.find(p => p.isSelf);
}

/**
 * The UM-1 team-lead fact: the caller HAS a team when at least one
 * person reports to them. Derived from the tree (the overview's own
 * `directReports` on the caller's row) — never from a role label.
 * This is the raw tree fact only; the LANDING decision and the
 * Team/My-work switch use callerSeesTeam below (KPI drill-down,
 * 2026-11-13), which also counts callers who can SEE a team without
 * anyone reporting to them (admin / CEO / administration roles).
 */
export function callerHasTeam(people: TeamOverviewPerson[] | null | undefined): boolean {
  const self = getSelfPerson(people);
  return Boolean(self && self.directReports > 0);
}

/**
 * The caller's full downline from the scoped overview people list —
 * every descendant in the reporting tree (direct reports, their
 * reports, and so on), the caller themself excluded. Walks the
 * `managerEmployeeId` links out from the caller, cycle-guarded, and
 * matches employee ids case-insensitively. The overview carries the
 * caller's VISIBLE set, which for a FullTeam caller is the whole
 * department — the walk is what makes this exactly the downline.
 * The reassign target picker runs on this (2026-11-19, Mahadi: a
 * team lead reassigns to anyone in the full downline, A → B and
 * grand-reports included).
 */
export function downlineOf(
  people: TeamOverviewPerson[] | null | undefined,
  selfEmployeeId: string | null | undefined
): TeamOverviewPerson[] {
  if (!people || !selfEmployeeId) return [];
  const self = String(selfEmployeeId).toUpperCase();
  const byManager = new Map<string, TeamOverviewPerson[]>();
  for (const person of people) {
    const manager = String(person.managerEmployeeId || '').toUpperCase();
    if (!manager) continue;
    const list = byManager.get(manager) ?? [];
    list.push(person);
    byManager.set(manager, list);
  }
  const result: TeamOverviewPerson[] = [];
  const visited = new Set<string>([self]);
  const queue: string[] = [self];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const report of byManager.get(current) ?? []) {
      const key = String(report.employeeId).toUpperCase();
      if (visited.has(key)) continue;
      visited.add(key);
      queue.push(key);
      result.push(report);
    }
  }
  return result;
}

/**
 * The "sees a team" fact the TL+ landing decision runs on
 * (owner-approved 2026-11-13): the caller gets the team-first home
 * whenever they can see MORE than just themself — the scoped
 * overview's `scope` is not 'Own' ('Organization' or 'Team') — OR
 * they have at least one direct report. The scope arm is what puts
 * admin / CEO / administration roles on the team home: ADMIN and
 * SUPERADMIN resolve to Organization scope, and CEO/BH likewise,
 * even with no reports in the tree. A leaf member (scope 'Own', no
 * reports) still gets the member landing. An empty scope (a payload
 * that never loaded properly) falls back to the tree fact alone,
 * never to a guessed team view.
 */
export function callerSeesTeam(overview: TeamOverviewResponse | null | undefined): boolean {
  if (!overview) return false;
  const scope = overview.scope || '';
  if (scope !== '' && scope !== 'Own') return true;
  return callerHasTeam(overview.people);
}

export interface TeamTotals {
  open: number;
  dueToday: number;
  overdue: number;
  converted: number;
  totalLeads: number;
  todayCollection: number;
  noAction: number;
}

/** Whole-team totals — the same sums the My Team page header shows. */
export function summarizeTeamTotals(people: TeamOverviewPerson[]): TeamTotals {
  return people.reduce<TeamTotals>(
    (acc, p) => ({
      open: acc.open + p.openLeads,
      dueToday: acc.dueToday + p.dueToday,
      overdue: acc.overdue + p.overdue,
      converted: acc.converted + p.convertedLeads,
      totalLeads: acc.totalLeads + p.totalLeads,
      todayCollection: acc.todayCollection + p.todayLeads,
      noAction: acc.noAction + p.noActionLeads,
    }),
    { open: 0, dueToday: 0, overdue: 0, converted: 0, totalLeads: 0, todayCollection: 0, noAction: 0 }
  );
}
