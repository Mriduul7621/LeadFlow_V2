import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  BellRing,
  Calendar as CalendarIcon,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  FolderOpen,
  History,
  Layers,
  Phone,
  TrendingUp,
  Video,
  ClipboardCheck,
  RefreshCw,
  ExternalLink,
  X,
  Ban,
  Edit3,
  ChevronRight,
  Loader2,
  MapPinned,
  Target,
} from 'lucide-react';
import { cn } from '../../../lib/utils';
import { useAuthStore } from '../../auth/store/authStore';
import { usePermissions } from '../../shared/hooks/usePermissions';
import { useRoadshowAccess } from '../../shared/hooks/useRoadshowAccess';
import { formatDateDdMmYyyy, formatDateTimeDdMmYyyy } from '../../shared/utils/dateFormat';
import { leadService, type FollowUpQueueItem, type LeadSlaInfo } from '../../leads/services/leadService';
import { scheduledActivityService, type ScheduledActivity } from '../../scheduledActivities/services/scheduledActivityService';
import { roadshowService, type Roadshow } from '../../roadshows/services/roadshowService';
import type { LeadQuality } from '../../shared/types';
import LeadQualityBadge from '../../leads/components/LeadQualityBadge';
import LeadSlaChip from '../../leads/components/LeadSlaChip';
import WhatsAppAction from '../../leads/components/WhatsAppAction';
import OutboxIndicator from '../components/OutboxIndicator';
import { FOLLOWUP_SYNCED } from '../../leads/services/followUpOutbox';
import {
  readPersistentCache,
  writePersistentCache,
} from '../../shared/api/persistentCache';
import { CacheFreshness } from '../../shared/components/CacheFreshness';
import { toast } from 'sonner';
import NoAccessYet from '../../shared/components/NoAccessYet';
import { isForbiddenError } from '../../shared/api/forbidden';
import { useCallerTeam } from '../../team/hooks/useCallerTeam';
import { getSelfPerson } from '../../team/services/teamOverviewService';
import HomeViewSwitch from '../../team/components/HomeViewSwitch';
import { EnterprisePageHeader } from '../../workspace/components/EnterprisePrimitives';
import DateField from '../../shared/components/DateField';

/** ------------------------------------------------------------
 * Daily Workbench — focused daily lead execution workspace.
 * Server-authoritative: follow-ups from GET /api/leads/follow-ups,
 * scheduled work from GET /api/scheduled-activities (Asia/Dhaka).
 * No full lead list fetch, no N+1 lead detail fetches.
 * ------------------------------------------------------------ */

// ---- Dhaka business time helpers (reuse Dashboard semantics) ----
function getDhakaNow(): Date {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Dhaka' }));
}
function formatYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function getDhakaTodayYmd(): string {
  return formatYmd(getDhakaNow());
}
function parseYmdToDate(ymd: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]) - 1, d = Number(m[3]);
  const dt = new Date(y, mo, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo || dt.getDate() !== d) return null;
  return dt;
}
function isDhakaYmd(iso: string, ymd: string): boolean {
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return false;
    const asYmd = d.toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });
    return asYmd === ymd;
  } catch {
    return false;
  }
}
function formatDhakaDue(iso: string): string {
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '—';
    return formatDateTimeDdMmYyyy(d);
  } catch {
    return iso || '—';
  }
}

/** Clock-only Dhaka time ("11:00 am") — board tile sub-lines (Batch 2, E8-4). */
function formatDhakaClock(iso: string): string {
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return '';
    return d.toLocaleTimeString('en-GB', {
      timeZone: 'Asia/Dhaka',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return '';
  }
}
function parseTimeSort(iso: string | null | undefined): number {
  if (!iso) return Number.MAX_SAFE_INTEGER;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
}

// ---- Work item composition ----
// No heuristic cross-source deduplication: IDs are namespaced by source.
// Follow-up queue IDs identify leads; scheduled_activities IDs identify
// independent planned activities. Neither contract supplies a shared
// logical link, so equal lead IDs, names or timestamps are NOT proof
// they are the same work item. Only exact shared identifier would merge,
// which does not exist in current APIs. Keep them distinct.

type WorkItemSource = 'follow_up' | 'scheduled';
type WorkItemType = 'call' | 'meeting' | 'follow_up' | 'task';

interface WorkItem {
  key: string; // namespaced: follow_up:<leadId> or scheduled:<activityId>
  id: string; // original id (leadId for follow-up, activityId for scheduled)
  source: WorkItemSource;
  type: WorkItemType;
  leadId: string;
  leadName: string;
  leadStatus: string | null;
  title: string | null;
  scheduledAt: string | null; // ISO for scheduled, nextFollowUpAt for follow-up
  overdue: boolean;
  dueState: string | null;
  assigneeName: string | null;
  raw: FollowUpQueueItem | ScheduledActivity;
  sortTime: number;
  // Server-computed Lead Quality for the underlying lead (compact score/
  // band attached by the follow-ups / scheduled-activities APIs; used for
  // prioritization display only — never recomputed here).
  leadQuality: LeadQuality | null;
  // Server-computed first-contact SLA for follow-up items (Phase 3
  // PR #3); null for scheduled items and whenever the SLA switch is off.
  sla: LeadSlaInfo | null;
}

function toWorkItems(
  followUps: FollowUpQueueItem[],
  scheduledToday: ScheduledActivity[],
  todayYmd: string,
): WorkItem[] {
  const items: WorkItem[] = [];

  for (const fu of followUps) {
    // Only overdue + today should enter today's execution queue.
    // Upcoming (including tomorrow) is excluded from today's queue.
    // The caller must pre-filter to overdue+today.
    const dueState = String(fu.dueState || '').toLowerCase();
    const isOverdue = dueState === 'overdue';
    const iso = fu.nextFollowUpAt || null;
    items.push({
      key: `follow_up:${fu.id}`,
      id: fu.id,
      source: 'follow_up',
      type: 'follow_up',
      leadId: fu.id,
      leadName: fu.prospectName || fu.customerName || 'Follow-up',
      leadStatus: fu.currentStatus || null,
      title: null,
      scheduledAt: iso,
      overdue: isOverdue,
      dueState: fu.dueState || null,
      assigneeName: fu.assignedEmployeeName || fu.assignedTo || null,
      raw: fu,
      sortTime: parseTimeSort(iso),
      leadQuality: fu.leadQuality ?? null,
      sla: fu.sla ?? null,
    });
  }

  for (const sa of scheduledToday) {
    if (String(sa.status).toLowerCase() !== 'scheduled') continue;
    // Ensure it is today in Dhaka (caller should already filter, but double-guard)
    if (!isDhakaYmd(sa.scheduledAt, todayYmd)) continue;
    const type = (sa.activityType || (sa as any).activity_type || 'task') as WorkItemType;
    const normalized: WorkItemType = type === 'call' || type === 'meeting' || type === 'follow_up' || type === 'task' ? type : 'task';
    items.push({
      key: `scheduled:${sa.id}`,
      id: sa.id,
      source: 'scheduled',
      type: normalized,
      leadId: sa.leadId || (sa as any).lead_id,
      leadName: sa.leadCustomerName || sa.title || normalized,
      leadStatus: (sa as any).leadStatus || null,
      title: sa.title || null,
      scheduledAt: sa.scheduledAt || null,
      overdue: false,
      dueState: null,
      assigneeName: null,
      raw: sa,
      sortTime: parseTimeSort(sa.scheduledAt),
      leadQuality: sa.leadQuality ?? null,
      sla: null,
    });
  }

  // Sort: overdue first, then chronological today, invalid last
  items.sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if (a.sortTime !== b.sortTime) return a.sortTime - b.sortTime;
    return 0;
  });

  return items;
}

