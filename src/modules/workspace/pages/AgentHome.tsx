import { useMemo, useState, type FC } from 'react';
import { Link } from 'react-router-dom';
import { useEnterpriseHomeData } from '../hooks/useEnterpriseHomeData';
import { useAgentHomeLeads } from '../hooks/useAgentHomeLeads';
import { useAuthStore } from '../../auth/store/authStore';
import { usePermissions } from '../../shared/hooks/usePermissions';
import { getSelfPerson } from '../../team/services/teamOverviewService';
import { kpiDrilldownUrl } from '../../team/utils/kpiDrilldown';
import { EnterpriseErrorPanel } from '../components/EnterpriseErrorPanel';
import NoAccessYet from '../../shared/components/NoAccessYet';
import { formatDhakaShort, formatDhakaTime } from '../utils/enterpriseData';
import {
  activityBuckets,
  dhakaHour,
  firstNameOf,
  greetingForDhakaHour,
  pipelineSegments,
  recentOwnLeads,
  topPriorityFollowUps,
  type ActivityRange,
} from '../utils/agentWorkspaceData';
import { getLeadStatusColorClasses } from '../../workflow/utils/leadStatusMeta';
import { HomeSkeleton, KpiCard, OverviewHeading } from '../components/EnterprisePrimitives';
import { CacheFreshness } from '../../shared/components/CacheFreshness';
import { HomeQuickActions } from '../components/HomeQuickActions';
import { TargetProgressCard } from '../../targets/components/TargetProgressCard';
import type { FollowUpQueueItem } from '../../leads/services/leadService';

/**
 * AgentHome — the Agent workspace overview (Agent workspace
 * rebuild, 2026-11-20, Mahadi's demo screenshots).
 * ------------------------------------------------------------------
 * The demo's "My Work" home, rebuilt on real LeadFlow data. The H1
 * is the time-based greeting ("Good morning, {firstName}"); "My
 * Work" survives as the sidebar label and breadcrumb. The four
 * KPI cards are the demo's set with Mahadi's substitution: the
 * demo's "Target progress" has no real source (no targets model),
 * so Converted stands in, as he said ("Target er replace e amra
 * chaile converted dibo"). The demo's "+x% vs last week" deltas
 * have no real source either, so the cards carry plain factual
 * sublines instead — never a fabricated trend.
 *
 *   Assigned leads -> the caller's own overview row (totalLeads)
 *   Due today      -> the caller's own overview row (dueToday);
 *                     the subline names the real overdue count
 *   Contacted      -> the dashboard metrics (own scope)
 *   Converted      -> the caller's own overview row
 *
 * Priority follow-ups are the top 2 of today's bucket by time;
 * "View all" goes to the Follow-up Queue's Today bucket (Role
 * Redesign Batch 2, 2026-12-05 — the board has no dialog; the
 * queue is the one place follow-ups are worked). The pipeline
 * bar uses the REAL LeadFlow statuses from the dashboard status
 * counts (never the demo's New / Qualified / Proposal / Won
 * names). Weekly activity counts real logged follow-up outcomes
 * per day, with a timeframe the data supports (this week / last
 * week / this month). Recent leads are the caller's own 3 most
 * recently added or updated leads.
 *
 * The Contacted card has no drill-down: there is no 'contacted'
 * KPI key, and linking it to the unfiltered lead list would
 * promise a filter that does not exist.
 */

const ACTIVITY_RANGES: Array<{ value: ActivityRange; label: string }> = [
  { value: 'this-week', label: 'This week' },
  { value: 'last-week', label: 'Last week' },
  { value: 'this-month', label: 'This month' },
];

interface PriorityRowProps {
  item: FollowUpQueueItem;
}

/**
 * The board's priority row (Employee board screen 3, Batch 2):
 * initials avatar, name + product sub-line, and a due badge —
 * "Overdue 2d" (red tint), "Today 11:00" (orange tint) or the
 * upcoming date (blue tint). Tapping still opens the lead's
 * update screen (behaviour unchanged).
 */
const PriorityRow: FC<PriorityRowProps> = ({ item }) => {
  const name = item.prospectName || item.customerName || 'Unnamed lead';
  const badge = priorityBadge(item);
  return (
    <Link
      to={`/leads/${encodeURIComponent(item.id)}/update`}
      className="ep-priority-row"
      aria-label={`Update follow-up for ${name}`}
    >
      <span className="ep-row-avatar" aria-hidden="true">{initialsOf(name)}</span>
      <span className="ep-priority-copy">
        <strong>{name}</strong>
        <small>{item.product || item.mobile}</small>
      </span>
      <span className={`ep-row-badge ep-row-badge--${badge.tone}`}>{badge.label}</span>
    </Link>
  );
}

