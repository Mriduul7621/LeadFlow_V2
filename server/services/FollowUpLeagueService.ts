/**
 * FollowUpLeagueService — per-agent follow-up control counts
 * (Must Batch B, 2026-12-04, product review Must #3).
 * ------------------------------------------------------------------
 * The leader follow-up league table answers the question the
 * percentage bars never could: "কার কাছে কয়টা overdue?" — one row
 * per agent with honest counts, names not percentages.
 *
 * Column definitions (each mirrors the surface the leader clicks
 * through to, so a cell's number always equals the list it opens):
 *   overdue      = non-terminal, not deleted, next_follow_up_at
 *                  before today's Dhaka start — the Queue
 *                  'overdue' bucket, and literally the shared
 *                  teamKpiDefinitions 'overdue' predicate.
 *   dueToday     = non-terminal + next_follow_up_at inside the
 *                  current Dhaka business day — the Queue 'today'
 *                  bucket. NOTE: deliberately NOT the KPI
 *                  'dueToday' predicate, which counts terminal
 *                  leads too (the overview card's definition);
 *                  a converted lead needs no follow-up, so the
 *                  league follows the Queue.
 *   noNextDate   = non-terminal + next_follow_up_at IS NULL — the
 *                  Batch A 'noaction' bucket ("No next action").
 *   untouched7d  = non-terminal + COALESCE(last_contacted_at,
 *                  created_at) older than 7 days — no recorded
 *                  contact in 7+ days (or ever, if created 7+
 *                  days ago). last_contacted_at is the app's
 *                  canonical contact stamp (LeadSlaService), and
 *                  the COALESCE is the same one Batch A's
 *                  noaction ordering uses. The 7-day cutoff is a
 *                  rolling instant computed in JS (the
 *                  teamKpiDefinitions 48h pattern), never a
 *                  session-timezone NOW().
 *   converted    = won-terminal leads whose CONVERSION date falls
 *                  in the current Dhaka calendar month, via the
 *                  existing fallback chain
 *                  (corporateConversionDateOf: converted_at →
 *                  first won status-history entry → updated_at →
 *                  created_at) — the same basis the Corporate
 *                  summary reports premium on.
 *
 * Scope: the caller supplies the people set (loadTeamOverviewForCaller
 * — the /team/overview scope, resolveCallerVisibility + UM-1 tree
 * floor); this service only counts. Counts are keyed by assignee
 * (users.id in DB mode, employeeId in demo mode — each mode's own
 * assignee identity), and the endpoint maps them onto the scoped
 * people, so nobody outside the caller's scope is ever named.
 *
 * DB mode: ONE aggregate round trip (GROUP BY assigned_to with
 * FILTER counts — no N+1) + one bounded fetch of won leads for
 * the conversion-date chain (status_history probed first — the
 * DZ-1 minimal-schema lesson). Demo mode mirrors the same maths
 * over the fallback store.
 */

import { getPool } from '../database/connection.js';
import { fallbackStore } from '../fallbackStore.js';
import {
  getDhakaBusinessDayBounds,
} from '../utils/businessTime.js';
import {
  corporateConversionDateOf,
  parseCorporatePeriod,
} from '../utils/corporateSummary.js';
import {
  getTerminalStatusInfo,
  getTerminalStatusInfoFallback,
} from './StageRulesService.js';
import {
  kpiLeadPredicate,
  probeNoActionSupport,
  type KpiPredicateContext,
} from './teamKpiDefinitions.js';
import { useDb, type CallerVisibilityResult } from '../routes/production/shared.js';

/** The untouched window: no recorded contact for 7+ days. */
export const UNTOUCHED_WINDOW_MS = 7 * 24 * 3600 * 1000;

/** ISO instant of (now − 7 days) — the untouched cutoff. */
export function untouchedCutoffIso(now: Date = new Date()): string {
  return new Date(now.getTime() - UNTOUCHED_WINDOW_MS).toISOString();
}

