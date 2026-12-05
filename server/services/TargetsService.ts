/**
 * TargetsService — monthly per-person premium targets
 * (Phase 3 Targets, Mahadi 2026-11-21; build ordered 2026-12-06).
 * ------------------------------------------------------------------
 * A target is ONE stored row per (person, Dhaka calendar month):
 * the ৳ premium that person is expected to collect that month
 * (migration 068, lead_targets). Everything else is computed
 * live, never stored:
 *
 *   achieved = Σ collectedNCP over the person's leads whose
 *              CONVERSION date falls inside the month — the same
 *              basis the Corporate summary reports premium on
 *              (corporateConversionDateOf: converted_at → first
 *              won status-history entry → updated_at → created_at;
 *              premium from the lead's collectedNCP, which lives
 *              in custom_fields in DB mode — see mapLeadRow's
 *              spread). The won-leads fetch mirrors
 *              FollowUpLeagueService's converted-this-month arm
 *              (scope-bounded, status_history probed first), so a
 *              target's achieved number always agrees with the
 *              league's converted count for the same month.
 *
 *   converted = the count of those same leads.
 *   pct       = achieved / target × 100, one decimal; null when
 *               no target is set (never a fabricated 0%).
 *
 * Who may SET a target is enforced in targets.routes.ts (Manager
 * scope or Admin, DB-fresh, fail closed) — this service only
 * reads/writes rows and computes progress. Scope for reads comes
 * from the caller (loadTeamOverviewForCaller's people set in the
 * routes), exactly like the league.
 *
 * Keys: achieved counts are keyed by the mode's assignee identity
 * (DB: users.id uppercased; demo: employeeId uppercased — the
 * FollowUpLeagueService keying). Target rows are keyed by
 * users.id in BOTH modes (fallback users carry ids too).
 */

import { getPool } from '../database/connection.js';
import { createId, fallbackStore } from '../fallbackStore.js';
import {
  dhakaStartUtc,
  dhakaYmd,
} from '../utils/businessTime.js';
import {
  corporateConversionDateOf,
} from '../utils/corporateSummary.js';
import {
  getTerminalStatusInfo,
  getTerminalStatusInfoFallback,
} from './StageRulesService.js';
import { probeNoActionSupport } from './teamKpiDefinitions.js';
import { useDb, type CallerVisibilityResult } from '../routes/production/shared.js';

/* ====================================================================
   Periods (Asia/Dhaka calendar months)
==================================================================== */

const PERIOD_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;

