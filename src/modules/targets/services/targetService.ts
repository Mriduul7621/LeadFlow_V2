import { apiRequest } from '../../shared/api/http';

/**
 * targetService.ts — client data path for the Targets API
 * (Phase 3 Targets, 2026-12-06).
 * ------------------------------------------------------------------
 *   GET  /api/targets/my?period=YYYY-MM    — own target + progress
 *   GET  /api/targets/team?period=YYYY-MM  — scoped rollup rows
 *   POST /api/targets                      — set one person's
 *                                            target (Manager/Admin;
 *                                            the server is the gate)
 *
 * The server applies the same visibility scope as the team
 * overview, so nothing here can widen what a caller sees.
 * Deliberately NOT session-cached: progress must be fresh on
 * every home load.
 */

export interface MyTargetResponse {
  success: boolean;
  period: string;
  label: string;
  /** ৳ target for the month, or null when none is set. */
  target: number | null;
  /** ৳ premium from this month's conversions (live). */
  achieved: number;
  converted: number;
  /** achieved/target %, one decimal; null when no target. */
  pct: number | null;
}

export interface TeamTargetRow {
  userId: string;
  employeeId: string;
  name: string;
  designation: string | null;
  roleName: string | null;
  tier: 'manager' | 'teamLead' | 'teamMember';
  isSelf: boolean;
  target: number | null;
  achieved: number;
  converted: number;
  pct: number | null;
}

export interface TeamTargetsResponse {
  success: boolean;
  scope: string;
  period: string;
  label: string;
  /** Server-computed: may this caller set targets? */
  canSet: boolean;
  totals: {
    target: number;
    achieved: number;
    converted: number;
    pct: number | null;
  };
  rows: TeamTargetRow[];
}

export async function loadMyTarget(period?: string): Promise<MyTargetResponse> {
  const qs = period ? `?period=${encodeURIComponent(period)}` : '';
  const res = await apiRequest<MyTargetResponse>(`/api/targets/my${qs}`);
  return {
    success: Boolean(res?.success),
    period: typeof res?.period === 'string' ? res.period : '',
    label: typeof res?.label === 'string' ? res.label : '',
    target: typeof res?.target === 'number' ? res.target : null,
    achieved: typeof res?.achieved === 'number' ? res.achieved : 0,
    converted: typeof res?.converted === 'number' ? res.converted : 0,
    pct: typeof res?.pct === 'number' ? res.pct : null,
  };
}

export async function loadTeamTargets(period?: string): Promise<TeamTargetsResponse> {
  const qs = period ? `?period=${encodeURIComponent(period)}` : '';
  const res = await apiRequest<TeamTargetsResponse>(`/api/targets/team${qs}`);
  return {
    success: Boolean(res?.success),
    scope: typeof res?.scope === 'string' ? res.scope : '',
    period: typeof res?.period === 'string' ? res.period : '',
    label: typeof res?.label === 'string' ? res.label : '',
    canSet: Boolean(res?.canSet),
    totals: {
      target: typeof res?.totals?.target === 'number' ? res.totals.target : 0,
      achieved: typeof res?.totals?.achieved === 'number' ? res.totals.achieved : 0,
      converted: typeof res?.totals?.converted === 'number' ? res.totals.converted : 0,
      pct: typeof res?.totals?.pct === 'number' ? res.totals.pct : null,
    },
    rows: Array.isArray(res?.rows) ? res.rows : [],
  };
}

export async function setTarget(
  employeeId: string,
  period: string,
  amount: number,
): Promise<{ success: boolean; target?: { employeeId: string; period: string; target: number } }> {
  return apiRequest('/api/targets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ employeeId, period, amount }),
  });
}