export interface LeagueCounts {
  overdue: number;
  dueToday: number;
  noNextDate: number;
  untouched7d: number;
  convertedThisMonth: number;
}

export const EMPTY_LEAGUE_COUNTS: LeagueCounts = {
  overdue: 0,
  dueToday: 0,
  noNextDate: 0,
  untouched7d: 0,
  convertedThisMonth: 0,
};

function toMs(value: unknown): number | null {
  if (value == null || value === '') return null;
  const t = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

/**
 * Per-assignee league counts for the caller's scope.
 *
 * Returns a Map keyed by the mode's assignee identity:
 *   DB mode   → users.id (leads.assigned_to), uppercased
 *   demo mode → employeeId (fallbackStore lead.assignedTo), uppercased
 * The endpoint maps rows onto the scoped people with the matching
 * key, so the two modes never mix id spaces.
 */
export async function computeLeagueCounts(
  visibility: CallerVisibilityResult,
  now: Date = new Date(),
): Promise<Map<string, LeagueCounts>> {
  return useDb()
    ? computeLeagueCountsDb(visibility, now)
    : computeLeagueCountsDemo(now);
}

async function computeLeagueCountsDb(
  visibility: CallerVisibilityResult,
  now: Date,
): Promise<Map<string, LeagueCounts>> {
  const pool = getPool();
  const bounds = getDhakaBusinessDayBounds(now);
  const terminalInfo = await getTerminalStatusInfo(pool);
  const support = await probeNoActionSupport(pool);

  const params: any[] = [];
  const pushParam = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };
  const predCtx: KpiPredicateContext = {
    pushParam,
    alias: 'leads',
    support,
    todayStartIso: bounds.todayStartIso,
    tomorrowStartIso: bounds.tomorrowStartIso,
    noActionCutoffIso: untouchedCutoffIso(now),
    terminalNames: terminalInfo.names,
    wonNames: terminalInfo.wonNames,
  };
  const notTerminal = (): string => {
    if (terminalInfo.names.length === 0) return 'TRUE';
    const placeholders = terminalInfo.names.map(s => pushParam(s));
    return `leads.current_status NOT IN (${placeholders.join(', ')})`;
  };

  // overdue reuses the ONE shared predicate (teamKpiDefinitions);
  // the other three are league-specific (see the module header).
  const overduePred = kpiLeadPredicate('overdue', predCtx);
  const dueTodayPred = `${notTerminal()} AND leads.next_follow_up_at >= ${pushParam(bounds.todayStartIso)} AND leads.next_follow_up_at < ${pushParam(bounds.tomorrowStartIso)}`;
  const noNextDatePred = `${notTerminal()} AND leads.next_follow_up_at IS NULL`;
  const untouchedPred = `${notTerminal()} AND COALESCE(leads.last_contacted_at, leads.created_at) < ${pushParam(untouchedCutoffIso(now))}`;

  const countsRes = await pool.query(
    `SELECT assigned_to,
            COUNT(*) FILTER (WHERE ${overduePred})::int AS overdue_count,
            COUNT(*) FILTER (WHERE ${dueTodayPred})::int AS due_today_count,
            COUNT(*) FILTER (WHERE ${noNextDatePred})::int AS no_next_date_count,
            COUNT(*) FILTER (WHERE ${untouchedPred})::int AS untouched_count
     FROM leads
     WHERE is_deleted = FALSE AND assigned_to IS NOT NULL
     GROUP BY assigned_to`,
    params,
  );

  const counts = new Map<string, LeagueCounts>();
  for (const row of countsRes.rows as any[]) {
    counts.set(String(row.assigned_to).toUpperCase(), {
      overdue: Number(row.overdue_count) || 0,
      dueToday: Number(row.due_today_count) || 0,
      noNextDate: Number(row.no_next_date_count) || 0,
      untouched7d: Number(row.untouched_count) || 0,
      convertedThisMonth: 0,
    });
  }

  // Converted (this month, by conversion date): the fallback chain
  // lives in JS (corporateConversionDateOf), so fetch the won leads'
  // date inputs — bounded by the caller's scope — and run the same
  // function the Corporate summary uses. status_history is probed
  // first (minimal schemas may lack the column; the chain then
  // falls back to updated_at → created_at, exactly as designed).
  const wonNames = terminalInfo.wonNames;
  if (wonNames.length > 0) {
    const period = parseCorporatePeriod({ period: 'THIS_MONTH' }, now);
    const wonParams: any[] = [wonNames];
    let scopeClause = '';
    if (!visibility.all) {
      wonParams.push(visibility.userIds);
      scopeClause = `AND l.assigned_to = ANY($${wonParams.length}::uuid[])`;
    }
    const historySelect = support.hasStatusHistory ? ', l.status_history' : '';
    const wonRes = await pool.query(
      `SELECT l.assigned_to, l.converted_at, l.updated_at, l.created_at,
              l.current_status${historySelect}
       FROM leads l
       WHERE l.is_deleted = FALSE
         AND l.assigned_to IS NOT NULL
         AND l.current_status = ANY($1::text[])
         ${scopeClause}`,
      wonParams,
    );
    for (const row of wonRes.rows as any[]) {
      const convDate = corporateConversionDateOf(row, wonNames);
      if (!convDate) continue;
      const t = convDate.getTime();
      if (t < period.start.getTime() || t >= period.end.getTime()) continue;
      const key = String(row.assigned_to).toUpperCase();
      const entry = counts.get(key) || { ...EMPTY_LEAGUE_COUNTS };
      entry.convertedThisMonth += 1;
      counts.set(key, entry);
    }
  }

  return counts;
}