export interface TargetPeriod {
  /** 'YYYY-MM' — the stored period key. */
  period: string;
  /** 'January 2026' — display label. */
  label: string;
  /** Inclusive start instant (Dhaka month start, as UTC). */
  start: Date;
  /** Exclusive end instant (next Dhaka month start, as UTC). */
  end: Date;
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** 'YYYY-MM' for the Dhaka calendar month containing `now`. */
export function currentTargetPeriod(now: Date = new Date()): string {
  const { y, m } = dhakaYmd(now);
  return `${y}-${String(m).padStart(2, '0')}`;
}

export function targetPeriodLabel(period: string): string {
  const match = PERIOD_RE.exec(String(period || '').trim());
  if (!match) return String(period || '');
  return `${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}`;
}

/**
 * Parse a period query value. Absent/empty → the current Dhaka
 * month. A present-but-malformed value returns null so the route
 * can answer 400 instead of silently serving the wrong month.
 */
export function parseTargetPeriod(raw: unknown, now: Date = new Date()): TargetPeriod | null {
  const text = String(raw ?? '').trim();
  const period = text === '' ? currentTargetPeriod(now) : text;
  const match = PERIOD_RE.exec(period);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const next = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
  return {
    period,
    label: targetPeriodLabel(period),
    start: dhakaStartUtc(y, m, 1),
    end: dhakaStartUtc(next.y, next.m, 1),
  };
}

/** Progress percent, one decimal; null when no target is set. */
export function targetProgressPct(achieved: number, target: number | null): number | null {
  if (target === null || !(target > 0)) return null;
  return Math.round((achieved / target) * 1000) / 10;
}

/* ====================================================================
   Achieved premium (live computation)
==================================================================== */

export interface AchievedCounts {
  converted: number;
  premium: number;
}

export const EMPTY_ACHIEVED: AchievedCounts = { converted: 0, premium: 0 };

function numOr0(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** collectedNCP off a raw DB row (custom_fields JSONB) or a demo lead. */
function premiumOf(row: any): number {
  const cf = row?.custom_fields ?? row?.customFields;
  const fields = typeof cf === 'string'
    ? (() => { try { return JSON.parse(cf); } catch { return {}; } })()
    : (cf && typeof cf === 'object' ? cf : {});
  return numOr0(row?.collectedNCP ?? fields?.collectedNCP);
}

/**
 * Per-assignee achieved counts for one period, scope-bounded by
 * the caller's visibility (DB mode). Keyed like the league:
 * DB → users.id uppercased; demo → employeeId uppercased.
 */
export async function computeAchievedByAssignee(
  visibility: CallerVisibilityResult,
  period: TargetPeriod,
): Promise<Map<string, AchievedCounts>> {
  return useDb()
    ? computeAchievedDb(visibility, period)
    : computeAchievedDemo(period);
}

async function computeAchievedDb(
  visibility: CallerVisibilityResult,
  period: TargetPeriod,
): Promise<Map<string, AchievedCounts>> {
  const counts = new Map<string, AchievedCounts>();
  const pool = getPool();
  const terminalInfo = await getTerminalStatusInfo(pool);
  const wonNames = terminalInfo.wonNames;
  if (wonNames.length === 0) return counts;
  const support = await probeNoActionSupport(pool);

  const params: any[] = [wonNames];
  let scopeClause = '';
  if (!visibility.all) {
    params.push(visibility.userIds);
    scopeClause = `AND l.assigned_to = ANY($${params.length}::uuid[])`;
  }
  const historySelect = support.hasStatusHistory ? ', l.status_history' : '';
  const res = await pool.query(
    `SELECT l.assigned_to, l.converted_at, l.updated_at, l.created_at,
            l.current_status, l.custom_fields${historySelect}
     FROM leads l
     WHERE l.is_deleted = FALSE
       AND l.assigned_to IS NOT NULL
       AND l.current_status = ANY($1::text[])
       ${scopeClause}`,
    params,
  );
  for (const row of res.rows as any[]) {
    const convDate = corporateConversionDateOf(row, wonNames);
    if (!convDate) continue;
    const t = convDate.getTime();
    if (t < period.start.getTime() || t >= period.end.getTime()) continue;
    const key = String(row.assigned_to).toUpperCase();
    const entry = counts.get(key) || { ...EMPTY_ACHIEVED };
    entry.converted += 1;
    entry.premium += premiumOf(row);
    counts.set(key, entry);
  }
  return counts;
}

function computeAchievedDemo(period: TargetPeriod): Map<string, AchievedCounts> {
  const counts = new Map<string, AchievedCounts>();
  const terminalInfo = getTerminalStatusInfoFallback();
  const wonSet = new Set(terminalInfo.wonNames.map(s => s.toLowerCase()));
  for (const lead of (fallbackStore.leads as any[]) || []) {
    if (lead.is_deleted === true || lead.isDeleted === true) continue;
    const assignee = String(lead.assignedTo || '').trim().toUpperCase();
    if (!assignee) continue;
    if (!wonSet.has(String(lead.currentStatus || '').toLowerCase())) continue;
    const convDate = corporateConversionDateOf(lead, terminalInfo.wonNames);
    if (!convDate) continue;
    const t = convDate.getTime();
    if (t < period.start.getTime() || t >= period.end.getTime()) continue;
    const entry = counts.get(assignee) || { ...EMPTY_ACHIEVED };
    entry.converted += 1;
    entry.premium += premiumOf(lead);
    counts.set(assignee, entry);
  }
  return counts;
}

/* ====================================================================
   Target rows (migration 068 / demo mirror)
==================================================================== */

export interface TargetRow {
  id: string;
  userId: string;
  period: string;
  targetAmount: number;
  setBy: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

function mapTargetRow(row: any): TargetRow {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    period: String(row.period),
    targetAmount: numOr0(row.target_amount),
    setBy: row.set_by ? String(row.set_by) : null,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null,
    updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : null,
  };
}

export async function getTarget(userId: string, period: string): Promise<TargetRow | null> {
  if (!useDb()) {
    const row = (fallbackStore.targets as any[]).find(
      t => String(t.userId) === String(userId) && String(t.period) === period,
    );
    return row ? { ...row } : null;
  }
  const res = await getPool().query(
    `SELECT id, user_id, period, target_amount, set_by, created_at, updated_at
     FROM lead_targets WHERE user_id = $1 AND period = $2 LIMIT 1`,
    [userId, period],
  );
  return res.rows[0] ? mapTargetRow(res.rows[0]) : null;
}

/** Targets for a set of people in one period (empty set → []). */
export async function listTargetsForPeriod(userIds: string[], period: string): Promise<TargetRow[]> {
  if (userIds.length === 0) return [];
  if (!useDb()) {
    const wanted = new Set(userIds.map(String));
    return (fallbackStore.targets as any[])
      .filter(t => wanted.has(String(t.userId)) && String(t.period) === period)
      .map(t => ({ ...t }));
  }
  const res = await getPool().query(
    `SELECT id, user_id, period, target_amount, set_by, created_at, updated_at
     FROM lead_targets WHERE period = $1 AND user_id = ANY($2::uuid[])`,
    [period, userIds],
  );
  return (res.rows as any[]).map(mapTargetRow);
}

/**
 * Insert or update one person's target for a period. `exec` is the
 * pool or a transaction client in DB mode (the route passes its
 * tx client so the target write and its notification commit
 * together); demo mode ignores it and writes the fallback store.
 * Returns the stored row.
 */
export async function upsertTarget(
  exec: { query: Function } | null,
  input: { userId: string; period: string; targetAmount: number; setBy: string | null },
): Promise<TargetRow> {
  if (!useDb()) {
    const nowIso = new Date().toISOString();
    const existing = (fallbackStore.targets as any[]).find(
      t => String(t.userId) === String(input.userId) && String(t.period) === input.period,
    );
    if (existing) {
      existing.targetAmount = input.targetAmount;
      existing.setBy = input.setBy;
      existing.updatedAt = nowIso;
      return { ...existing };
    }
    const row: TargetRow = {
      id: createId('target'),
      userId: String(input.userId),
      period: input.period,
      targetAmount: input.targetAmount,
      setBy: input.setBy,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    (fallbackStore.targets as any[]).push(row);
    return { ...row };
  }
  const runner = exec || getPool();
  const res = await runner.query(
    `INSERT INTO lead_targets (user_id, period, target_amount, set_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, period) DO UPDATE
       SET target_amount = EXCLUDED.target_amount,
           set_by = EXCLUDED.set_by,
           updated_at = NOW()
     RETURNING id, user_id, period, target_amount, set_by, created_at, updated_at`,
    [input.userId, input.period, input.targetAmount, input.setBy],
  );
  return mapTargetRow(res.rows[0]);
}
