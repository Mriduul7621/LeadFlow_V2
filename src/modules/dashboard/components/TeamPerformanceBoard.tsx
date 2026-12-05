import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { Lead } from '../../shared/types';
import type { TeamOverviewPerson } from '../../team/services/teamOverviewService';
import { memberCompletions } from '../../workspace/utils/teamWorkspaceData';
import { agentPerformanceKpis } from '../../workspace/utils/agentWorkspaceData';

/**
 * TeamPerformanceBoard — the Team Lead board's Team Performance
 * additions (Role Redesign Batch 3, audit T10-3/T10-10).
 * ------------------------------------------------------------------
 * Rendered by ExecutionIntelligence for the teamLead role only,
 * above the shared AgentPerformance layout (Mahadi's KPI set
 * stays — board look, live behaviour):
 *
 *   - Two of the board's three summary tiles: Follow-up
 *     completion (the SAME definition as memberCompletions —
 *     completed-today / (completed + due-today + overdue),
 *     summed over the team) and Members need support (members
 *     with an overdue follow-up, the memberStatus rule). The
 *     board's third tile, Conversion rate, is already on the
 *     page as the Converted ratio card — one place per figure.
 *   - "Performance by member" rows: avatar, name,
 *     "{N} leads • {M} converted", "{pct}% converted" — from
 *     the same scoped leads the page already loaded, best
 *     conversion first. Rows open the member detail.
 *
 * The board's "Follow-up completion" This week / Last week bars
 * (T10-11) are NOT built: the live completion definition is
 * today-based and no weekly due-date history exists to compute
 * an honest weekly rate from.
 */

function initialsOf(name: string): string {
  return String(name || '?')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(part => part[0])
    .join('')
    .toUpperCase() || '?';
}

export function TeamPerformanceBoard(props: {
  people: TeamOverviewPerson[];
  leads: Lead[];
  loading: boolean;
  /**
   * Batch 4 (M10-3): the Manager board carries the same two
   * summary tiles, but its per-person section is "Performance
   * by team lead" (rendered by ExecutionIntelligence from the
   * TL groups) — so the Manager renders tiles only.
   */
  showMemberRows?: boolean;
}) {
  const { people, leads, loading, showMemberRows = true } = props;

  const completions = useMemo(
    () => memberCompletions(people, leads),
    [people, leads],
  );

  const teamCompletion = useMemo(() => {
    let completed = 0;
    let denominator = 0;
    for (const entry of completions.values()) {
      completed += entry.completed;
      denominator += entry.completed + entry.dueToday + entry.overdue;
    }
    return denominator === 0 ? null : Math.round((completed / denominator) * 100);
  }, [completions]);

  const members = useMemo(
    () => people.filter(person => !person.isSelf),
    [people],
  );

  const needSupport = useMemo(
    () => members.filter(person => person.overdue > 0).length,
    [members],
  );

  const rows = useMemo(() => {
    const byMember = members.map(person => {
      const memberId = String(person.employeeId).toUpperCase();
      const mine = leads.filter(lead => String(lead.assignedTo || '').toUpperCase() === memberId);
      const kpis = agentPerformanceKpis(mine);
      return { person, assigned: kpis.assigned, converted: kpis.converted, rate: kpis.convertedRate };
    });
    byMember.sort((a, b) =>
      b.rate - a.rate
      || b.assigned - a.assigned
      || a.person.name.localeCompare(b.person.name));
    return byMember;
  }, [members, leads]);

  if (loading) return null;

  return (
    <>
      {/* T10-3 (Batch 3): the board's summary tiles that are not
          already on the page (Conversion rate = the Converted
          ratio card below). */}
      <div className="ep-stat-tiles ep-stat-tiles--two" style={{ marginBottom: 18 }}>
        <div className="ep-stat-tile">
          <div className="ep-stat-value">{teamCompletion === null ? '—' : `${teamCompletion}%`}</div>
          <div className="ep-stat-label">Follow-up completion</div>
        </div>
        <div className="ep-stat-tile">
          <div className="ep-stat-value">{needSupport}</div>
          <div className="ep-stat-label">Members need support</div>
        </div>
      </div>

      {/* T10-10 (Batch 3): "Performance by member" rows. */}
      {showMemberRows && (
      <div className="ep-card" style={{ marginBottom: 18 }}>
        <div className="ep-cardhead">
          <h3>Performance by member</h3>
        </div>
        {rows.length === 0 ? (
          <p className="ep-empty">No team members in scope yet.</p>
        ) : (
          <div className="ep-member-list">
            {rows.map(row => (
              <Link
                key={row.person.userId}
                to={`/team?member=${encodeURIComponent(row.person.employeeId)}`}
                className="ep-member-row"
                aria-label={`Open ${row.person.name}'s detail`}
              >
                <span className="ep-miniavatar" aria-hidden="true">{initialsOf(row.person.name)}</span>
                <span className="ep-member-copy">
                  <strong>{row.person.name}</strong>
                  <small>{row.assigned} leads • {row.converted} converted</small>
                </span>
                <span className="ep-member-pct">
                  {row.rate}%<small>converted</small>
                </span>
              </Link>
            ))}
          </div>
        )}
      </div>
      )}
    </>
  );
}