// ---- UI helpers ----
const TYPE_META: Record<WorkItemType, { label: string; icon: any; badge: string; tone: string }> = {
  call: { label: 'Call', icon: Phone, badge: 'Call', tone: 'bg-sky-50 border-sky-200 text-sky-700' },
  meeting: { label: 'Meeting', icon: Video, badge: 'Meeting', tone: 'bg-amber-50 border-amber-200 text-amber-700' },
  follow_up: { label: 'Follow-up', icon: History, badge: 'Follow-up', tone: 'bg-emerald-50 border-emerald-200 text-emerald-700' },
  task: { label: 'Task', icon: ClipboardCheck, badge: 'Task', tone: 'bg-purple-50 border-purple-200 text-purple-700' },
};

function SummaryCard({
  label,
  value,
  icon: Icon,
  variant = 'default',
  sub,
}: {
  label: string;
  value: string;
  icon: React.ComponentType<{ className?: string }>;
  variant?: 'default' | 'blue' | 'orange' | 'emerald' | 'red' | 'olive' | 'slate';
  sub?: string;
}) {
  const valueColor: Record<string, string | undefined> = {
    default: undefined,
    blue: '#2563eb',
    orange: '#f36b21',
    emerald: '#047857',
    red: '#dc2626',
    olive: '#858515',
    slate: undefined,
  };
  const iconClass: Record<string, string> = {
    default: 'icon-capsule icon-capsule-slate',
    blue: 'icon-capsule icon-capsule-blue',
    orange: 'icon-capsule icon-capsule-orange',
    emerald: 'icon-capsule icon-capsule-emerald',
    red: 'icon-capsule icon-capsule-red',
    olive: 'icon-capsule icon-capsule-olive',
    slate: 'icon-capsule icon-capsule-slate',
  };
  return (
    <div className="ep-card">
      <div className="flex items-center justify-between gap-2">
        <div className="ep-metric-label">{label}</div>
        <div className={cn(iconClass[variant] || iconClass.default)}>
          <Icon className="w-4 h-4" />
        </div>
      </div>
      <div className="ep-metric" style={{ color: valueColor[variant] }}>{value}</div>
      {sub && <div className="ep-trend">{sub}</div>}
    </div>
  );
}

/**
 * KpiStripCard — one number of the "My numbers" strip (KPI drill-down,
 * 2026-11-13): the caller's OWN seven KPIs from their overview row,
 * each linking to /team/kpi/:kpi?person=self — their own leads for
 * that KPI. The Daily Summary cards above are NOT linked: their
 * counts mix scheduled activities with leads, so they would not match
 * the KPI page's numbers; this strip's numbers are exactly the KPI
 * numbers, so the card and the page always agree. All seven cards
 * always render — a 0 is shown, never hidden (never-empty rule).
 */
