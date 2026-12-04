/**
 * followUpLeague.ts — pure helpers for the leader follow-up
 * league table (Must Batch B, 2026-12-04, product review Must #3).
 * ------------------------------------------------------------------
 * Sorting + click-through link building for the per-agent control
 * table on the Team Overview home. Pure: no React, no fetching —
 * the component (FollowUpLeagueTable) owns rendering, the server
 * (FollowUpLeagueService) owns the counts.
 *
 * Click-through targets (existing surfaces only):
 *   agent name            → /leads?member=<empId>  (that agent's
 *                           leads, the LeadList member filter)
 *   Overdue cell          → /follow-up?bucket=overdue&assignee=<empId>
 *   Due today cell        → /follow-up?bucket=today&assignee=<empId>
 *   No next date cell     → /follow-up?bucket=noaction&assignee=<empId>
 *   Untouched / Converted → /leads?member=<empId>  (no Queue bucket
 *                           exists for these; the LeadList shows
 *                           them with the aging column)
 * The Queue page reads `assignee` (Must Batch B) and the server
 * already filters by it, so a cell's number equals the list it
 * opens.
 */

import type { FollowUpLeagueRow } from '../../team/services/followUpLeagueService';

export type LeagueSortKey =
  | 'name'
  | 'overdue'
  | 'dueToday'
  | 'noNextDate'
  | 'untouched7d'
  | 'convertedThisMonth';

export type LeagueSortDir = 'asc' | 'desc';

export interface LeagueSort {
  key: LeagueSortKey;
  dir: LeagueSortDir;
}

/** Default: worst overdue first — the leader's morning question. */
export const DEFAULT_LEAGUE_SORT: LeagueSort = { key: 'overdue', dir: 'desc' };

/** Header click: same key flips direction; a new key starts desc
 *  (name starts asc — alphabetical is the natural first read). */
export function nextLeagueSort(current: LeagueSort, key: LeagueSortKey): LeagueSort {
  if (current.key === key) {
    return { key, dir: current.dir === 'desc' ? 'asc' : 'desc' };
  }
  return { key, dir: key === 'name' ? 'asc' : 'desc' };
}

function compareRows(a: FollowUpLeagueRow, b: FollowUpLeagueRow, key: LeagueSortKey): number {
  if (key === 'name') return a.name.localeCompare(b.name);
  return a[key] - b[key];
}

/** Sorted copy (stable; ties fall back to name A→Z, then employee id). */
export function sortLeagueRows(rows: FollowUpLeagueRow[], sort: LeagueSort): FollowUpLeagueRow[] {
  const dirMul = sort.dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const primary = compareRows(a, b, sort.key) * dirMul;
    if (primary !== 0) return primary;
    const byName = a.name.localeCompare(b.name);
    if (byName !== 0) return byName;
    return String(a.employeeId).localeCompare(String(b.employeeId));
  });
}

/** The agent's leads in the LeadList (existing ?member= filter). */
export function leagueMemberUrl(employeeId: string): string {
  return `/leads?member=${encodeURIComponent(employeeId)}`;
}

/** The agent's leads in one Queue bucket (existing ?bucket= + assignee). */
export function leagueBucketUrl(
  bucket: 'overdue' | 'today' | 'noaction',
  employeeId: string,
): string {
  return `/follow-up?bucket=${bucket}&assignee=${encodeURIComponent(employeeId)}`;
}