function computeLeagueCountsDemo(now: Date): Map<string, LeagueCounts> {
  const bounds = getDhakaBusinessDayBounds(now);
  const todayStartMs = bounds.todayStart.getTime();
  const tomorrowStartMs = bounds.tomorrowStart.getTime();
  const untouchedCutoffMs = now.getTime() - UNTOUCHED_WINDOW_MS;
  const terminalInfo = getTerminalStatusInfoFallback();
  const terminalSet = new Set(terminalInfo.names.map(s => s.toLowerCase()));
  const wonSet = new Set(terminalInfo.wonNames.map(s => s.toLowerCase()));
  const period = parseCorporatePeriod({ period: 'THIS_MONTH' }, now);

  const counts = new Map<string, LeagueCounts>();
  for (const lead of (fallbackStore.leads as any[]) || []) {
    if (lead.is_deleted === true || lead.isDeleted === true) continue;
    const assignee = String(lead.assignedTo || '').trim().toUpperCase();
    if (!assignee) continue;
    const entry = counts.get(assignee) || { ...EMPTY_LEAGUE_COUNTS };
    const status = String(lead.currentStatus || '').toLowerCase();
    const isTerminal = terminalSet.has(status);
    const nfdMs = toMs(lead.nextFollowUpDate || lead.next_follow_up_at);
    if (!isTerminal) {
      if (nfdMs !== null && nfdMs < todayStartMs) entry.overdue += 1;
      if (nfdMs !== null && nfdMs >= todayStartMs && nfdMs < tomorrowStartMs) entry.dueToday += 1;
      if (nfdMs === null) entry.noNextDate += 1;
      const lastTouchMs = toMs(lead.lastFollowUpDate || lead.last_contacted_at)
        ?? toMs(lead.creationDate || lead.created_at);
      if (lastTouchMs !== null && lastTouchMs < untouchedCutoffMs) entry.untouched7d += 1;
    }
    if (wonSet.has(status)) {
      const convDate = corporateConversionDateOf(lead, terminalInfo.wonNames);
      if (convDate) {
        const t = convDate.getTime();
        if (t >= period.start.getTime() && t < period.end.getTime()) {
          entry.convertedThisMonth += 1;
        }
      }
    }
    counts.set(assignee, entry);
  }
  return counts;
}
