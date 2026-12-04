import { apiRequest } from '../../shared/api/http';

/**
 * followUpLeagueService.ts — client data path for
 * GET /api/team/follow-up-league (Must Batch B, 2026-12-04).
 * ------------------------------------------------------------------
 * One row per person in the caller's scoped team-overview set with
 * per-agent follow-up control counts. The server applies the same
 * visibility scope as GET /api/team/overview, so nothing here can
 * widen what a caller sees. Deliberately NOT session-cached: the
 * league is a morning-control surface and its counts must be
 * fresh on every home load (the overview roster it joins onto is
 * cached; the counts are not).
 */

export interface FollowUpLeagueRow {
  userId: string;
  employeeId: string;
  name: string;
  designation: string | null;
  roleName: string | null;
  tier: 'manager' | 'teamLead' | 'teamMember';
  isSelf: boolean;
  overdue: number;
  dueToday: number;
  noNextDate: number;
  untouched7d: number;
  convertedThisMonth: number;
}

export interface FollowUpLeagueResponse {
  success: boolean;
  scope: string;
  rows: FollowUpLeagueRow[];
}

export async function loadFollowUpLeague(): Promise<FollowUpLeagueResponse> {
  const res = await apiRequest<FollowUpLeagueResponse>('/api/team/follow-up-league');
  return {
    success: Boolean(res?.success),
    scope: typeof res?.scope === 'string' ? res.scope : '',
    rows: Array.isArray(res?.rows) ? res.rows : [],
  };
}
