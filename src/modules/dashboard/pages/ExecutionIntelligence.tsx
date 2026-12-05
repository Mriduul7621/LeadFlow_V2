import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { useAuthStore } from '../../auth/store/authStore';
import { Lead } from '../../shared/types';
import { leadService } from '../../leads/services/leadService';
import { toast } from 'sonner';
import { EnterprisePageHeader } from '../../workspace/components/EnterprisePrimitives';
import { useEnterpriseDisplayRole } from '../../../layouts/enterpriseDisplayRole';
import { AgentPerformance } from '../components/AgentPerformance';
import { TeamPerformanceBoard } from '../components/TeamPerformanceBoard';
import { useCallerTeam } from '../../team/hooks/useCallerTeam';
import { getSelfPerson } from '../../team/services/teamOverviewService';
import { groupLeadsByTl, scopePeople, teamLeadsForRole } from '../../workspace/utils/teamWorkspaceData';
import { agentPerformanceKpis } from '../../workspace/utils/agentWorkspaceData';
import { money } from '../../workspace/utils/enterpriseData';

/**
 * ExecutionIntelligence — Team Performance / My Performance
 * (Team Lead / Manager / Admin workspace rebuild, 2026-11-20).
 * ------------------------------------------------------------------
 * ALL roles now render the performance layout (AgentPerformance,
 * Mahadi's KPI set) on scope-driven leads — the Agent's own
 * leads, the TL's team leads, the Manager's downline, the
 * Admin's org-wide leads minus admin-assigned ones. The old
 * Analytics layout (KPI drill-down popups, leads-over-time area
 * chart, stage pie, NCP-by-area bars, rates card, the hardcoded
 * Gulshan/Banani/Dhanmondi/Uttara/Mirpur area table) was REMOVED
 * with this rebuild — no role renders it anymore, and keeping
 * ~600 lines of unreachable code would rot. It is restorable
 * from git (the pre-rebuild file) if Mahadi ever asks for it
 * back. Reported in the PR.
 *
 * Manager TL grouping (Mahadi: every list page groups by Team
 * Lead first): below the performance layout, Managers see a
 * TL-grouped member breakdown table — one row per Team Lead
 * with their leads, response %, converted and collected
 * figures. The table is ALL-TIME (the period dropdown lives
 * inside AgentPerformance, so the table cannot follow it) and
 * says so plainly. TL/Admin keep the Agent layout as-is; their
 * member breakdown lives on Team Members.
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

export default function ExecutionIntelligence() {
  const { user } = useAuthStore();
  const { role } = useEnterpriseDisplayRole();
  const callerTeam = useCallerTeam();
  const [loading, setLoading] = useState(true);
  const [leads, setLeads] = useState<Lead[]>([]);

  const loadData = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const allLeads = await leadService.getLeads({
        employeeId: user.employeeId,
        role: user.role,
      });
      setLeads(allLeads);
    } catch (err) {
      toast.error('Execution intelligence retrieval failure');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const self = useMemo(
    () => (callerTeam.overview ? getSelfPerson(callerTeam.overview.people) : undefined),
    [callerTeam.overview],
  );
  const people = useMemo(() => callerTeam.overview?.people ?? [], [callerTeam.overview]);

  // Scope-driven leads (never widens): the Agent's list is
  // unchanged (server scope is own-only); TL/Manager/Admin
  // narrow via the Team Leads scope split.
  const scopedLeads = useMemo(() => {
    if (!self) return role === 'agent' ? leads : [];
    return teamLeadsForRole(leads, people, self, role);
  }, [leads, people, self, role]);

  // Role Redesign Batch 3 (T10): the Team Lead board's summary
  // tiles + Performance by member rows render from the scoped
  // roster (the same scopePeople the Team Members page uses).
  const roster = useMemo(
    () => (self ? scopePeople(people, self, role) : []),
    [people, self, role],
  );

  const title = role === 'agent' ? 'My Performance' : 'Team Performance';
  const scopeNote = role === 'agent'
    ? 'all figures are your own scoped leads'
    : role === 'teamLead'
      ? 'all figures are your team\u2019s scoped leads'
      : role === 'manager'
        ? 'all figures are your downline\u2019s scoped leads'
        : 'all figures are the organisation\u2019s scoped leads (admins excluded)';

  // Manager TL-grouped breakdown (all-time — see the header note).
  const tlGroups = useMemo(() => {
    if (role !== 'manager' || !self) return [];
    return groupLeadsByTl(scopedLeads, people, self).map(group => ({
      tl: group.tl,
      leads: group.leads,
      kpis: agentPerformanceKpis(group.leads),
    }));
  }, [role, scopedLeads, people, self]);

  // M10-11 (Batch 4): the Manager board's "NCP by area" bars —
  // collected NCP summed per lead area over the same scoped
  // leads, best area first. Areas with no collected NCP (or no
  // area recorded) never render a bar.
  const ncpByArea = useMemo(() => {
    if (role !== 'manager') return [];
    const byArea = new Map<string, number>();
    for (const lead of scopedLeads) {
      const area = String(lead.area || '').trim();
      const collected = Number(lead.collectedNCP || 0);
      if (!area || !(collected > 0)) continue;
      byArea.set(area, (byArea.get(area) || 0) + collected);
    }
    return [...byArea.entries()]
      .map(([area, collected]) => ({ area, collected }))
      .sort((a, b) => b.collected - a.collected || a.area.localeCompare(b.area))
      .slice(0, 5);
  }, [role, scopedLeads]);

  return (
    <div className="ep-page">
      {/* E12-1 (Batch 2): no BackButton — the board's My
          Performance screen has none. */}
      <EnterprisePageHeader
        path="/execution-intelligence"
        actions={(
          <button
            type="button"
            onClick={loadData}
            className="ep-btn"
            aria-label="Refresh analytics"
          >
            <RefreshCw className={cn('w-4 h-4', loading && 'animate-spin')} />
            Refresh
          </button>
        )}
      />

      {/* Role Redesign Batch 3 (T10): the Team Lead board's
          tiles + Performance by member, above the shared
          performance layout (board order). Batch 4 (M10-3):
          the Manager board carries the same two tiles; its
          per-person section is the TL card below. */}
      {role === 'teamLead' && (
        <TeamPerformanceBoard
          people={roster}
          leads={scopedLeads}
          loading={loading || callerTeam.loading}
        />
      )}
      {role === 'manager' && (
        <TeamPerformanceBoard
          people={roster}
          leads={scopedLeads}
          loading={loading || callerTeam.loading}
          showMemberRows={false}
        />
      )}

      <AgentPerformance leads={scopedLeads} loading={loading || callerTeam.loading} title={title} scopeNote={scopeNote} />

      {role === 'manager' && (
        <div className="ep-card ep-tablecard" style={{ marginTop: 18 }}>
          <div className="ep-tablehead">
            <div>
              <h3>Performance by team lead</h3>
              <div className="ep-muted">All time · all scoped leads · click a team lead to drill into their team</div>
            </div>
          </div>
          {/* M10-10 (Batch 4): the board's rows on phones —
              avatar, name, "{N} leads • {M} converted",
              "{pct}% converted". Desktop keeps the table below
              (Response + Collected Premium columns). */}
          <div className="ep-tl-rows">
            {tlGroups.length === 0 ? (
              <p className="ep-empty">No team leads in scope yet</p>
            ) : (
              <div className="ep-member-list">
                {tlGroups.map(group => (
                  <Link
                    key={group.tl.employeeId}
                    to={`/team?node=${encodeURIComponent(group.tl.employeeId)}`}
                    className="ep-member-row"
                    aria-label={`Open ${group.tl.name}'s team`}
                  >
                    <span className="ep-miniavatar" aria-hidden="true">{initialsOf(group.tl.name)}</span>
                    <span className="ep-member-copy">
                      <strong>{group.tl.name}</strong>
                      <small>{group.kpis.assigned} leads • {group.kpis.converted} converted</small>
                    </span>
                    <span className="ep-member-pct">
                      {group.kpis.convertedRate}%<small>converted</small>
                    </span>
                  </Link>
                ))}
              </div>
            )}
          </div>
          <div className="ep-tablewrap ep-tl-table">
            <table>
              <thead>
                <tr>
                  <th>Team Lead</th>
                  <th style={{ textAlign: 'center' }}>Leads</th>
                  <th style={{ textAlign: 'center' }}>Response</th>
                  <th style={{ textAlign: 'center' }}>Converted</th>
                  <th style={{ textAlign: 'center' }}>Collected Premium</th>
                </tr>
              </thead>
              <tbody>
                {tlGroups.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="ep-td-empty">No team leads in scope yet</td>
                  </tr>
                ) : (
                  tlGroups.map(group => (
                    <tr key={group.tl.employeeId}>
                      <td>
                        <Link to={`/team?node=${encodeURIComponent(group.tl.employeeId)}`} className="ep-viewall" style={{ fontSize: 13 }}>
                          <strong>{group.tl.name}</strong>
                        </Link>
                        <div className="ep-cellsub">{group.tl.employeeId}</div>
                      </td>
                      <td style={{ textAlign: 'center' }}>{group.kpis.assigned}</td>
                      <td style={{ textAlign: 'center' }}>{group.kpis.contactedRate}% ({group.kpis.contacted})</td>
                      <td style={{ textAlign: 'center' }}>{group.kpis.convertedRate}% ({group.kpis.converted})</td>
                      <td style={{ textAlign: 'center' }}><strong>{money(group.kpis.collectedPremium)}</strong></td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* M10-11 (Batch 4): the board's "NCP by area" bars. */}
      {role === 'manager' && ncpByArea.length > 0 && (
        <div className="ep-card" style={{ marginTop: 18 }}>
          <div className="ep-cardhead">
            <h3>NCP by area</h3>
          </div>
          <div className="ep-ncpbar">
            {ncpByArea.map((row, index) => (
              <div key={row.area} className="ep-ncpbar-row">
                <span className="ep-ncpbar-label">{row.area}</span>
                <span className="ep-ncpbar-track">
                  <span
                    className="ep-ncpbar-fill"
                    style={{
                      width: `${Math.max(4, Math.round((row.collected / ncpByArea[0].collected) * 100))}%`,
                      background: index === 0 ? '#978C21' : '#0359B3',
                    }}
                  />
                </span>
                <span className="ep-ncpbar-value">{money(row.collected)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