function initialsOf(name: string): string {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[1][0] || ''}`.toUpperCase();
}

function priorityBadge(item: FollowUpQueueItem): { label: string; tone: 'overdue' | 'today' | 'upcoming' } {
  if (item.dueState === 'overdue') {
    return { label: item.overdueDays && item.overdueDays > 0 ? `Overdue ${item.overdueDays}d` : 'Overdue', tone: 'overdue' };
  }
  if (item.dueState === 'today') {
    const time = item.nextFollowUpAt ? formatDhakaTime(item.nextFollowUpAt) : '';
    return { label: time ? `Today ${time}` : 'Today', tone: 'today' };
  }
  const date = item.nextFollowUpAt ? formatDhakaShort(item.nextFollowUpAt) : '';
  return { label: date || 'Upcoming', tone: 'upcoming' };
}

export function AgentHome() {
  const user = useAuthStore(state => state.user);
  const { canAccess } = usePermissions();
  const data = useEnterpriseHomeData();
  const { callerTeam, metrics, metricsLoading, metricsError, forbidden } = data;
  const homeLeads = useAgentHomeLeads();
  const [activityRange, setActivityRange] = useState<ActivityRange>('this-week');

  const self = useMemo(
    () => (callerTeam.overview ? getSelfPerson(callerTeam.overview.people) : undefined),
    [callerTeam.overview],
  );

  const greeting = useMemo(() => {
    const first = firstNameOf(user?.name);
    const greet = greetingForDhakaHour(dhakaHour(new Date()));
    // Role Redesign Batch 6: the board's greeting is plain
    // ("Good morning, Sabbir") — no emoji.
    return first ? `${greet}, ${first}` : greet;
  }, [user?.name]);

  const priorityItems = useMemo(
    () => topPriorityFollowUps(data.todayItems, 2),
    [data.todayItems],
  );

  const pipeline = useMemo(
    () => pipelineSegments(metrics?.statusCounts ?? {}),
    [metrics],
  );

  const recentLeads = useMemo(
    () => recentOwnLeads(homeLeads.leads, user?.employeeId, 3),
    [homeLeads.leads, user?.employeeId],
  );

  const activity = useMemo(
    () => activityBuckets(homeLeads.leads, activityRange),
    [homeLeads.leads, activityRange],
  );
  const activityMax = Math.max(1, ...activity.map(b => b.count));
  const activityRangeLabel = ACTIVITY_RANGES.find(r => r.value === activityRange)?.label ?? 'This week';

  if (callerTeam.loading || metricsLoading) return <HomeSkeleton label="Loading your workspace" />;

  if (forbidden) return <NoAccessYet module="the workspace overview" />;

  if (callerTeam.error || !callerTeam.overview || !self) {
    return (
      <EnterpriseErrorPanel
        title="This workspace could not be loaded"
        body="Your own overview could not be loaded."
        onRetry={data.refresh}
      />
    );
  }

  const overdueCount = self.overdue;

  // E3-10 (Batch 2): the board's pipeline header line —
  // "{total} leads • {pct}% converted" from the real status counts.
  const convertedCount = pipeline.segments.find(s => s.name === 'Converted')?.count ?? 0;
  const convertedPct = pipeline.total > 0 ? Math.round((convertedCount / pipeline.total) * 100) : 0;

  return (
    <div className="ep-page">
      {/* Batch 2 (E3-1, E3-2): the board's My Work screen has no
          subtitle and no header buttons — the greeting stands
          alone; Add Lead is the full-width button below. */}
      <OverviewHeading title={greeting} sub="" />
      <CacheFreshness updatedAt={data.updatedAt} refreshing={data.refreshing} />
      <HomeQuickActions />

      {metricsError && (
        <div className="ep-banner" role="alert">
          {metricsError} The figures below come from your own overview and the follow-up queue, and are unaffected.
        </div>
      )}

      <div className="ep-grid">
        <KpiCard
          label="Assigned leads"
          value={self.totalLeads}
          foot="Assigned to you"
          to={kpiDrilldownUrl('totalLeads', 'self')}
        />
        <KpiCard
          label="Due today"
          value={self.dueToday}
          foot={overdueCount > 0 ? `${overdueCount} overdue needs attention` : 'Nothing overdue'}
          tone={overdueCount > 0 ? 'orange' : undefined}
          to={kpiDrilldownUrl('dueToday', 'self')}
        />
        <KpiCard
          label="Contacted"
          value={metrics ? metrics.contacted : '—'}
          foot={metrics ? 'Reached at least once' : 'Unavailable right now'}
        />
        <KpiCard
          label="Converted"
          value={self.convertedLeads}
          foot="Your converted leads"
          to={kpiDrilldownUrl('converted', 'self')}
        />
      </div>

      {/* Phase 3 Targets (2026-12-06): the monthly target card
          sits under the KPI grid — progress is computed
          server-side from this month's conversions. */}
      <TargetProgressCard />

      <div className="ep-layout2">
        <div className="ep-card">
          <div className="ep-cardhead">
            <h3>Priority follow-ups</h3>
            {/* E3-7 (Batch 2): "View all →" opens the Follow-up
                Queue's Today bucket — the board has no dialog. */}
            <Link className="ep-viewall" to="/follow-up?bucket=today">
              View all →
            </Link>
          </div>
          {data.queueLoading ? (
            <p className="ep-empty">Loading today's follow-ups…</p>
          ) : priorityItems.length === 0 ? (
            <p className="ep-empty">Nothing due today — the queue is clear.</p>
          ) : (
            <div className="ep-priority-list">
              {priorityItems.map(item => (
                <PriorityRow key={item.id} item={item} />
              ))}
            </div>
          )}
        </div>

        <div className="ep-card">
          <div className="ep-cardhead">
            <h3>My pipeline</h3>
          </div>
          {!metrics ? (
            <p className="ep-empty">Pipeline unavailable — the dashboard could not be loaded.</p>
          ) : pipeline.total === 0 ? (
            <p className="ep-empty">No leads yet — your pipeline appears here.</p>
          ) : (
            <>
              {/* E3-10 (Batch 2): the board's header line. E3-9:
                  the legend is gone — segment names + counts stay
                  on the bar's title tooltips and aria-label. */}
              <p className="ep-pipeline-total">
                <strong>{pipeline.total}</strong> leads • {convertedPct}% converted
              </p>
              <div
                className="ep-pipeline-bar"
                role="img"
                aria-label={`Pipeline: ${pipeline.segments.map(s => `${s.name} ${s.count}`).join(', ')}`}
              >
                {pipeline.segments
                  .filter(s => s.count > 0)
                  .map(s => (
                    <span
                      key={s.name}
                      className="ep-pipeline-seg"
                      style={{ width: `${(s.count / pipeline.total) * 100}%`, background: s.color }}
                      title={`${s.name}: ${s.count}`}
                    />
                  ))}
              </div>
            </>
          )}
        </div>
      </div>

      <div className="ep-layout2">
        <div className="ep-card">
          <div className="ep-cardhead">
            <div>
              <h3>Weekly activity</h3>
              <div className="ep-muted">Follow-up outcomes logged per day · {activityRangeLabel}</div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <select
                className="ep-select"
                value={activityRange}
                onChange={e => setActivityRange(e.target.value as ActivityRange)}
                aria-label="Activity timeframe"
              >
                {ACTIVITY_RANGES.map(range => (
                  <option key={range.value} value={range.value}>{range.label}</option>
                ))}
              </select>
              <Link className="ep-viewall" to="/activities">View all →</Link>
            </div>
          </div>
          {homeLeads.loading ? (
            <div className="ep-chart-loading" role="status" aria-label="Loading activity">
              <div className="ep-skeleton-bar" />
              <div className="ep-skeleton-bar" />
              <div className="ep-skeleton-bar" />
            </div>
          ) : homeLeads.error ? (
            <p className="ep-empty">Activity could not be loaded — your leads did not sync.</p>
          ) : (
            <>
              <div
                className="ep-chart"
                role="img"
                aria-label={`Weekly activity: ${activity.map(b => `${b.label} ${b.count}`).join(', ')}`}
              >
                {activity.map(bucket => (
                  <div className="ep-barwrap" key={bucket.label}>
                    <div
                      className="ep-bar"
                      style={{ height: `${Math.max(bucket.count > 0 ? 8 : 2, Math.round((bucket.count / activityMax) * 100))}%` }}
                      title={`${bucket.label}: ${bucket.count}`}
                    />
                  </div>
                ))}
              </div>
              <div className="ep-chartlabels">
                {activity.map(bucket => (
                  <span key={bucket.label}>{bucket.label}</span>
                ))}
              </div>
            </>
          )}
        </div>

        <div className="ep-card">
          <div className="ep-cardhead">
            <h3>Recent leads</h3>
            <Link className="ep-viewall" to="/leads">View all →</Link>
          </div>
          {homeLeads.loading ? (
            <p className="ep-empty">Loading recent leads…</p>
          ) : homeLeads.error ? (
            <p className="ep-empty">Recent leads could not be loaded — your leads did not sync.</p>
          ) : recentLeads.length === 0 ? (
            <p className="ep-empty">No leads assigned to you yet.</p>
          ) : (
            <div className="ep-list">
              {recentLeads.map(lead => (
                <Link
                  key={lead.id}
                  to={`/leads/${encodeURIComponent(lead.id)}`}
                  className="ep-listrow ep-recent-row"
                >
                  <span className="ep-person">
                    <span className="ep-miniavatar" aria-hidden="true">
                      {String(lead.prospectName || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?'}
                    </span>
                    <span>
                      <strong>{lead.prospectName || 'Unnamed lead'}</strong>
                      <span className="ep-cellsub">
                        {lead.source || 'No source'} · {firstNameOf(user?.name)}
                      </span>
                    </span>
                  </span>
                  <span className={`ep-pill ${getLeadStatusColorClasses(lead.currentStatus)}`}>
                    {lead.currentStatus}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* E3-3 (Batch 2, moved to the very bottom in Batch 6): the
          board's full-width "＋ Add Lead" button is the last
          element on the My Work screen. */}
      {canAccess('lead_generate', 'create') ? (
        <div className="ep-board-actions">
          <Link className="ep-board-btn ep-board-btn--olive" to="/leads/new">
            ＋ Add Lead
          </Link>
        </div>
      ) : null}
    </div>
  );
}