function KpiStripCard({
  label,
  value,
  icon: Icon,
  variant = 'default',
  to,
}: {
  label: string;
  value: number;
  icon: React.ComponentType<{ className?: string }>;
  variant?: 'default' | 'blue' | 'orange' | 'emerald' | 'red' | 'olive' | 'slate';
  to: string;
}) {
  const valueColor: Record<string, string | undefined> = {
    default: undefined,
    blue: '#2563eb',
    orange: '#f36b21',
    emerald: '#047857',
    red: '#dc2626',
    olive: '#858515',
    slate: undefined,
  };
  const iconClass: Record<string, string> = {
    default: 'icon-capsule icon-capsule-slate',
    blue: 'icon-capsule icon-capsule-blue',
    orange: 'icon-capsule icon-capsule-orange',
    emerald: 'icon-capsule icon-capsule-emerald',
    red: 'icon-capsule icon-capsule-red',
    olive: 'icon-capsule icon-capsule-olive',
    slate: 'icon-capsule icon-capsule-slate',
  };
  return (
    <Link
      to={to}
      className="ep-card ep-kpi-btn"
      aria-label={`${label}: ${value} — view my leads`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="ep-metric-label">{label}</div>
        <div className={cn(iconClass[variant] || iconClass.default)}>
          <Icon className="w-4 h-4" />
        </div>
      </div>
      <div className="ep-metric" style={{ color: valueColor[variant] }}>{value}</div>
      <div className="ep-trend">Tap to see my leads</div>
    </Link>
  );
}


export default function DailyWorkbench() {
  const { user } = useAuthStore();
  const { canAccess } = usePermissions();

  // Instant-load (Mahadi 2026-12-09): seed today's work bundle from
  // the identity-keyed persistent cache (date-keyed resource, so a
  // previous day's queue can never paint as today's); load()
  // revalidates behind it.
  const workbenchSeedRef = useRef<{
    overdueFollowUps: FollowUpQueueItem[];
    todayFollowUps: FollowUpQueueItem[];
    tomorrowFollowUps: FollowUpQueueItem[];
    scheduledToday: ScheduledActivity[];
    scheduledTomorrow: ScheduledActivity[];
    completedToday: ScheduledActivity[];
    roadshowsToday: Roadshow[];
    roadshowsTomorrow: Roadshow[];
    fetchedAt: number;
  } | null | undefined>(undefined);
  if (workbenchSeedRef.current === undefined) {
    const seed = user
      ? readPersistentCache<any>(user.id, `workbench:${getDhakaTodayYmd()}`)
      : null;
    workbenchSeedRef.current = seed
      ? { ...seed.data, fetchedAt: seed.fetchedAt }
      : null;
  }
  const workbenchSeed = workbenchSeedRef.current;
  const [workbenchUpdatedAt, setWorkbenchUpdatedAt] = useState<number | null>(
    workbenchSeed?.fetchedAt ?? null,
  );
  const [workbenchRefreshing, setWorkbenchRefreshing] = useState(false);
  const [loading, setLoading] = useState(!workbenchSeed);
  const [error, setError] = useState<string | null>(null);
  // F3: both primary queues answering 403 = the role holds no leads read at
  // all; explain that instead of a red retry card.
  const [forbidden, setForbidden] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const [scheduledError, setScheduledError] = useState<string | null>(null);

  const [overdueFollowUps, setOverdueFollowUps] = useState<FollowUpQueueItem[]>(workbenchSeed?.overdueFollowUps ?? []);
  const [todayFollowUps, setTodayFollowUps] = useState<FollowUpQueueItem[]>(workbenchSeed?.todayFollowUps ?? []);
  const [tomorrowFollowUps, setTomorrowFollowUps] = useState<FollowUpQueueItem[]>(workbenchSeed?.tomorrowFollowUps ?? []);

  const [scheduledToday, setScheduledToday] = useState<ScheduledActivity[]>(workbenchSeed?.scheduledToday ?? []);
  const [scheduledTomorrow, setScheduledTomorrow] = useState<ScheduledActivity[]>(workbenchSeed?.scheduledTomorrow ?? []);
  const [completedToday, setCompletedToday] = useState<ScheduledActivity[]>(workbenchSeed?.completedToday ?? []);
  const [completedTodayError, setCompletedTodayError] = useState<string | null>(null);
  const [roadshowsToday, setRoadshowsToday] = useState<Roadshow[]>(workbenchSeed?.roadshowsToday ?? []);
  const [roadshowsTomorrow, setRoadshowsTomorrow] = useState<Roadshow[]>(workbenchSeed?.roadshowsTomorrow ?? []);
  const [roadshowError, setRoadshowError] = useState<string | null>(null);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);

  // Edit modal state
  const [editing, setEditing] = useState<ScheduledActivity | null>(null);
  const [editForm, setEditForm] = useState<{ title: string; scheduledAt: string; remarks: string }>({ title: '', scheduledAt: '', remarks: '' });

  // Permission: scheduled activity mutations (Complete/Cancel/Edit/Reschedule)
  // Server boundary is `leads.edit` (checked in production.routes.ts for
  // POST /scheduled-activities/:id/complete, /cancel, PUT /:id, DELETE /:id).
  // UI mapping is lead_tracking.edit -> leads.edit (via usePermissions
  // featurePathMapping + permissionModule mapping). Dashboard view must NOT
  // grant mutation capability. No new permission architecture.
  const canEditScheduled = canAccess('lead_tracking', 'edit');
  const canViewRoadshows = useRoadshowAccess();
  // TL+ Home: a caller who HAS a team gets the Team/My-work switch in
  // the header (their home defaults to the team view; this page is
  // their "My work"). Members without reports never see it — their
  // Workbench is unchanged.
  const callerTeam = useCallerTeam();

  const todayYmd = useMemo(() => getDhakaTodayYmd(), []);
  const tomorrowYmd = useMemo(() => {
    const base = parseYmdToDate(todayYmd);
    if (!base) return todayYmd;
    const next = new Date(base);
    next.setDate(base.getDate() + 1);
    return formatYmd(next);
  }, [todayYmd]);

  const load = useCallback(async () => {
    if (!user) return;
    if (workbenchSeedRef.current) setWorkbenchRefreshing(true);
    else setLoading(true);
    setError(null);
    setForbidden(false);
    setFollowUpError(null);
    setScheduledError(null);
    setCompletedTodayError(null);
    setRoadshowError(null);
    try {
      // Bounded authoritative sources: follow-ups + scheduled activities
      // No full lead list fetch, no N+1.
      const [followUpAllRes, scheduledRangeRes, completedRes, roadshowRes] = await Promise.allSettled([
        // Follow-ups: all buckets (overdue/today/upcoming) in one bounded request
        leadService.getFollowUpQueue({ bucket: 'all', limit: 200 }),
        // Scheduled: today + tomorrow (scheduled_at range, all statuses)
        scheduledActivityService.list({ from: todayYmd, to: tomorrowYmd, limit: 200 }),
        // Completed today: status completed, filter completed_at client-side
        scheduledActivityService.list({ status: 'completed', limit: 100 }),
        canViewRoadshows
          ? roadshowService.list({ from: todayYmd, to: tomorrowYmd, mine: true })
          : Promise.resolve([] as Roadshow[]),
      ]);

      // Next bundle for the instant-load write-through below.
      const next: Record<string, unknown> = {};

      // Follow-ups
      if (followUpAllRes.status === 'fulfilled') {
        const allItems = followUpAllRes.value.items || [];
        const overdue = allItems.filter(i => String(i.dueState).toLowerCase() === 'overdue');
        const today = allItems.filter(i => String(i.dueState).toLowerCase() === 'today');
        // Tomorrow: upcoming items whose nextFollowUpAt falls on tomorrowYmd in Dhaka
        const upcoming = allItems.filter(i => String(i.dueState).toLowerCase() === 'upcoming' || String(i.dueState).toLowerCase() === 'today' || String(i.dueState).toLowerCase() === 'overdue');
        // For tomorrow, use bounds if available, else Dhaka YMD check
        const tomorrowStart = followUpAllRes.value.bounds?.tomorrowStart ? new Date(followUpAllRes.value.bounds.tomorrowStart).getTime() : null;
        let tomorrow: FollowUpQueueItem[] = [];
        if (tomorrowStart != null) {
          const tomorrowEnd = tomorrowStart + 86_400_000;
          tomorrow = upcoming.filter(item => {
            const t = new Date(item.nextFollowUpAt).getTime();
            return t >= tomorrowStart && t < tomorrowEnd;
          });
        } else {
          tomorrow = upcoming.filter(item => isDhakaYmd(item.nextFollowUpAt, tomorrowYmd));
        }
        setOverdueFollowUps(overdue);
        setTodayFollowUps(today);
        setTomorrowFollowUps(tomorrow);
        next.overdueFollowUps = overdue;
        next.todayFollowUps = today;
        next.tomorrowFollowUps = tomorrow;
      } else if (!workbenchSeedRef.current) {
        setOverdueFollowUps([]);
        setTodayFollowUps([]);
        setTomorrowFollowUps([]);
        setFollowUpError('Follow-ups could not be loaded.');
      }

      // Scheduled
      if (scheduledRangeRes.status === 'fulfilled') {
        const allSched = scheduledRangeRes.value || [];
        const todaySched = allSched.filter(a => isDhakaYmd(a.scheduledAt, todayYmd) && String(a.status).toLowerCase() === 'scheduled');
        const tomorrowSched = allSched.filter(a => isDhakaYmd(a.scheduledAt, tomorrowYmd) && String(a.status).toLowerCase() === 'scheduled');
        setScheduledToday(todaySched);
        setScheduledTomorrow(tomorrowSched);
        next.scheduledToday = todaySched;
        next.scheduledTomorrow = tomorrowSched;
      } else if (!workbenchSeedRef.current) {
        setScheduledToday([]);
        setScheduledTomorrow([]);
        setScheduledError('Scheduled activities could not be loaded.');
      }

      // Completed today: from completed list, filter completedAt today
      // Must differentiate success-empty (show 0) vs failure (show unavailable, not 0)
      if (completedRes.status === 'fulfilled') {
        const comp = completedRes.value || [];
        const todayCompleted = comp.filter(a => {
          const iso = (a as any).completedAt || (a as any).completed_at;
          if (!iso) return false;
          return isDhakaYmd(iso, todayYmd);
        });
        setCompletedToday(todayCompleted);
        setCompletedTodayError(null);
        next.completedToday = todayCompleted;
      } else {
        setCompletedToday([]);
        setCompletedTodayError('Completed summary unavailable');
        // Do not treat completed fetch failure as fatal — it's optional summary
        // Primary workbench (follow-ups + scheduled) must still load.
      }

      if (roadshowRes.status === 'fulfilled') {
        const upcomingRoadshows = roadshowRes.value.filter(item => item.status === 'pending' || item.status === 'reschedule');
        const roadToday = upcomingRoadshows.filter(item => isDhakaYmd(item.scheduledAt, todayYmd));
        const roadTomorrow = upcomingRoadshows.filter(item => isDhakaYmd(item.scheduledAt, tomorrowYmd));
        setRoadshowsToday(roadToday);
        setRoadshowsTomorrow(roadTomorrow);
        next.roadshowsToday = roadToday;
        next.roadshowsTomorrow = roadTomorrow;
      } else {
        setRoadshowsToday([]);
        setRoadshowsTomorrow([]);
        setRoadshowError('Roadshow alerts could not be loaded.');
      }

      if (followUpAllRes.status === 'rejected' && scheduledRangeRes.status === 'rejected') {
        const denied = isForbiddenError(followUpAllRes.reason) && isForbiddenError(scheduledRangeRes.reason);
        if (denied) {
          // Access revoked server-side: seeded work must not stand.
          setForbidden(true);
        } else if (!workbenchSeedRef.current) {
          setError('Daily work could not be loaded.');
        }
      }

      // Write-through: the next cold open paints this bundle. Only
      // when both primary sources are fresh — a partial failure
      // never overwrites a good seed with empties.
      if (followUpAllRes.status === 'fulfilled' && scheduledRangeRes.status === 'fulfilled') {
        setWorkbenchUpdatedAt(Date.now());
        writePersistentCache(user.id, `workbench:${todayYmd}`, {
          overdueFollowUps: next.overdueFollowUps ?? [],
          todayFollowUps: next.todayFollowUps ?? [],
          tomorrowFollowUps: next.tomorrowFollowUps ?? [],
          scheduledToday: next.scheduledToday ?? [],
          scheduledTomorrow: next.scheduledTomorrow ?? [],
          completedToday: next.completedToday ?? [],
          roadshowsToday: next.roadshowsToday ?? [],
          roadshowsTomorrow: next.roadshowsTomorrow ?? [],
        });
      }
    } catch (err) {
      if (isForbiddenError(err)) {
        setForbidden(true);
      } else {
        setError('Daily work could not be loaded.');
      }
    } finally {
      setLoading(false);
      setWorkbenchRefreshing(false);
    }
  }, [user, todayYmd, tomorrowYmd, canViewRoadshows]);

  useEffect(() => {
    void load();
  }, [load]);

  // An offline follow-up that just synced changed the authoritative
  // queue — reload so the agent sees the lead leave the due list.
  useEffect(() => {
    const onSynced = () => void load();
    window.addEventListener(FOLLOWUP_SYNCED, onSynced);
    return () => window.removeEventListener(FOLLOWUP_SYNCED, onSynced);
  }, [load]);

  const workItems = useMemo(() => {
    // Today's execution queue: overdue follow-ups + today follow-ups + today scheduled (pending)
    const queueFollowUps = [...overdueFollowUps, ...todayFollowUps];
    return toWorkItems(queueFollowUps, scheduledToday, todayYmd);
  }, [overdueFollowUps, todayFollowUps, scheduledToday, todayYmd]);

  const summary = useMemo(() => {
    const callsToday = scheduledToday.filter(a => (a.activityType || (a as any).activity_type) === 'call').length;
    const meetings = scheduledToday.filter(a => (a.activityType || (a as any).activity_type) === 'meeting');
    const meetingsToday = meetings.length;
    const tasksToday = scheduledToday.filter(a => (a.activityType || (a as any).activity_type) === 'task').length;
    const followUpSchedToday = scheduledToday.filter(a => (a.activityType || (a as any).activity_type) === 'follow_up').length;
    const followUpsTodayCount = todayFollowUps.length + followUpSchedToday;
    // Batch 2 (E8-4): the board's tile sub-lines — meeting times,
    // and the first roadshow's venue + time.
    const meetingTimes = meetings
      .map(a => formatDhakaClock(a.scheduledAt))
      .filter(Boolean)
      .join(' • ');
    const firstRoadshow = canViewRoadshows ? roadshowsToday[0] : undefined;
    const firstRoadshowLabel = firstRoadshow
      ? [firstRoadshow.location, formatDhakaClock(firstRoadshow.scheduledAt)].filter(Boolean).join(' • ')
      : '';
    return {
      overdue: overdueFollowUps.length,
      callsToday,
      meetingsToday,
      meetingTimes,
      firstRoadshowLabel,
      followUpsToday: followUpsTodayCount,
      tasksToday,
      completedToday: completedToday.length,
      completedTodayUnavailable: !!completedTodayError,
      // Open roadshows for today — only meaningful with roadshow access.
      roadshowsToday: canViewRoadshows ? roadshowsToday.length : 0,
    };
  }, [overdueFollowUps, scheduledToday, todayFollowUps, completedToday, completedTodayError, canViewRoadshows, roadshowsToday]);

  const tomorrowSummary = useMemo(() => {
    const calls = scheduledTomorrow.filter(a => (a.activityType || (a as any).activity_type) === 'call').length;
    const meetings = scheduledTomorrow.filter(a => (a.activityType || (a as any).activity_type) === 'meeting').length;
    const tasks = scheduledTomorrow.filter(a => (a.activityType || (a as any).activity_type) === 'task').length;
    const followUpSched = scheduledTomorrow.filter(a => (a.activityType || (a as any).activity_type) === 'follow_up').length;
    const followUps = tomorrowFollowUps.length + followUpSched;
    return {
      calls,
      meetings,
      tasks,
      followUps,
      roadshows: canViewRoadshows ? roadshowsTomorrow.length : 0,
    };
  }, [scheduledTomorrow, tomorrowFollowUps, canViewRoadshows, roadshowsTomorrow]);

  const selectedItem = useMemo(() => {
    if (!selectedKey) return null;
    return workItems.find(i => i.key === selectedKey) || null;
  }, [workItems, selectedKey]);

  // WhatsApp contact for the selected item: follow-up queue rows carry
  // the lead mobile directly; scheduled activities carry leadMobile.
  // WhatsAppAction hides itself when the number is missing/invalid.
  const selectedMobile = selectedItem
    ? selectedItem.source === 'follow_up'
      ? (selectedItem.raw as FollowUpQueueItem).mobile
      : (selectedItem.raw as ScheduledActivity).leadMobile
    : null;

  // ---- Actions: scheduled complete/cancel/edit (reuse existing service) ----
  const handleComplete = async (item: WorkItem) => {
    if (item.source !== 'scheduled') return;
    setActionLoading(item.key);
    try {
      const res: any = await scheduledActivityService.complete(item.id);
      const updated = res?.scheduled || res?.data?.scheduled || res?.data;
      if (updated && updated.id) {
        // Remove from today's pending list efficiently
        setScheduledToday(prev => prev.filter(s => s.id !== item.id));
        // Add to completed today if completed today — and clear unavailable state if it was set
        const compAt = (updated as any).completedAt || (updated as any).completed_at;
        if (compAt && isDhakaYmd(compAt, todayYmd)) {
          setCompletedToday(prev => [...prev, updated as ScheduledActivity]);
          setCompletedTodayError(null);
        }
      } else {
        setScheduledToday(prev => prev.filter(s => s.id !== item.id));
      }
      toast.success('Activity completed');
      setSelectedKey(null);
    } catch (err: any) {
      toast.error(err?.message || 'Complete failed');
    } finally {
      setActionLoading(null);
    }
  };

  const handleCancel = async (item: WorkItem) => {
    if (item.source !== 'scheduled') return;
    setActionLoading(item.key);
    try {
      const res: any = await scheduledActivityService.cancel(item.id);
      const updated = res?.data || res?.scheduled || res;
      void updated;
      setScheduledToday(prev => prev.filter(s => s.id !== item.id));
      toast.success('Activity cancelled');
      setSelectedKey(null);
    } catch (err: any) {
      toast.error(err?.message || 'Cancel failed');
    } finally {
      setActionLoading(null);
    }
  };

  const openEdit = (item: WorkItem) => {
    if (item.source !== 'scheduled') return;
    const sa = item.raw as ScheduledActivity;
    if (String(sa.status).toLowerCase() !== 'scheduled') {
      toast.error(`Cannot edit a ${sa.status} activity.`);
      return;
    }
    setEditing(sa);
    const dt = sa.scheduledAt ? new Date(sa.scheduledAt) : null;
    let localVal = '';
    if (dt && !isNaN(dt.getTime())) {
      const pad = (n: number) => String(n).padStart(2, '0');
      localVal = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    }
    setEditForm({ title: sa.title || '', scheduledAt: localVal, remarks: sa.remarks || '' });
  };

  const handleEditSave = async () => {
    if (!editing) return;
    setActionLoading(`edit:${editing.id}`);
    try {
      const payload: any = {};
      if (editForm.title !== undefined) payload.title = editForm.title || null;
      if (editForm.remarks !== undefined) payload.remarks = editForm.remarks || null;
      if (editForm.scheduledAt) {
        const d = new Date(editForm.scheduledAt);
        if (!Number.isFinite(d.getTime())) throw new Error('Invalid date');
        payload.scheduledAt = d.toISOString();
      }
      const updated = await scheduledActivityService.update(editing.id, payload);
      setScheduledToday(prev => prev.map(s => s.id === editing.id ? { ...s, ...updated } : s));
      toast.success('Activity updated');
      setEditing(null);
    } catch (err: any) {
      toast.error(err?.message || 'Update failed');
    } finally {
      setActionLoading(null);
    }
  };

  const dhakaDisplay = useMemo(() => {
    try {
      const now = getDhakaNow();
      return formatDateDdMmYyyy(now);
    } catch {
      return todayYmd;
    }
  }, [todayYmd]);

  return (
    <div className="ep-page">
      <EnterprisePageHeader
        path="/workbench"
        actions={(
          <>
            <span className="ep-pill">Asia/Dhaka · {dhakaDisplay}</span>
            {callerTeam.hasTeam && <HomeViewSwitch active="work" />}
            <OutboxIndicator />
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
              className="ep-btn"
            >
              <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
              Refresh
            </button>
            <Link
              to="/task-calendar"
              className="ep-btn ep-btn-primary"
            >
              <CalendarIcon className="w-3.5 h-3.5" />
              Open Calendar
            </Link>
          </>
        )}
      />
      <CacheFreshness updatedAt={workbenchUpdatedAt} refreshing={workbenchRefreshing} />

      {/* My numbers — the caller's OWN seven KPIs (KPI drill-down,
          2026-11-13). From the already-loaded overview self row, so no
          extra request; hidden until the overview loads (a failed
          overview must never break My Day). Each card opens the
          caller's own leads for that KPI. */}
      {(() => {
        const self = getSelfPerson(callerTeam.overview?.people);
        if (!self) return null;
        return (
          <section className="ep-card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="ep-cardhead" style={{ marginBottom: 0 }}>My numbers</h2>
              <span className="text-[11px] font-semibold text-stone-400">Your own leads</span>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <KpiStripCard label="Total Lead" value={self.totalLeads} icon={Layers} variant="default" to="/team/kpi/totalLeads?person=self" />
              <KpiStripCard label="Today Collection" value={self.todayLeads} icon={CalendarPlus} variant="blue" to="/team/kpi/todayCollection?person=self" />
              <KpiStripCard label="Open leads" value={self.openLeads} icon={FolderOpen} variant="default" to="/team/kpi/open?person=self" />
              <KpiStripCard label="Due today" value={self.dueToday} icon={CalendarClock} variant="orange" to="/team/kpi/dueToday?person=self" />
              <KpiStripCard label="Overdue" value={self.overdue} icon={AlertTriangle} variant="red" to="/team/kpi/overdue?person=self" />
              <KpiStripCard label="No Action Alert" value={self.noActionLeads} icon={BellRing} variant="red" to="/team/kpi/noAction?person=self" />
              <KpiStripCard label="Converted" value={self.convertedLeads} icon={TrendingUp} variant="emerald" to="/team/kpi/converted?person=self" />
            </div>
          </section>
        );
      })()}

      {/* Partial failure banners */}
      {(followUpError || scheduledError || roadshowError) && !error && (
        <div className="space-y-2">
          {followUpError && (
            <div className="flex items-center gap-3 bg-amber-50 border border-amber-200 rounded-[12px] px-5 py-3 text-amber-800">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <p className="text-[12px] font-medium">{followUpError} Scheduled activities may still be available.</p>
            </div>
          )}
          {scheduledError && (
            <div className="flex items-center gap-3 bg-amber-50 border border-amber-200 rounded-[12px] px-5 py-3 text-amber-800">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <p className="text-[12px] font-medium">{scheduledError} Follow-ups may still be available.</p>
            </div>
          )}
          {roadshowError && canViewRoadshows && (
            <div className="flex items-center gap-3 bg-amber-50 border border-amber-200 rounded-[12px] px-5 py-3 text-amber-800">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <p className="text-[12px] font-medium">{roadshowError}</p>
            </div>
          )}
        </div>
      )}

      {forbidden ? (
        <NoAccessYet
          module="the Daily Workbench"
          hint="Follow-ups and the task calendar both read the leads module, which your role cannot see yet."
        />
      ) : error && (
        <div className="flex items-center justify-between gap-4 bg-red-50 border border-red-200 rounded-[12px] px-5 py-4">
          <div className="flex items-center gap-3 text-red-700">
            <AlertTriangle className="w-5 h-5" />
            <div>
              <p className="text-sm font-semibold">{error}</p>
              <p className="text-xs text-red-500 mt-0.5">Please try again.</p>
            </div>
          </div>
          <button type="button" onClick={() => void load()} className="ep-btn ep-btn-danger">
            Retry
          </button>
        </div>
      )}

      {forbidden ? null : loading ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="ep-card animate-pulse" style={{ minHeight: 118 }}>
                <div className="h-3 w-24 bg-stone-100 rounded mb-4" />
                <div className="h-7 w-20 bg-stone-100 rounded" />
              </div>
            ))}
          </div>
          <div className="ep-card space-y-3 animate-pulse">
            <div className="h-4 w-32 bg-stone-100 rounded" />
            <div className="h-10 bg-stone-100 rounded-[10px]" />
            <div className="h-16 bg-stone-100 rounded-[10px]" />
            <div className="h-16 bg-stone-100 rounded-[10px]" />
          </div>
        </div>
      ) : (
        <>
          {/* Daily Summary — visible on phones too (Batch 2,
              E8-3: the board's workbench opens with these tiles;
              they were desktop-only). Two columns on phones like
              the board; the tile set and labels are unchanged. */}
          <section className="ep-card">
            <div className="flex items-center justify-between mb-4">
              <h2 className="ep-cardhead" style={{ marginBottom: 0 }}>Daily Summary</h2>
              <span className="text-[11px] font-semibold text-stone-400 bg-stone-50 px-2.5 py-1 rounded-full border border-stone-100">{todayYmd}</span>
            </div>
            <div className={cn('grid grid-cols-2 md:grid-cols-3 gap-3', canViewRoadshows ? 'lg:grid-cols-7' : 'lg:grid-cols-6')}>
              <SummaryCard label="Overdue Follow-ups" value={String(summary.overdue)} icon={AlertTriangle} variant="red" sub="Due before today" />
              <SummaryCard label="Calls Today" value={String(summary.callsToday)} icon={Phone} variant="blue" />
              <SummaryCard label="Meetings Today" value={String(summary.meetingsToday)} icon={Video} variant="orange" sub={summary.meetingTimes || undefined} />
              <SummaryCard label="Follow-ups Today" value={String(summary.followUpsToday)} icon={History} variant="emerald" />
              <SummaryCard label="Tasks Today" value={String(summary.tasksToday)} icon={ClipboardCheck} variant="olive" />
              {canViewRoadshows && (
                <SummaryCard label="Roadshows Today" value={String(summary.roadshowsToday)} icon={MapPinned} variant="slate" sub={summary.firstRoadshowLabel || 'Open roadshows'} />
              )}
              <SummaryCard
                label="Completed Today"
                value={summary.completedTodayUnavailable ? '—' : String(summary.completedToday)}
                icon={CheckCircle2}
                variant="slate"
                sub={summary.completedTodayUnavailable ? 'Unavailable' : 'Scheduled completed'}
              />
            </div>
          </section>

          {/* Quick Filters */}
          {canViewRoadshows && roadshowsToday.length > 0 && (
            <section className="ep-card" aria-label="Roadshows today">
              <div className="mb-3 flex items-center justify-between gap-3">
                <h2 className="text-sm font-bold text-stone-800">
                  Roadshows today
                  <span className="ep-pill" data-roadshow-count={roadshowsToday.length}>
                    {roadshowsToday.length}
                  </span>
                </h2>
                <Link to="/roadshows" className="text-xs font-semibold text-[#756c1b] hover:underline">View all</Link>
              </div>
              <div className="space-y-2">
                {roadshowsToday.map(roadshow => (
                  <Link key={roadshow.id} to="/roadshows" className="flex min-h-14 items-center gap-3 rounded-lg border border-stone-100 bg-[#FFFCF8] px-3 py-2 hover:border-[#978C21]/30">
                    <MapPinned className="h-4 w-4 shrink-0 text-[#756c1b]" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-stone-800">{roadshow.organization}</span>
                      <span className="block truncate text-xs text-stone-500">{roadshow.location} · {formatDhakaDue(roadshow.scheduledAt)}</span>
                    </span>
                    <span className="ep-pill orange">{roadshow.status === 'reschedule' ? 'Rescheduled' : 'Pending'}</span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-stone-400" />
                  </Link>
                ))}
              </div>
            </section>
          )}

          {/* Execution Queue */}
          <section className="ep-card">
            <div className="flex items-end justify-between gap-4 mb-4">
              <div>
                {/* E8-6 (Batch 2): one heading on every width —
                    the board's "Execution Queue". E8-7: the
                    "{N} items" pill is gone. */}
                <h2 className="ep-cardhead" style={{ marginBottom: 0 }}>Execution Queue</h2>
                <p className="hidden md:block text-[12px] text-stone-500 mt-1.5 leading-relaxed">Overdue follow-ups first, then today's work by scheduled time. Tomorrow does not enter this queue.</p>
              </div>
            </div>

            {workItems.length === 0 ? (
              <div className="ep-empty" style={{ padding: '48px 24px' }}>
                <div className="w-12 h-12 rounded-full bg-white border border-stone-100 flex items-center justify-center mx-auto mb-4">
                  <CheckCircle2 className="w-6 h-6 text-emerald-500" />
                </div>
                <h3 className="text-sm font-bold text-stone-700">You're clear for today</h3>
                <p className="text-[12px] text-stone-500 mt-2 max-w-md mx-auto">No overdue follow-ups or scheduled activities are currently due.</p>
                <Link to="/task-calendar" className="inline-flex items-center gap-1.5 mt-4 text-xs font-semibold text-[#978C21] hover:underline">
                  Open Calendar <ChevronRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            ) : (
              <div className="lf-queue-list">
                {workItems.map(item => {
                  const meta = TYPE_META[item.type];
                  const Icon = meta.icon;
                  const isSelected = selectedKey === item.key;
                  const itemStatus = item.source === 'scheduled'
                    ? String((item.raw as ScheduledActivity).status || 'Scheduled')
                    : item.overdue ? 'Overdue' : 'Due today';
                  return (
                    <div
                      key={item.key}
                      className={cn(
                        'lf-mobile-lead-row flex-wrap',
                        item.overdue && 'lf-mobile-lead-row--overdue',
                        isSelected && 'bg-[#FDFCF7]',
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedKey(isSelected ? null : item.key)}
                        aria-expanded={isSelected}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                      >
                        <span className="lf-mobile-lead-avatar" aria-hidden="true">
                          <Icon className="h-[17px] w-[17px]" />
                        </span>
                        <span className="lf-mobile-lead-copy">
                          <strong>{item.leadName}</strong>
                          {/* E8-8 (Batch 2): the board's sub-line is
                              type — title/product, with the due
                              time kept after it. */}
                          <small>
                            {meta.label}
                            {(() => {
                              const detail = item.source === 'follow_up'
                                ? (item.raw as FollowUpQueueItem).product
                                : item.title;
                              return detail ? ` — ${detail}` : '';
                            })()}
                            {' · '}{formatDhakaDue(item.scheduledAt || '')}
                          </small>
                          <span className="lf-mobile-lead-status">{itemStatus}</span>
                          <LeadSlaChip sla={item.sla} className="mt-1 self-start" />
                        </span>
                      </button>
                      {/* Quick status update from the queue (the lead only, not the
                          scheduled activity) — gated on the same leads.edit grant. */}
                      {canEditScheduled && (
                        <Link
                          to={`/leads/${encodeURIComponent(item.leadId)}/update`}
                          className="lf-row-action lf-row-action--primary"
                          aria-label={`Update status for ${item.leadName}`}
                          title="Update status"
                        >
                          <Target size={17} />
                        </Link>
                      )}
                      <button
                        type="button"
                        className="lf-row-action"
                        onClick={() => setSelectedKey(isSelected ? null : item.key)}
                        aria-expanded={isSelected}
                        aria-label={isSelected ? 'Hide details' : 'Show details'}
                        title="Details"
                      >
                        <ChevronRight className={cn('transition-transform', isSelected && 'rotate-90')} size={19} aria-hidden="true" />
                      </button>
                      {isSelected && (
                        <div className="basis-full border-t border-stone-100 pt-3">
                          {item.title ? <p className="text-xs font-medium text-stone-700">{item.title}</p> : null}
                          <p className="mt-1 text-xs text-stone-600">{meta.label} · {itemStatus} · {formatDhakaDue(item.scheduledAt || '')}</p>
                          {item.leadStatus ? <p className="mt-1 text-xs text-stone-500">Lead status · {item.leadStatus}</p> : null}
                          {item.assigneeName ? <p className="mt-1 text-xs text-stone-500">Assigned to · {item.assigneeName}</p> : null}
                          <Link
                            to={`/leads/${encodeURIComponent(item.leadId)}`}
                            className="mt-3 inline-flex min-h-9 items-center gap-1.5 text-xs font-semibold text-[#756c1b]"
                          >
                            View lead <ChevronRight className="h-3.5 w-3.5" />
                          </Link>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Selected Item / Quick Action Area */}
          {selectedItem && (
            <section className="ep-card" style={{ borderColor: '#c9d29a' }}>
              <div className="flex items-center justify-between mb-4">
                <h3 className="ep-cardhead" style={{ marginBottom: 0 }}>Quick Actions</h3>
                <button type="button" onClick={() => setSelectedKey(null)} className="p-1.5 rounded-full hover:bg-stone-50 border border-stone-100">
                  <X className="w-4 h-4 text-stone-400" />
                </button>
              </div>
              <div className="flex flex-col md:flex-row gap-6">
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-stone-800">{selectedItem.leadName}</p>
                  <p className="text-[12px] text-stone-500 mt-1">
                    {TYPE_META[selectedItem.type].label} · {formatDhakaDue(selectedItem.scheduledAt || '')}
                    {selectedItem.title ? ` · ${selectedItem.title}` : ''}
                    {selectedItem.leadStatus ? ` · ${selectedItem.leadStatus}` : ''}
                  </p>
                  {selectedItem.overdue && (
                    <p className="text-[11px] font-bold text-red-600 mt-2 inline-flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      Overdue — due {formatDhakaDue(selectedItem.scheduledAt || '')}
                    </p>
                  )}
                  {selectedItem.assigneeName && (
                    <p className="text-[11px] text-stone-400 mt-2">Assignee: {selectedItem.assigneeName}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Link
                    to={`/leads/${encodeURIComponent(selectedItem.leadId)}`}
                    className="ep-btn ep-btn-primary"
                  >
                    Open Lead <ExternalLink className="w-3.5 h-3.5" />
                  </Link>
                  <WhatsAppAction mobile={selectedMobile} name={selectedItem.leadName} />
                  {selectedItem.leadQuality && (
                    <LeadQualityBadge quality={selectedItem.leadQuality} />
                  )}
                  {selectedItem.source === 'scheduled' && canEditScheduled && (
                    <>
                      <button
                        type="button"
                        disabled={actionLoading === selectedItem.key}
                        onClick={() => void handleComplete(selectedItem)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[10px] bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 transition-colors"
                      >
                        {actionLoading === selectedItem.key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                        Complete
                      </button>
                      <button
                        type="button"
                        disabled={actionLoading === selectedItem.key}
                        onClick={() => void handleCancel(selectedItem)}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-[10px] bg-white border border-amber-200 text-amber-700 hover:bg-amber-50 text-xs font-bold disabled:opacity-50 transition-colors"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(selectedItem)}
                        className="ep-btn"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        Edit / Reschedule
                      </button>
                    </>
                  )}
                </div>
              </div>
            </section>
          )}

          {/* Completed Today summary (optional) */}
          {completedToday.length > 0 && (
            <section className="ep-card">
              <h3 className="ep-cardhead">Completed Today</h3>
              <p className="text-[11px] text-stone-500 mb-3">Scheduled activities completed today in Asia/Dhaka (authoritative completed_at). Historical lead_activities are immutable; this counts planned work marked completed.</p>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {completedToday.slice(0, 8).map(sa => (
                  <div key={sa.id} className="flex items-center justify-between gap-3 px-3 py-2 rounded-[10px] border border-stone-100 bg-[#FFFCF8]">
                    <span className="text-xs font-semibold text-stone-700 truncate">{sa.leadCustomerName || sa.title || sa.activityType}</span>
                    <span className="ep-pill">Completed</span>
                  </div>
                ))}
              </div>
              {completedToday.length > 8 && <p className="text-[11px] text-stone-400 mt-2">+{completedToday.length - 8} more</p>}
            </section>
          )}

          {/* Tomorrow Preview (lightweight counts) */}
          <section className="ep-card">
            <div className="flex items-center justify-between mb-4">
              <h3 className="ep-cardhead" style={{ marginBottom: 0 }}>Tomorrow Preview</h3>
              <Link to="/task-calendar" className="inline-flex items-center gap-1 text-xs font-semibold text-[#978C21] hover:underline">
                Open Calendar <ChevronRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            <div className={cn('grid grid-cols-2 gap-3', canViewRoadshows ? 'md:grid-cols-5' : 'md:grid-cols-4')}>
              <div className="rounded-[10px] border border-stone-100 bg-[#FFFCF8] px-4 py-3 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-stone-500">Calls</span>
                <span className="text-sm font-bold text-brand-text">{tomorrowSummary.calls}</span>
              </div>
              <div className="rounded-[10px] border border-stone-100 bg-[#FFFCF8] px-4 py-3 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-stone-500">Meetings</span>
                <span className="text-sm font-bold text-brand-text">{tomorrowSummary.meetings}</span>
              </div>
              <div className="rounded-[10px] border border-stone-100 bg-[#FFFCF8] px-4 py-3 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-stone-500">Follow-ups</span>
                <span className="text-sm font-bold text-brand-text">{tomorrowSummary.followUps}</span>
              </div>
              <div className="rounded-[10px] border border-stone-100 bg-[#FFFCF8] px-4 py-3 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-stone-500">Tasks</span>
                <span className="text-sm font-bold text-brand-text">{tomorrowSummary.tasks}</span>
              </div>
              {canViewRoadshows && (
                <div className="rounded-[10px] border border-stone-100 bg-[#FFFCF8] px-4 py-3 flex items-center justify-between" data-roadshow-count={tomorrowSummary.roadshows}>
                  <span className="text-[11px] font-semibold text-stone-500">Roadshows</span>
                  <span className="text-sm font-bold text-brand-text">{tomorrowSummary.roadshows}</span>
                </div>
              )}
            </div>
            {canViewRoadshows && roadshowsTomorrow.length > 0 && (
              <div className="mt-4 border-t border-stone-100 pt-4">
                <h4 className="mb-2 text-xs font-semibold text-stone-700">Roadshows tomorrow</h4>
                <div className="space-y-2">
                  {roadshowsTomorrow.map(roadshow => (
                    <Link key={roadshow.id} to="/roadshows" className="flex min-h-12 items-center gap-3 rounded-lg border border-stone-100 bg-[#FFFCF8] px-3 py-2 hover:border-[#978C21]/30">
                      <MapPinned className="h-4 w-4 shrink-0 text-[#756c1b]" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-semibold text-stone-800">{roadshow.organization}</span>
                        <span className="block truncate text-[11px] text-stone-500">{roadshow.location} · {formatDhakaDue(roadshow.scheduledAt)}</span>
                      </span>
                      <span className="text-[10px] font-semibold text-stone-500">{roadshow.status === 'reschedule' ? 'Rescheduled' : 'Pending'}</span>
                    </Link>
                  ))}
                </div>
              </div>
            )}
            <p className="text-[11px] text-stone-400 mt-3">Today remains the core workbench. Task Calendar is the detailed planning view.</p>
          </section>
        </>
      )}

      {/* Edit Modal */}
      {editing && (
        <div className="fixed inset-0 bg-slate-900/30 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="ep-card w-full max-w-md overflow-hidden animate-slideUp" style={{ padding: 0 }}>
            <div className="px-6 py-4 border-b border-stone-100 flex items-center justify-between">
              <h4 className="text-sm font-black uppercase tracking-widest text-stone-700">Edit Activity</h4>
              <button type="button" onClick={() => setEditing(null)} className="p-1.5 rounded-full hover:bg-stone-50">
                <X className="w-4 h-4 text-stone-400" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <label className="space-y-1.5 block">
                <span className="text-[11px] font-semibold text-stone-500">Title</span>
                <input type="text" value={editForm.title} onChange={e => setEditForm({ ...editForm, title: e.target.value })} className="ep-input" />
              </label>
              <label className="space-y-1.5 block">
                <span className="text-[11px] font-semibold text-stone-500">Scheduled At</span>
                <DateField mode="datetime" value={editForm.scheduledAt} onChange={scheduledAt => setEditForm({ ...editForm, scheduledAt })} className="ep-input" />
              </label>
              <label className="space-y-1.5 block">
                <span className="text-[11px] font-semibold text-stone-500">Remarks</span>
                <textarea value={editForm.remarks} onChange={e => setEditForm({ ...editForm, remarks: e.target.value })} rows={3} className="ep-input" style={{ resize: 'none' }} />
              </label>
            </div>
            <div className="px-6 py-4 bg-[#FFFCF8] border-t border-stone-100 flex justify-end gap-2">
              <button type="button" onClick={() => setEditing(null)} className="ep-btn">Cancel</button>
              <button
                type="button"
                disabled={!!actionLoading}
                onClick={() => void handleEditSave()}
                className="ep-btn ep-btn-primary"
              >
                {actionLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                Save
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
