import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Search,
  Filter,
  Download,
  ChevronRight,
  XCircle,
  RefreshCw,
  Target,
  Trash2,
  UserCog,
} from 'lucide-react';
import { cn } from '../../../lib/utils';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuthStore } from '../../auth/store/authStore';
import { Lead, LeadQuality, LeadStatus } from '../../shared/types';
import { toast } from 'sonner';
import { leadService, type LeadExportScope, type LeadExportBasis } from '../services/leadService';
import { localDb } from '../../../services/localDb';
import { CacheFreshness } from '../../shared/components/CacheFreshness';
import { settingsService } from '../../../services/settingsService';
import AdvancedFilterPanel from '../../shared/components/AdvancedFilterPanel';
import { EnterprisePageHeader } from '../../workspace/components/EnterprisePrimitives';
import { usePermissions } from '../../shared/hooks/usePermissions';
import { useCallerTeam } from '../../team/hooks/useCallerTeam';
import { downlineOf, getSelfPerson } from '../../team/services/teamOverviewService';
import { useEnterpriseDisplayRole } from '../../../layouts/enterpriseDisplayRole';
import {
  groupLeadsByTl,
  leadCreatorEmployeeId,
  myLeadsFor,
  teamLeadsForRole,
} from '../../workspace/utils/teamWorkspaceData';
import { useCanReassign } from '../hooks/useCanReassign';
import ReassignLeadDialog from '../components/ReassignLeadDialog';
import RequestDeleteDialog from '../components/RequestDeleteDialog';
import DirectDeleteDialog from '../components/DirectDeleteDialog';
import BulkReassignDialog from '../components/BulkReassignDialog';
import BulkDeleteDialog from '../components/BulkDeleteDialog';
import { LeadQuickViewModal } from '../components/LeadQuickViewModal';
import { getLeadStatusColorClasses, getLeadStatusOrder } from '../../workflow/utils/leadStatusMeta';
import {
  COLUMN_SORT_SELECT_VALUE,
  CREATED_PRESET_LABELS,
  applyColumnFilters,
  columnSortLabel,
  distinctColumnValues,
  hasActiveColumnFilters,
  nextColumnSort,
  sortLeadsByColumn,
  toggleFilterValue,
  type ColumnFilters,
  type ColumnSort,
  type ColumnSortKey,
  type CreatedPreset,
} from '../utils/leadColumnSort';
import { lastActivityLabel, nextFollowUpDateLabel } from '../utils/leadAging';
import { dhakaDayKey, formatDhakaShort } from '../../workspace/utils/enterpriseData';
import { isTerminalStatus } from '../../workspace/utils/agentWorkspaceData';
import type { TeamOverviewPerson } from '../../team/services/teamOverviewService';
import type { TlLeadGroup } from '../../workspace/utils/teamWorkspaceData';
import { downloadBlob } from '../../shared/utils/downloadBlob';
import { Link } from 'react-router-dom';
import DateField from '../../shared/components/DateField';

const getStatusColor = (status: string) => getLeadStatusColorClasses(status);

/** Priority pill tone (Priority is a configurable metadata list,
    so anything outside High/Medium falls back to the default). */
const getPriorityTone = (priority: string): string => {
  const p = String(priority || '').toLowerCase();
  if (p === 'high') return 'red';
  if (p === 'medium') return 'orange';
  return '';
};

/**
 * Manager TL-group rows (2026-11-20, Mahadi: the Manager FIRST
 * sees data grouped by Team Lead; board rows since Role
 * Redesign Batch 4, audit M4-12). One row per TL: avatar, name,
 * member count, lead count, open/converted split. Clicking
 * drills to that TL's member-wise data (?tl=).
 */
function ManagerTlGroups(props: { groups: TlLeadGroup[]; people: TeamOverviewPerson[] }) {
  const { groups, people } = props;
  if (groups.length === 0) {
    return <p className="ep-empty">No team leads in scope yet.</p>;
  }
  return (
    <div className="ep-card">
      <div className="ep-member-list">
        {groups.map(group => {
          const memberCount = 1 + downlineOf(people, group.tl.employeeId).length;
          const open = group.leads.filter(l => !isTerminalStatus(l.currentStatus)).length;
          const converted = group.leads.filter(l => l.currentStatus === 'Converted').length;
          return (
            <Link
              key={group.tl.employeeId}
              to={`/leads?tl=${encodeURIComponent(group.tl.employeeId)}`}
              className="ep-member-row"
              aria-label={`Open ${group.tl.name}'s team leads`}
            >
              <span className="ep-miniavatar" aria-hidden="true">
                {String(group.tl.name || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?'}
              </span>
              <span className="ep-member-copy">
                <strong>{group.tl.name}</strong>
                <small>
                  {group.tl.designation || group.tl.roleName || 'Team Lead'}
                  {` · ${memberCount} member${memberCount === 1 ? '' : 's'} · ${group.leads.length} lead${group.leads.length === 1 ? '' : 's'} · ${open} open · ${converted} converted`}
                </small>
              </span>
              <span className="ep-member-pct">→</span>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Manager member-wise rows for one TL (the second drill-down
 * level): each member's lead count, clicking through to their
 * leads in the standard table (?tl= + ?member=).
 */
function ManagerTlMembers(props: {
  tl: TeamOverviewPerson;
  members: Array<{ person: TeamOverviewPerson; leads: Lead[] }>;
}) {
  const { tl, members } = props;
  return (
    <div className="ep-card">
      <div className="ep-cardhead">
        <div>
          <h3>{tl.name}&rsquo;s team</h3>
          <div className="ep-muted">{members.length} member{members.length === 1 ? '' : 's'} · click a member to see their leads</div>
        </div>
        <Link className="ep-viewall" to="/leads">← All teams</Link>
      </div>
      {members.length === 0 ? (
        <p className="ep-empty">No members in this team yet.</p>
      ) : (
        <div className="ep-member-list">
          {members.map(({ person, leads }) => {
            const converted = leads.filter(l => l.currentStatus === 'Converted').length;
            return (
              <Link
                key={person.userId}
                to={`/leads?tl=${encodeURIComponent(tl.employeeId)}&member=${encodeURIComponent(person.employeeId)}`}
                className="ep-member-row"
                aria-label={`Open ${person.name}'s leads`}
              >
                <span className="ep-miniavatar" aria-hidden="true">
                  {String(person.name || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?'}
                </span>
                <span className="ep-member-copy">
                  <strong>{person.name}</strong>
                  <small>
                    {person.designation || person.roleName || 'Team member'}
                    {` · ${leads.length} lead${leads.length === 1 ? '' : 's'} · ${converted} converted`}
                  </small>
                </span>
                <span className="ep-member-pct">→</span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * Sortable desktop table header cell (2026-11-23). The label is a
 * real button (keyboard accessible); the active column shows ↑/↓.
 * Source / Owner / Created also carry a funnel button that opens
 * the column filter panel — Priority / Stage / Lead deliberately
 * have NO funnel: their quick filters already exist above the
 * table (the PRIORITY dropdown, the status chips, the search box).
 */
function ColumnHeader(props: {
  label: string;
  sortKey: ColumnSortKey;
  columnSort: ColumnSort | null;
  onSort: (key: ColumnSortKey) => void;
  filter?: {
    activeCount: number;
    isOpen: boolean;
    onToggle: (e: React.MouseEvent<HTMLButtonElement>) => void;
  };
}) {
  const { label, sortKey, columnSort, onSort, filter } = props;
  const active = columnSort?.key === sortKey;
  return (
    <th>
      <span className="inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => onSort(sortKey)}
          aria-label={`Sort by ${label}`}
          title={`Sort by ${label}`}
          className={cn(
            'inline-flex items-center gap-1 bg-transparent border-0 p-0 cursor-pointer uppercase tracking-[0.06em] font-bold text-inherit',
            active ? 'text-[#817719]' : 'hover:text-[#817719]',
          )}
        >
          {label}
          {active && <span aria-hidden="true">{columnSort.dir === 'asc' ? '↑' : '↓'}</span>}
        </button>
        {filter && (
          <button
            type="button"
            onClick={filter.onToggle}
            aria-label={`Filter by ${label}`}
            aria-expanded={filter.isOpen}
            title={`Filter by ${label}`}
            className={cn(
              'inline-flex items-center gap-0.5 rounded p-0.5 cursor-pointer bg-transparent border-0',
              filter.activeCount > 0 ? 'text-[#817719] bg-[#F7F5E9]' : 'text-slate-300 hover:text-slate-500',
            )}
          >
            <Filter size={12} aria-hidden="true" />
            {filter.activeCount > 0 && <span className="text-[9px] font-black leading-none">{filter.activeCount}</span>}
          </button>
        )}
      </span>
    </th>
  );
}

export default function LeadList(props: { scope?: 'default' | 'my' }) {
  const listScope = props.scope ?? 'default';
  const { user } = useAuthStore();
  const { role: displayRole, loading: displayLoading } = useEnterpriseDisplayRole();
  const [searchParams] = useSearchParams();
  const { canAccess } = usePermissions();
  const canEditLead = canAccess('lead_tracking', 'edit');
  const canExportLeads = canAccess('lead_tracking', 'export');
  // Reassign (2026-11-19, extended 2026-11-20, Mahadi): same hook
  // as Lead360 — Team Lead / Manager / Admin holding the
  // leads.assign grant; a plain Agent (or a super admin previewing
  // as Agent) never sees the button.
  const canReassign = useCanReassign();
  const callerTeam = useCallerTeam();
  const [reassignLead, setReassignLead] = useState<Lead | null>(null);

  // Delete request (migration 062): clicking the trash icon opens the
  // shared request dialog — it files a REQUEST for admin review, it
  // never deletes the lead at once. A pending lead shows a
  // "Delete requested" marker and the icon is disabled until the
  // admin reviews it.
  //
  // Admin direct delete (Mahadi, 2026-11-21): an ADMIN clicking the
  // trash icon gets the direct-delete dialog instead — no approval,
  // only a confirm click. The check is the REAL role (user.role),
  // not the display preview: a super admin previewing as Agent
  // still holds real admin authority, and the server enforces the
  // same real role — routing a previewing admin to the request
  // dialog would let them file a request they could then approve
  // themselves, exactly what Mahadi decided against.
  const isAdmin = ['ADMIN', 'SUPERADMIN'].includes(String(user?.role || '').toUpperCase());
  const [deleteTarget, setDeleteTarget] = useState<Lead | null>(null);

  const markDeleteRequested = (leadId: string) => {
    setLeads(prev => prev.map(l => (l.id === leadId ? { ...l, deleteRequested: true } : l)));
  };

  const removeDeletedLead = (leadId: string) => {
    setLeads(prev => prev.filter(l => l.id !== leadId));
  };

  // Bulk selection (2026-11-22, Mahadi): mark one or more leads
  // and reassign or delete them in bulk. The selection survives
  // filter changes (it holds lead ids, not row positions); only a
  // bulk action, Clear, or the lead disappearing from the list
  // (pruned in loadLeads) empties it. The bulk bar renders only
  // while the set is non-empty.
  const [selectedLeadIds, setSelectedLeadIds] = useState<Set<string>>(new Set());
  const [bulkReassignOpen, setBulkReassignOpen] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const selectedCount = selectedLeadIds.size;
  const toggleLeadSelected = (leadId: string) => {
    setSelectedLeadIds(prev => {
      const next = new Set(prev);
      if (next.has(leadId)) next.delete(leadId);
      else next.add(leadId);
      return next;
    });
  };
  const clearSelection = () => setSelectedLeadIds(new Set());
  const location = useLocation();
  const navigate = useNavigate();
  // Instant-load (Mahadi 2026-12-09): seed from the identity-keyed
  // lead mirror so the list paints on the first frame; loadLeads
  // revalidates behind it and the freshness line says how old the
  // painted rows are until fresh data lands.
  const leadSeedRef = useRef<{ leads: Lead[]; seeded: boolean; cachedAt: number | null } | null>(null);
  if (leadSeedRef.current === null) {
    leadSeedRef.current = user
      ? { leads: localDb.getLeads(), seeded: localDb.hasCachedLeads(), cachedAt: localDb.getLeadsCachedAt() }
      : { leads: [], seeded: false, cachedAt: null };
  }
  const [leads, setLeads] = useState<Lead[]>(leadSeedRef.current.leads);
  const [leadsSeeded, setLeadsSeeded] = useState(leadSeedRef.current.seeded);
  const [leadsUpdatedAt, setLeadsUpdatedAt] = useState<number | null>(leadSeedRef.current.cachedAt);
  const [leadsRefreshing, setLeadsRefreshing] = useState(false);
  const [advancedFilteredLeads, setAdvancedFilteredLeads] = useState<Lead[]>([]);
  const [sortLogic, setSortLogic] = useState<'Recency' | 'Economic Potential' | 'Priority Status' | 'Quality: High to Low' | 'Quality: Low to High'>('Recency');
  // Column sort + filter (2026-11-23, Mahadi: per-column Filter By
  // / Sort By on the desktop table — a user asked for it). While
  // columnSort is set it OVERRIDES sortLogic in the sort pipeline;
  // choosing any SORT BY preset clears it (handlePresetSortChange),
  // so the two controls never disagree. The filters combine (AND)
  // with every existing filter. Desktop table only — the mobile
  // rows have no column headers and are untouched.
  const [columnSort, setColumnSort] = useState<ColumnSort | null>(null);
  const [sourceFilter, setSourceFilter] = useState<string[]>([]);
  const [ownerFilter, setOwnerFilter] = useState<string[]>([]);
  const [createdFilter, setCreatedFilter] = useState<CreatedPreset>('all');
  // One filter panel open at a time; the anchor is the funnel
  // button's viewport rect (the panel is position: fixed — the
  // table wrapper scrolls, so an absolute panel would clip).
  const [openFilter, setOpenFilter] = useState<'source' | 'owner' | 'created' | null>(null);
  const [filterPanelAnchor, setFilterPanelAnchor] = useState<{ top: number; left: number } | null>(null);
  const columnFilters: ColumnFilters = useMemo(
    () => ({ sources: sourceFilter, owners: ownerFilter, created: createdFilter }),
    [sourceFilter, ownerFilter, createdFilter],
  );
  const hasColumnFilters = hasActiveColumnFilters(columnFilters);
  const handleColumnSort = (key: ColumnSortKey) => setColumnSort(prev => nextColumnSort(prev, key));
  const handlePresetSortChange = (value: string) => {
    if (value === COLUMN_SORT_SELECT_VALUE) return;
    setSortLogic(value as typeof sortLogic);
    setColumnSort(null);
  };
  const closeFilterPanel = () => {
    setOpenFilter(null);
    setFilterPanelAnchor(null);
  };
  const toggleFilterPanel = (key: 'source' | 'owner' | 'created', e: React.MouseEvent<HTMLButtonElement>) => {
    if (openFilter === key) {
      closeFilterPanel();
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    // Clamp the 240px panel inside the viewport's right edge.
    setFilterPanelAnchor({ top: rect.bottom + 6, left: Math.max(8, Math.min(rect.left, window.innerWidth - 248)) });
    setOpenFilter(key);
  };
  const clearAllColumnFilters = () => {
    setSourceFilter([]);
    setOwnerFilter([]);
    setCreatedFilter('all');
  };
  // Lead Quality band filter — compares the SERVER-computed band only.
  const [qualityBand, setQualityBand] = useState<string>('All');
  const [search, setSearch] = useState('');
  // Role Redesign Batch 2 (2026-12-05, audit E4-2): the board's
  // My Leads search bar is always visible on phones — the
  // open/close toggle is gone.
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [activeStatus, setActiveStatus] = useState('All');
  // Priority filter (Agent workspace rebuild, 2026-11-20): the
  // demo's "All priorities" dropdown. The stage filter stays the
  // status tabs above — one control per filter, no duplicate
  // "All stages" dropdown.
  const [priorityFilter, setPriorityFilter] = useState<string>('All');
  // The quick-view modal (demo screenshot 3): read-only, with a
  // path to the full Lead360 workspace and the update flow.
  const [quickViewLead, setQuickViewLead] = useState<Lead | null>(null);
  const [loading, setLoading] = useState(!leadSeedRef.current.seeded);
  const [statusOptions, setStatusOptions] = useState<string[]>([]);
  // FIX-2 scoped export dialog (server-built Excel workbook, leads.export).
  const [exportOpen, setExportOpen] = useState(false);
  const [exportScopes, setExportScopes] = useState<LeadExportScope[]>(['own']);
  const [exportMaxRows, setExportMaxRows] = useState(10000);
  const [exportScope, setExportScope] = useState<LeadExportScope>('own');
  const [exportBasis, setExportBasis] = useState<LeadExportBasis>('updated');
  const [exportFrom, setExportFrom] = useState('');
  const [exportTo, setExportTo] = useState('');
  const [exportBusy, setExportBusy] = useState(false);

  // FIX-1c — deep links (?leadId=, used by notifications and the Task
  // Calendar) land on the Lead 360 workspace, the same full-page format
  // every other lead entry point opens. The quick-view modal on this
  // page is read-only (a glance + links to Lead 360 and the update
  // flow); opening or editing a lead from this page still navigates
  // to /leads/:id, and status updates run through the Update page.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const leadId = params.get('leadId');
    if (leadId) {
      navigate(`/leads/${encodeURIComponent(leadId)}`, { replace: true });
    }
  }, [location.search, navigate]);

  // Lead Workspace intentionally has no assignment-management data load.
  // Ownership changes belong to Lead Pool; this page stays focused on
  // operational execution against the server-visible lead set.

  useEffect(() => {
    loadLeads();
    loadStatusOptions();
  }, [user]);

  // The open column-filter panel closes on Escape, on any scroll
  // (the anchor rect would go stale) and on resize; an outside
  // click is caught by the transparent overlay under the panel.
  useEffect(() => {
    if (!openFilter) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeFilterPanel(); };
    const onScrollOrResize = () => closeFilterPanel();
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [openFilter]);

  const loadLeads = async () => {
    if (!user) return;
    // Optimistic-shell first frame may precede auth hydration:
    // seed from the mirror as soon as identity is known.
    if (!leadsSeeded && localDb.hasCachedLeads()) {
      setLeads(localDb.getLeads());
      setLeadsSeeded(true);
      setLeadsUpdatedAt(localDb.getLeadsCachedAt());
      setLoading(false);
    }
    if (leadsSeeded || localDb.hasCachedLeads()) setLeadsRefreshing(true);
    else setLoading(true);
    try {
      // The API derives both identity and Data Visibility from the session.
      // Do not send a client-selected role or employee id to widen scope.
      const visibleLeads = await leadService.getLeads();
      setLeads(visibleLeads);
      setLeadsSeeded(true);
      setLeadsUpdatedAt(Date.now());
      // Prune the bulk selection to leads that still exist.
      setSelectedLeadIds(prev => {
        const alive = new Set(visibleLeads.map(l => String(l.id)));
        const next = new Set([...prev].filter(id => alive.has(id)));
        return next.size === prev.size ? prev : next;
      });
    } catch (err) {
      // A failed revalidation keeps the seeded list on screen; the
      // toast only fires when there is nothing cached to show.
      if (!leadsSeeded && !localDb.hasCachedLeads()) {
        toast.error('Failed to sync lead intelligence');
      }
    } finally {
      setLoading(false);
      setLeadsRefreshing(false);
    }
  };

  // Scope split (2026-11-20, Mahadi): the server-visible set is
  // narrowed client-side per display role — never widened.
  //   TL /leads      = members-only (+ own-created unassigned)
  //   TL /leads/my   = assigned-to-self OR created-by-self
  //   Manager /leads = downline, TL-grouped (see below)
  //   Admin /leads   = org-wide minus admin-assigned leads
  //   Agent /leads   = unchanged (server scope is own-only)
  // While the overview is still loading the list stays empty —
  // the page spinner covers that window (see the loading check
  // below), so no out-of-scope row ever flashes.
  const self = useMemo(
    () => (callerTeam.overview ? getSelfPerson(callerTeam.overview.people) : undefined),
    [callerTeam.overview],
  );
  const people = useMemo(() => callerTeam.overview?.people ?? [], [callerTeam.overview]);
  const peopleByUserId = useMemo(
    () => new Map(people.map(p => [p.userId, p])),
    [people],
  );
  const scopedLeads = useMemo(() => {
    if (!self) return [];
    if (listScope === 'my') return myLeadsFor(leads, people, self);
    return teamLeadsForRole(leads, people, self, displayRole);
  }, [leads, people, self, listScope, displayRole]);

  // Manager drill-down (2026-11-20, Mahadi: Manager → TL → member
  // → lead): ?tl=<empId> shows one TL's member-wise data;
  // ?member=<empId> shows that member's leads in the standard
  // table. A member's leads are the ones they own OR created.
  const tlParam = searchParams.get('tl');
  const memberParam = searchParams.get('member');
  const isManagerView = displayRole === 'manager' && listScope === 'default';
  const tlGroups = useMemo(
    () => (isManagerView && self ? groupLeadsByTl(scopedLeads, people, self) : []),
    [isManagerView, scopedLeads, people, self],
  );
  const selectedTlGroup = useMemo(
    () => tlGroups.find(g => String(g.tl.employeeId).toUpperCase() === String(tlParam || '').toUpperCase()),
    [tlGroups, tlParam],
  );
  const selectedMember = useMemo(
    () => people.find(p => String(p.employeeId).toUpperCase() === String(memberParam || '').toUpperCase()),
    [people, memberParam],
  );
  const memberFilteredLeads = useMemo(() => {
    if (!memberParam) return scopedLeads;
    const memberId = String(memberParam).toUpperCase();
    return scopedLeads.filter(lead =>
      String(lead.assignedTo || '').toUpperCase() === memberId
      || leadCreatorEmployeeId(lead, peopleByUserId) === memberId
    );
  }, [scopedLeads, memberParam, peopleByUserId]);
  const memberLeadIds = useMemo(
    () => new Set(memberFilteredLeads.map(l => String(l.id))),
    [memberFilteredLeads],
  );
  // Which Manager view renders: 'groups' (TL cards), 'members'
  // (one TL's member rows), null (the standard table).
  const managerGroupView: 'groups' | 'members' | null = !isManagerView
    ? null
    : memberParam
      ? null
      : tlParam
        ? 'members'
        : 'groups';
  const selectedTlMembers = useMemo(() => {
    if (!selectedTlGroup) return [];
    const tl = selectedTlGroup.tl;
    const members = [tl, ...downlineOf(people, tl.employeeId)];
    return members.map(person => {
      const memberId = String(person.employeeId).toUpperCase();
      const memberLeads = selectedTlGroup.leads.filter(lead =>
        String(lead.assignedTo || '').toUpperCase() === memberId
        || leadCreatorEmployeeId(lead, peopleByUserId) === memberId
      );
      return { person, leads: memberLeads };
    });
  }, [selectedTlGroup, people, peopleByUserId]);

  const DEFAULT_STATUS_LIST: LeadStatus[] = [
    'New',
    'Contacted',
    'No Response',
    'Busy',
    'Interested',
    'Follow-up Set',
    'Meeting Fixed',
    'Meeting Completed',
    'Pipeline Locked',
    'Converted',
    'Not Interested'
  ];
  const statusTabs = [
    'All',
    ...Array.from(new Set([
      ...(statusOptions.length ? statusOptions : DEFAULT_STATUS_LIST),
      ...memberFilteredLeads.map(lead => lead.currentStatus).filter(Boolean),
    ])),
  ];

  const loadStatusOptions = async () => {
    try {
      const res = await settingsService.getOptionsByType('FollowUpStatus');
      setStatusOptions(res && res.length > 0 ? res : DEFAULT_STATUS_LIST);
    } catch (err) {
      console.error(err);
      setStatusOptions(DEFAULT_STATUS_LIST);
    }
  };

  // Owner names for the table (Agent workspace rebuild): the roster
  // map resolves an assignee's employee ID to their name; the ID
  // itself is the fallback, and 'Unassigned' covers blank assignees.
  const ownerNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const person of callerTeam.overview?.people ?? []) {
      if (person.employeeId) map.set(String(person.employeeId).toUpperCase(), person.name);
    }
    if (user?.employeeId) map.set(String(user.employeeId).toUpperCase(), user.name);
    return map;
  }, [callerTeam.overview, user]);
  const ownerName = useCallback((lead: Lead): string => {
    if (!lead.assignedTo) return 'Unassigned';
    return ownerNameById.get(String(lead.assignedTo).toUpperCase()) || lead.assignedTo;
  }, [ownerNameById]);

  // Priority options come from the visible leads themselves (the
  // Priority list is configurable metadata, so no hardcoded set).
  const priorityOptions = useMemo(() => {
    const values = new Set<string>();
    for (const lead of memberFilteredLeads) if (lead.priority) values.add(lead.priority);
    return Array.from(values).sort((a, b) => a.localeCompare(b));
  }, [memberFilteredLeads]);

  const createdLabel = (lead: Lead): string => {
    if (!lead.creationDate) return '—';
    const created = new Date(lead.creationDate);
    if (Number.isNaN(created.getTime())) return '—';
    return dhakaDayKey(created) === dhakaDayKey(new Date())
      ? 'Today'
      : formatDhakaShort(lead.creationDate);
  };

  // Mobile row next-action text (Must Batch A): appended to the
  // existing small line — still client info + arrow only, no new
  // controls (PR #178). Terminal leads show nothing: no next date
  // is expected on a closed lead.
  const mobileNextText = (lead: Lead): string => {
    const date = nextFollowUpDateLabel(lead);
    if (date) return ` · Next ${date}`;
    return isTerminalStatus(lead.currentStatus) ? '' : ' · No next date';
  };

  // Pre-column-filter set: every EXISTING filter (advanced rules,
  // member drill-down, status chips, quality, priority, search) —
  // but NOT the column filters and NOT the sort yet. The distinct
  // Source/Owner options derive from this set so they stay
  // relevant to what the user already sees.
  const preColumnLeads = (() => {
    // Authoritative source of rules-filtered leads from dynamic query builder
    const baseList = advancedFilteredLeads.length > 0 || scopedLeads.length === 0 ? advancedFilteredLeads : scopedLeads;

    // Manager member drill-down: one member's leads only (the
    // advanced filter ran over the scoped set, so narrow here).
    const memberScoped = memberParam
      ? baseList.filter(lead => memberLeadIds.has(String(lead.id)))
      : baseList;

    // Narrow by server-computed Lead Quality band (never widens scope).
    const statusScoped = activeStatus === 'All'
      ? memberScoped
      : memberScoped.filter(lead => String(lead.currentStatus || '').toLowerCase() === activeStatus.toLowerCase());
    const qualityScoped =
      qualityBand === 'All'
        ? statusScoped
        : statusScoped.filter(lead => (lead.leadQuality as LeadQuality | undefined)?.band === qualityBand);
    const priorityScoped =
      priorityFilter === 'All'
        ? qualityScoped
        : qualityScoped.filter(lead => lead.priority === priorityFilter);

    // Filter using fast text search across demographics
    return priorityScoped.filter(lead => {
      const prospectName = String(lead.prospectName || '').toLowerCase();
      const mobile = String(lead.mobile || '');
      const mobileNum = String(lead.mobileNumber || '').toLowerCase();
      const leadId = String(lead.id || '').toLowerCase();
      const campaignName = String(lead.campaignName || '').toLowerCase();
      const areaVal = String(lead.area || '').toLowerCase();
      const sourceVal = String(lead.source || '').toLowerCase();
      const searchTerm = search.toLowerCase();

      const matchesRemarks = (lead.statusHistory || []).some(h =>
        String(h.remarks || '').toLowerCase().includes(searchTerm)
      );

      return prospectName.includes(searchTerm) ||
             mobile.includes(search) ||
             mobileNum.includes(search) ||
             leadId.includes(searchTerm) ||
             campaignName.includes(searchTerm) ||
             areaVal.includes(searchTerm) ||
             sourceVal.includes(searchTerm) ||
             matchesRemarks;
    });
  })();

  // Distinct column-filter options over the pre-column set (with
  // counts) — see leadColumnSort.ts.
  const sourceOptions = useMemo(
    () => distinctColumnValues(preColumnLeads, lead => lead.source || ''),
    [preColumnLeads],
  );
  const ownerOptions = useMemo(
    () => distinctColumnValues(preColumnLeads, lead => ownerName(lead)),
    [preColumnLeads, ownerName],
  );

  // The rendered list: column filters (AND) on top of every
  // existing filter, then the sort — the column sort while set,
  // else the SORT BY preset (the preset block below is unchanged
  // from before the column sort existed).
  const filteredLeads = useMemo(() => {
    const columnFiltered = applyColumnFilters(preColumnLeads, columnFilters, ownerName);
    if (columnSort) return sortLeadsByColumn(columnFiltered, columnSort, ownerName);
    // Apply sort criteria
    return [...columnFiltered].sort((a, b) => {
      if (sortLogic === 'Recency') {
        const keyA = new Date(a.timestamp || a.creationDate || 0).getTime();
        const keyB = new Date(b.timestamp || b.creationDate || 0).getTime();
        return keyB - keyA;
      } else if (sortLogic === 'Economic Potential') {
        const potA = (a.collectedNCP || 0) + (a.projectedNCP || 0);
        const potB = (b.collectedNCP || 0) + (b.projectedNCP || 0);
        return potB - potA;
      } else if (sortLogic === 'Priority Status') {
        return getLeadStatusOrder(b.currentStatus) - getLeadStatusOrder(a.currentStatus);
      } else if (sortLogic === 'Quality: High to Low' || sortLogic === 'Quality: Low to High') {
        // Sort by the SERVER-computed score (missing scores sort last).
        const scoreA = (a.leadQuality as LeadQuality | undefined)?.score;
        const scoreB = (b.leadQuality as LeadQuality | undefined)?.score;
        const valA = typeof scoreA === 'number' ? scoreA : -1;
        const valB = typeof scoreB === 'number' ? scoreB : -1;
        if (valA !== valB) return sortLogic === 'Quality: High to Low' ? valB - valA : valA - valB;
        const keyA = new Date(a.timestamp || a.creationDate || 0).getTime();
        const keyB = new Date(b.timestamp || b.creationDate || 0).getTime();
        return keyB - keyA;
      }
      return 0;
    });
  }, [preColumnLeads, columnFilters, columnSort, sortLogic, ownerName]);

  // Bulk selection, derived (state above): the selected lead
  // objects (for the dialogs) and the select-all helpers for the
  // desktop header checkbox — "all" means all VISIBLE (filtered)
  // rows; the list is not paginated, so that is the whole filtered
  // set. The selection itself is keyed by lead id, so it survives
  // filter changes.
  const selectedLeads = useMemo(
    () => leads.filter(l => selectedLeadIds.has(String(l.id))),
    [leads, selectedLeadIds],
  );
  const visibleLeadIds = useMemo(
    () => filteredLeads.map(l => String(l.id)),
    [filteredLeads],
  );
  const allVisibleSelected = visibleLeadIds.length > 0 && visibleLeadIds.every(id => selectedLeadIds.has(id));
  const someVisibleSelected = visibleLeadIds.some(id => selectedLeadIds.has(id));
  const toggleAllVisible = () => {
    setSelectedLeadIds(prev => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const id of visibleLeadIds) next.delete(id);
      } else {
        for (const id of visibleLeadIds) next.add(id);
      }
      return next;
    });
  };

  // FIX-2: the Export button opens the scoped-export dialog. The
  // workbook is built on the server (POST /api/leads/export) under
  // the caller's own visibility scope — this replaces the old
  // client-side CSV dump of whichever leads happened to be loaded.
  const openExportDialog = async () => {
    if (!canExportLeads) {
      toast.error('You do not have permission to export leads.');
      return;
    }
    setExportOpen(true);
    try {
      const options = await leadService.getLeadExportOptions();
      setExportScopes(options.scopes);
      setExportMaxRows(options.maxRows);
      if (!options.scopes.includes(exportScope)) setExportScope('own');
      if (!exportFrom) setExportFrom(options.defaults.from);
      if (!exportTo) setExportTo(options.defaults.to);
    } catch (err: any) {
      toast.error(err?.message || 'Could not load export options.');
    }
  };

  const runExport = async () => {
    if (exportFrom && exportTo && exportFrom > exportTo) {
      toast.error('The From date must not be after the To date.');
      return;
    }
    setExportBusy(true);
    try {
      const { blob, filename, leadCount, historyCount } = await leadService.exportLeads({
        scope: exportScope,
        basis: exportBasis,
        from: exportFrom || undefined,
        to: exportTo || undefined,
      });
      downloadBlob(filename, blob);
      setExportOpen(false);
      toast.success(`Exported ${leadCount} lead${leadCount === 1 ? '' : 's'} with ${historyCount} history events (Excel).`);
    } catch (err: any) {
      toast.error(err?.message || 'Export failed.');
    } finally {
      setExportBusy(false);
    }
  };

  if (!canAccess('lead_tracking', 'view')) {
    return (
      <div className="ep-page" style={{ maxWidth: 640 }}>
        <div className="ep-card" style={{ textAlign: 'center', marginTop: 48 }}>
          <h2 className="text-xl font-bold text-slate-800">Lead Workspace unavailable</h2>
          <p className="ep-muted" style={{ marginTop: 8 }}>Your current Feature Access does not include the Lead Workspace.</p>
        </div>
      </div>
    );
  }

  // My Leads is a Team Lead page only — every other role lands on
  // the standard list (the route gate cannot express a display-role
  // rule, so the page gates itself). Only once the display role
  // has settled — before that the derived role reads 'agent' and
  // a real TL would be bounced off their own page.
  if (listScope === 'my' && !displayLoading && displayRole !== 'teamLead') {
    return <Navigate to="/leads" replace />;
  }

  if ((loading && !leadsSeeded) || (callerTeam.loading && !callerTeam.overview) || (displayLoading && !callerTeam.overview)) {
    return (
      <div className="flex items-center justify-center min-h-[60vh]">
        <div className="flex flex-col items-center gap-4">
          <RefreshCw className="w-8 h-8 text-primary animate-spin" />
          <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Loading leads...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="ep-page">
      <EnterprisePageHeader
        path={listScope === 'my' ? '/leads/my' : '/leads'}
        actions={(
          <>
            {managerGroupView === null && (
            <div className="lf-mobile-lead-tools" aria-label="Lead search and filters">
              {/* E4-2 (Batch 2): no search toggle — the search bar
                  below is always visible on phones (board screen 4).
                  The filter toggle stays: it carries quality,
                  priority and sort (E4-3, behaviour). */}
              <button
                type="button"
                onClick={() => setMobileFiltersOpen((open) => !open)}
                className={cn('lf-mobile-lead-tool', mobileFiltersOpen && 'is-active')}
                aria-label={mobileFiltersOpen ? 'Close lead filters' : 'Filter leads'}
                aria-expanded={mobileFiltersOpen}
                aria-controls="mobile-lead-filters"
              >
                <Filter size={19} />
              </button>
            </div>
            )}
            <div className="lf-desktop-lead-actions flex items-center gap-2">
              {managerGroupView === null && (
              <button
                type="button"
                onClick={() => {
                  const panelBtn = document.getElementById('btn-advanced-filter-toggle');
                  if (panelBtn) {
                    panelBtn.click();
                    panelBtn.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  }
                }}
                className="ep-btn"
              >
                <Filter className="w-3.5 h-3.5" />
                Segment Matrix
              </button>
              )}
              {canExportLeads && (
                <button
                  type="button"
                  onClick={openExportDialog}
                  className="ep-btn ep-btn-primary"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export
                </button>
              )}
            </div>
          </>
        )}
      />
      <CacheFreshness updatedAt={leadsUpdatedAt} refreshing={leadsRefreshing} />

      {/* Manager drill-down views (2026-11-20): TL groups first,
          then one TL's members; the standard table renders only
          at the member level or for other roles. */}
      {managerGroupView === 'groups' && (
        <ManagerTlGroups groups={tlGroups} people={people} />
      )}
      {managerGroupView === 'members' && (
        selectedTlGroup ? (
          <ManagerTlMembers tl={selectedTlGroup.tl} members={selectedTlMembers} />
        ) : (
          <div className="ep-card" style={{ textAlign: 'center' }}>
            <p className="ep-muted">That team lead is not in your scope.</p>
            <Link className="ep-btn" to="/leads" style={{ marginTop: 12 }}>← All teams</Link>
          </div>
        )
      )}
      {isManagerView && memberParam && selectedMember && (
        <div style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="ep-btn"
            onClick={() => navigate(tlParam ? `/leads?tl=${encodeURIComponent(tlParam)}` : '/leads')}
          >
            ← Back to {tlParam && selectedTlGroup ? `${selectedTlGroup.tl.name}'s team` : 'all teams'}
          </button>
        </div>
      )}

      {managerGroupView === null && (
      <>
      {/* E4-2 (Batch 2): always visible on phones (CSS hides it
          on desktop, where the desktop controls carry search). */}
      <div className="lf-mobile-lead-search" id="mobile-lead-search">
        <Search className="lf-mobile-lead-search-icon" size={18} aria-hidden="true" />
        <input
          type="search"
          placeholder="Search name, phone or lead ID…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          aria-label="Search leads by name, phone, or lead ID"
        />
      </div>

      {mobileFiltersOpen && (
        <div className="lf-mobile-lead-filters" id="mobile-lead-filters">
          <label>
            <span>Lead quality</span>
            <select value={qualityBand} onChange={(e) => setQualityBand(e.target.value)}>
              <option value="All">All quality</option>
              <option value="Hot">Hot</option>
              <option value="Warm">Warm</option>
              <option value="Developing">Developing</option>
              <option value="Cold">Cold</option>
              <option value="Converted">Converted</option>
              <option value="Not Interested">Not interested</option>
            </select>
          </label>
          <label>
            <span>Priority</span>
            <select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)}>
              <option value="All">All priorities</option>
              {priorityOptions.map(priority => (
                <option key={priority} value={priority}>{priority}</option>
              ))}
            </select>
          </label>
          <label>
            <span>Sort leads</span>
            <select
              value={columnSort ? COLUMN_SORT_SELECT_VALUE : sortLogic}
              onChange={(e) => handlePresetSortChange(e.target.value)}
            >
              {columnSort && <option value={COLUMN_SORT_SELECT_VALUE}>{columnSortLabel(columnSort)}</option>}
              <option value="Recency">Most recent</option>
              <option value="Economic Potential">Economic potential</option>
              <option value="Priority Status">Priority status</option>
              <option value="Quality: High to Low">Quality: high to low</option>
              <option value="Quality: Low to High">Quality: low to high</option>
            </select>
          </label>
        </div>
      )}

      <div className="flex gap-2 overflow-x-auto border-b border-stone-100 pb-2" role="tablist" aria-label="Filter leads by status">
        {statusTabs.map(status => {
          const count = status === 'All'
            ? memberFilteredLeads.length
            : memberFilteredLeads.filter(lead => String(lead.currentStatus || '').toLowerCase() === status.toLowerCase()).length;
          const active = activeStatus === status;
          return (
            <button
              key={status}
              type="button"
              role="tab"
              aria-selected={active}
              aria-pressed={active}
              onClick={() => setActiveStatus(status)}
              className={cn(
                'inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold transition-colors',
                active
                  ? 'border-[#978C21] bg-[#978C21] text-white'
                  : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300 hover:bg-stone-50',
              )}
            >
              {status}
              <span className={cn('text-[10px]', active ? 'text-white/80' : 'text-stone-400')}>{count}</span>
            </button>
          );
        })}
      </div>

      {/* Advanced multi-criteria search and dynamic filtering builder */}
      <AdvancedFilterPanel 
        onFilterChange={setAdvancedFilteredLeads} 
        allLeads={scopedLeads}
        className={cn(
          'ep-card lf-lead-advanced-filters',
          mobileFiltersOpen && 'is-mobile-open',
        )}
        isOpen={mobileFiltersOpen}
        onOpenChange={setMobileFiltersOpen}
      />

      {/* Bulk action bar (2026-11-22): appears only while ≥1 lead
          is selected. Reassign follows the single-button gate
          (useCanReassign — Team Lead / Manager / Admin holding
          leads.assign); Delete is open to everyone on this page,
          like the single trash icon — the server enforces the
          per-role rule (admin direct-deletes, everyone else files
          requests). The bar sits OUTSIDE the mobile/desktop list
          slices, so the mobile row keeps its info + checkbox +
          arrow shape. */}
      {selectedCount > 0 && (
        <div className="lf-bulk-bar flex flex-wrap items-center gap-3 px-4 py-3 mb-4 rounded-xl border border-[#EAE7D6] bg-[#F7F5E9]" role="region" aria-label="Bulk actions">
          <span className="text-[13px] font-bold text-slate-800">{selectedCount} selected</span>
          <button
            type="button"
            onClick={clearSelection}
            className="ep-btn"
            aria-label="Clear selection"
          >
            Clear
          </button>
          <span className="flex-1" aria-hidden="true" />
          {canReassign && (
            <button
              type="button"
              onClick={() => setBulkReassignOpen(true)}
              className="ep-btn"
            >
              <UserCog className="w-3.5 h-3.5" />
              Reassign
            </button>
          )}
          <button
            type="button"
            onClick={() => setBulkDeleteOpen(true)}
            className="ep-btn"
            style={{ color: '#DC2626' }}
          >
            <Trash2 className="w-3.5 h-3.5" />
            Delete
          </button>
        </div>
      )}

      <div className="ep-card ep-tablecard">
        <div className="lf-desktop-lead-controls p-6 border-b border-slate-50 flex flex-col md:flex-row md:items-center gap-6">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
            <input 
              type="text" 
              placeholder="Search name, phone or lead ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="ep-search"
              style={{ width: '100%', paddingLeft: 36 }}
            />
          </div>
          <div className="flex items-center gap-4">
             <div className="h-10 w-px bg-slate-200 hidden md:block" />
            <label className="text-[10px] font-black text-slate-300 uppercase tracking-widest italic whitespace-nowrap">Priority</label>
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              title="Filter by priority"
              className="ep-select"
            >
              <option value="All">All priorities</option>
              {priorityOptions.map(priority => (
                <option key={priority} value={priority}>{priority}</option>
              ))}
            </select>
            <label className="text-[10px] font-black text-slate-300 uppercase tracking-widest italic whitespace-nowrap">Quality</label>
            <select
              value={qualityBand}
              onChange={(e) => setQualityBand(e.target.value)}
              title="Filter by server-computed Lead Quality band"
              className="ep-select"
            >
              <option value="All">All Quality</option>
              <option value="Hot">Hot</option>
              <option value="Warm">Warm</option>
              <option value="Developing">Developing</option>
              <option value="Cold">Cold</option>
              <option value="Converted">Converted</option>
              <option value="Not Interested">Not Interested</option>
            </select>
            <label className="text-[10px] font-black text-slate-300 uppercase tracking-widest italic whitespace-nowrap">Sort by</label>
            <select
              value={columnSort ? COLUMN_SORT_SELECT_VALUE : sortLogic}
              onChange={(e) => handlePresetSortChange(e.target.value)}
              className="ep-select"
            >
              {columnSort && <option value={COLUMN_SORT_SELECT_VALUE}>{columnSortLabel(columnSort)}</option>}
              <option value="Recency">Recency</option>
              <option value="Economic Potential">Economic Potential</option>
              <option value="Priority Status">Priority Status</option>
              <option value="Quality: High to Low">Quality: High to Low</option>
              <option value="Quality: Low to High">Quality: Low to High</option>
            </select>
          </div>
        </div>

        <div className="lf-mobile-lead-list" aria-label="Lead prospects">
  {filteredLeads.length > 0 ? filteredLeads.map((lead) => (
    <div key={lead.id} className="lf-mobile-lead-row">
      {/* Bulk selection (2026-11-22): a small checkbox at the row
          start. It sits OUTSIDE the open button (a checkbox inside
          a <button> is invalid HTML) and stops propagation, so
          tapping it marks the lead without opening Lead 360. */}
      <input
        type="checkbox"
        checked={selectedLeadIds.has(String(lead.id))}
        onChange={() => toggleLeadSelected(String(lead.id))}
        onClick={(e) => e.stopPropagation()}
        className="shrink-0 w-4 h-4 accent-[#978C21] cursor-pointer"
        aria-label={'Select ' + (lead.prospectName || 'lead')}
      />
      <button
        type="button"
        className="lf-mobile-lead-open"
        onClick={() => navigate('/leads/' + lead.id)}
        aria-label={'Open details for ' + (lead.prospectName || 'Unknown Prospect')}
      >
        <span className="lf-mobile-lead-avatar" aria-hidden="true">
          {String(lead.prospectName || 'U').trim().split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}
        </span>
        <span className="lf-mobile-lead-copy">
          <strong>{lead.prospectName || 'Unknown Prospect'}</strong>
          {/* E4-8 (Batch 2): the board's sub-line is product •
              next action. The next-action half keeps Must Batch
              A's dark-lead signal ("No next date"); a lead with
              no product falls back to its mobile so the line is
              never empty.
              T4-8 (Batch 3): on the TEAM list (Team Lead /
              Manager / Admin, default scope) the board's
              sub-line is product • assignee — the owner name
              joins the line; the Employee's own list and My
              Leads keep product • next action only.
              A4-8 (Batch 5): the Admin board's sub-line adds the
              area — product • assignee • area. */}
          <small>
            {lead.productName || lead.mobile || 'No mobile'}
            {displayRole !== 'agent' && listScope === 'default' ? ` • ${ownerName(lead)}` : ''}
            {displayRole === 'admin' && listScope === 'default' && lead.area ? ` • ${lead.area}` : ''}
            {mobileNextText(lead)}
          </small>
          {lead.deleteRequested && (
            <span className="text-[9px] font-black uppercase tracking-wider text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-sm self-start">Delete requested</span>
          )}
        </span>
        {/* E4-9/E4-10 (Batch 2): the status pill sits top-right,
            coloured per stage (board screen 4 + stage legend). */}
        <span className={cn('lf-mobile-lead-pill', getLeadStatusColorClasses(lead.currentStatus || 'New'))}>
          {lead.currentStatus || 'New'}
        </span>
      </button>
      {/* Mobile row: client info + arrow only (2026-11-21). The Update,
          Reassign and Delete-request buttons used to sit here too, but
          four 38px buttons ate ~176px of a ~360px screen and the name,
          mobile and status badge truncated to unreadable stubs. All
          three actions live on Lead 360 (compact icon buttons in both
          headers) — the arrow below is the way in. Desktop keeps all
          four buttons in the table.
          T4-11 (Batch 3): the Team Lead board's rows carry NO
          chevron (the whole row is the tap target) — the arrow
          stays only on the Employee's list, whose Batch 2 board
          check kept it. */}
      {displayRole === 'agent' && (
        <button
          type="button"
          className="lf-row-action"
          onClick={() => navigate('/leads/' + lead.id)}
          aria-label={'Open details for ' + (lead.prospectName || 'Unknown Prospect')}
          title="Open lead"
        >
          <ChevronRight size={19} aria-hidden="true" />
        </button>
      )}
    </div>
  )) : <div className="lf-mobile-lead-empty">No prospects match your filters.</div>}
</div>

<div className="lf-desktop-lead-table ep-tablewrap">
  {/* Active column filters (2026-11-23): one removable chip per
      active filter + Clear all. Desktop only — the column
      controls live on the desktop table. */}
  {hasColumnFilters && (
    <div className="flex flex-wrap items-center gap-2 px-4 pt-4" role="region" aria-label="Active column filters">
      {sourceFilter.map(value => (
        <button
          key={`source-${value}`}
          type="button"
          onClick={() => setSourceFilter(prev => prev.filter(v => v !== value))}
          aria-label={`Remove Source filter ${value}`}
          className="inline-flex items-center gap-1 rounded-full border border-[#EAE7D6] bg-[#F7F5E9] px-2.5 py-1 text-[11px] font-semibold text-[#817719] cursor-pointer"
        >
          Source: {value} <span aria-hidden="true">×</span>
        </button>
      ))}
      {ownerFilter.map(value => (
        <button
          key={`owner-${value}`}
          type="button"
          onClick={() => setOwnerFilter(prev => prev.filter(v => v !== value))}
          aria-label={`Remove Owner filter ${value}`}
          className="inline-flex items-center gap-1 rounded-full border border-[#EAE7D6] bg-[#F7F5E9] px-2.5 py-1 text-[11px] font-semibold text-[#817719] cursor-pointer"
        >
          Owner: {value} <span aria-hidden="true">×</span>
        </button>
      ))}
      {createdFilter !== 'all' && (
        <button
          type="button"
          onClick={() => setCreatedFilter('all')}
          aria-label="Remove Created filter"
          className="inline-flex items-center gap-1 rounded-full border border-[#EAE7D6] bg-[#F7F5E9] px-2.5 py-1 text-[11px] font-semibold text-[#817719] cursor-pointer"
        >
          Created: {CREATED_PRESET_LABELS[createdFilter]} <span aria-hidden="true">×</span>
        </button>
      )}
      <button
        type="button"
        onClick={clearAllColumnFilters}
        className="text-[11px] font-bold text-slate-500 underline underline-offset-2 cursor-pointer bg-transparent border-0"
      >
        Clear all
      </button>
    </div>
  )}
  <table className="w-full text-left">
            <thead>
              <tr>
                <th style={{ width: 36 }} aria-label="Select leads">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    ref={(el) => { if (el) el.indeterminate = someVisibleSelected && !allVisibleSelected; }}
                    onChange={toggleAllVisible}
                    className="w-4 h-4 accent-[#978C21] cursor-pointer align-middle"
                    aria-label="Select all visible leads"
                  />
                </th>
                {/* Column sort + filter (2026-11-23): every column
                    sorts on header click (3-click cycle — natural
                    order, reverse, clear); Source / Owner /
                    Created also filter via the funnel. Priority /
                    Stage / Lead have no funnel — their quick
                    filters already exist above the table. */}
                <ColumnHeader label="Lead" sortKey="lead" columnSort={columnSort} onSort={handleColumnSort} />
                <ColumnHeader label="Source" sortKey="source" columnSort={columnSort} onSort={handleColumnSort} filter={{ activeCount: sourceFilter.length, isOpen: openFilter === 'source', onToggle: (e) => toggleFilterPanel('source', e) }} />
                <ColumnHeader label="Owner" sortKey="owner" columnSort={columnSort} onSort={handleColumnSort} filter={{ activeCount: ownerFilter.length, isOpen: openFilter === 'owner', onToggle: (e) => toggleFilterPanel('owner', e) }} />
                <ColumnHeader label="Priority" sortKey="priority" columnSort={columnSort} onSort={handleColumnSort} />
                <ColumnHeader label="Stage" sortKey="stage" columnSort={columnSort} onSort={handleColumnSort} />
                <ColumnHeader label="Created" sortKey="created" columnSort={columnSort} onSort={handleColumnSort} filter={{ activeCount: createdFilter === 'all' ? 0 : 1, isOpen: openFilter === 'created', onToggle: (e) => toggleFilterPanel('created', e) }} />
                <ColumnHeader label="Next follow-up" sortKey="nextfollowup" columnSort={columnSort} onSort={handleColumnSort} />
                <th style={{ textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredLeads.length > 0 ? filteredLeads.map((lead, idx) => (
                <motion.tr 
                  key={lead.id}
                  initial={{ opacity: 0, x: -10 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: idx * 0.05 }}
                  className="group hover:bg-[#FBFAF8] transition-colors cursor-pointer relative"
                  onClick={() => navigate(`/leads/${lead.id}`)}
                >
                  {/* Desktop columns follow the demo (Agent workspace
                      rebuild, 2026-11-20): Lead / Source / Owner /
                      Priority / Stage / Created / Action. The Quality,
                      Campaign and Last Activity columns are gone from
                      this table (the quality filter stays above, and
                      quality + history stay on Lead 360). Row click
                      still opens Lead 360; "View ↗" opens the
                      read-only quick view instead. A checkbox column
                      leads (2026-11-22, bulk actions) — its cell
                      stops propagation so marking a lead never
                      navigates. */}
                  <td onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selectedLeadIds.has(String(lead.id))}
                      onChange={() => toggleLeadSelected(String(lead.id))}
                      className="w-4 h-4 accent-[#978C21] cursor-pointer align-middle"
                      aria-label={'Select ' + (lead.prospectName || 'lead')}
                    />
                  </td>
                  <td>
                    <div className="flex items-center gap-3">
                      <div className="w-9 h-9 rounded-xl bg-[#F7F5E9] flex items-center justify-center text-[#817719] font-bold text-xs shrink-0 border border-[#EAE7D6]">
                        {String(lead.prospectName || 'U').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase()}
                      </div>
                      <div>
                        <div className="font-bold text-brand-text text-[13px] tracking-tight">
                           {lead.prospectName || 'Unknown Prospect'}
                        </div>
                        <p className="ep-cellsub">
                          {lead.id} · {lead.mobile || 'No mobile'}
                        </p>
                        {lead.deleteRequested && (
                          <span className="text-[8px] font-black text-amber-700 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded-sm uppercase tracking-wider shrink-0">
                            Delete requested
                          </span>
                        )}
                      </div>
                    </div>
                  </td>
                  <td>{lead.source || '—'}</td>
                  <td>{ownerName(lead)}</td>
                  <td>
                    {lead.priority ? (
                      <span className={cn('ep-pill', getPriorityTone(lead.priority))}>
                        {lead.priority}
                      </span>
                    ) : '—'}
                  </td>
                  <td>
                    <span className={cn('ep-pill', getStatusColor(lead.currentStatus))}>
                      {lead.currentStatus}
                    </span>
                  </td>
                  <td>{createdLabel(lead)}</td>
                  {/* Next follow-up + aging (Must Batch A): the
                      scheduled next action, with days since last
                      activity beneath it. A dateless OPEN lead is
                      flagged "No date" — the dark-lead signal in
                      the main list; a closed lead just shows —. */}
                  <td>
                    <div>
                      {nextFollowUpDateLabel(lead) ?? (isTerminalStatus(lead.currentStatus)
                        ? '—'
                        : <span className="font-semibold text-amber-600">No date</span>)}
                    </div>
                    <p className="ep-cellsub">{lastActivityLabel(lead)}</p>
                  </td>
                  <td className="px-6 py-6 text-right">
                    <div className="flex items-center justify-end gap-1.5 opacity-100 transition-opacity">
                       <button
                         onClick={(e) => { e.stopPropagation(); setQuickViewLead(lead); }}
                         className="ep-btn"
                         title="View lead details"
                         aria-label={'View details for ' + (lead.prospectName || 'lead')}
                       >
                        View ↗
                       </button>
                       {canEditLead && (
                         <button
                           onClick={(e) => { e.stopPropagation(); navigate(`/leads/${encodeURIComponent(lead.id)}/update`); }}
                           className="p-2 border border-slate-100 hover:border-[#978C21] text-slate-400 hover:text-[#978C21] hover:bg-slate-50 rounded-sm shadow-xs transition-all bg-white cursor-pointer"
                           title="Update status"
                           aria-label={'Update status for ' + (lead.prospectName || 'lead')}
                         >
                          <Target className="w-3.5 h-3.5" />
                         </button>
                       )}
                       {canReassign && (
                         <button
                           onClick={(e) => { e.stopPropagation(); setReassignLead(lead); }}
                           className="p-2 border border-slate-100 hover:border-[#978C21] text-slate-400 hover:text-[#978C21] hover:bg-slate-50 rounded-sm shadow-xs transition-all bg-white cursor-pointer"
                           title="Reassign lead"
                           aria-label={'Reassign lead for ' + (lead.prospectName || 'lead')}
                         >
                          <UserCog className="w-3.5 h-3.5" />
                         </button>
                       )}
                       {lead.deleteRequested ? (
                         <button
                           disabled
                           onClick={(e) => e.stopPropagation()}
                           className="p-2 border border-amber-200 bg-amber-50 text-amber-500 rounded-sm shadow-xs transition-all cursor-not-allowed opacity-80"
                           title="Delete requested — waiting for admin review"
                           aria-label={'Delete requested for ' + (lead.prospectName || 'lead')}
                         >
                          <Trash2 className="w-3.5 h-3.5" />
                         </button>
                       ) : (
                         <button
                           onClick={(e) => { e.stopPropagation(); setDeleteTarget(lead); }}
                           className="p-2 border border-slate-100 hover:border-red-300 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-sm shadow-xs transition-all bg-white cursor-pointer"
                           title={isAdmin ? 'Delete lead' : 'Request deletion — an admin reviews it'}
                           aria-label={(isAdmin ? 'Delete lead ' : 'Request deletion of ') + (lead.prospectName || 'lead')}
                         >
                          <Trash2 className="w-3.5 h-3.5" />
                         </button>
                       )}
                    </div>
                  </td>
                </motion.tr>
              )) : (
                <tr>
                  <td colSpan={9} className="px-8 py-20 text-center">
                    <div className="flex flex-col items-center gap-3">
                       <div className="w-12 h-12 bg-slate-50 rounded-full flex items-center justify-center">
                          <Search className="w-6 h-6 text-slate-200" />
                       </div>
                       <p className="text-[10px] font-black text-slate-300 uppercase tracking-[0.3em] italic">No lead entities found matching criteria</p>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* The old 1/2/3 pager buttons did nothing (the list is not
          paginated) — removed (Agent workspace rebuild). The real
          count line stays. */}
      <div className="px-4 py-6 flex items-center justify-between gap-6 mt-2 mx-1">
        <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none">Showing {filteredLeads.length} of {memberFilteredLeads.length} leads</p>
      </div>
      </>
      )}

      {/* FIX-2 Export Dialog */}
      <AnimatePresence>
        {exportOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => !exportBusy && setExportOpen(false)}
              className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            />
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              className="relative bg-white w-full max-w-lg rounded-2xl shadow-2xl overflow-hidden border border-slate-100 flex flex-col max-h-[90vh]"
            >
              <div className="px-6 py-5 flex items-center justify-between border-b border-slate-100">
                <div>
                  <h3 className="text-lg font-black uppercase tracking-tight text-slate-800">Export Leads</h3>
                  <p className="ep-muted">Excel workbook — lead details + history</p>
                </div>
                <button
                  type="button"
                  onClick={() => !exportBusy && setExportOpen(false)}
                  className="ep-btn"
                  aria-label="Close export dialog"
                >
                  <XCircle className="w-5 h-5" />
                </button>
              </div>

              <div className="p-6 space-y-6 overflow-y-auto">
                <div className="space-y-2">
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Whose leads</p>
                  <div className="space-y-2">
                    {([
                      { value: 'own', label: 'My leads', desc: 'Leads assigned to me.' },
                      { value: 'team', label: 'My team', desc: "My leads plus my team members' leads." },
                      { value: 'teamwise', label: 'My team, grouped by member', desc: 'Same team leads, grouped per person with subtotals.' },
                    ] as Array<{ value: LeadExportScope; label: string; desc: string }>)
                      .filter(option => exportScopes.includes(option.value))
                      .map(option => (
                        <label
                          key={option.value}
                          className={cn(
                            'flex items-start gap-3 border rounded-sm px-4 py-3 cursor-pointer transition-all',
                            exportScope === option.value ? 'border-[#978C21] bg-[#978C21]/5' : 'border-slate-200 hover:bg-slate-50'
                          )}
                        >
                          <input
                            type="radio"
                            name="export-scope"
                            checked={exportScope === option.value}
                            onChange={() => setExportScope(option.value)}
                            className="mt-1 accent-[#978C21]"
                          />
                          <span>
                            <span className="block text-sm font-bold text-slate-800">{option.label}</span>
                            <span className="block text-xs text-slate-500 mt-0.5">{option.desc}</span>
                          </span>
                        </label>
                      ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Date based on</p>
                  <div className="flex gap-2">
                    {([
                      { value: 'updated', label: 'Updated date' },
                      { value: 'added', label: 'Added date' },
                    ] as Array<{ value: LeadExportBasis; label: string }>).map(option => (
                      <button
                        key={option.value}
                        onClick={() => setExportBasis(option.value)}
                        className={cn(
                          'flex-1 px-4 py-2 border text-[11px] font-black uppercase tracking-widest rounded-sm transition-all',
                          exportBasis === option.value
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        )}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">From</p>
                    <DateField
                      value={exportFrom}
                      onChange={setExportFrom}
                      className="w-full border border-slate-200 rounded-sm px-3 py-2 text-sm text-slate-700"
                    />
                  </div>
                  <div className="space-y-2">
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">To</p>
                    <DateField
                      value={exportTo}
                      onChange={setExportTo}
                      className="w-full border border-slate-200 rounded-sm px-3 py-2 text-sm text-slate-700"
                    />
                  </div>
                </div>

                <p className="text-xs text-slate-400 leading-relaxed">
                  Dates are Asia/Dhaka calendar days. The file has two sheets — Leads and Lead History —
                  and is limited to {exportMaxRows.toLocaleString()} leads per export.
                </p>
              </div>

              <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  onClick={() => setExportOpen(false)}
                  disabled={exportBusy}
                  className="ep-btn"
                >
                  Cancel
                </button>
                <button
                  onClick={runExport}
                  disabled={exportBusy}
                  className="ep-btn ep-btn-primary"
                >
                  <Download className="w-3.5 h-3.5 text-[#978C21]" />
                  {exportBusy ? 'Preparing…' : 'Download Excel'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* Column filter panel (2026-11-23): fixed to the funnel
          button's rect — the table wrapper scrolls, so an absolute
          panel would clip. One panel at a time; the overlay
          catches outside clicks, Escape / scroll / resize close it
          (see the effect above). Source + Owner are multi-select
          with counts; Created is a preset list. */}
      {openFilter && filterPanelAnchor && (
        <>
          <div className="fixed inset-0 z-20" onClick={closeFilterPanel} aria-hidden="true" />
          <div
            className="fixed z-30 w-60 rounded-xl border border-[#EAE7D6] bg-white shadow-xl"
            style={{ top: filterPanelAnchor.top, left: filterPanelAnchor.left }}
            role="dialog"
            aria-label={`Filter by ${openFilter === 'source' ? 'Source' : openFilter === 'owner' ? 'Owner' : 'Created'}`}
          >
            <div className="flex items-center justify-between px-3 pt-3 pb-2">
              <p className="text-[10px] font-black uppercase tracking-widest text-slate-500">
                {openFilter === 'source' ? 'Source' : openFilter === 'owner' ? 'Owner' : 'Created'}
              </p>
              <button
                type="button"
                onClick={() => {
                  if (openFilter === 'source') setSourceFilter([]);
                  else if (openFilter === 'owner') setOwnerFilter([]);
                  else setCreatedFilter('all');
                }}
                className="text-[11px] font-bold text-[#817719] cursor-pointer bg-transparent border-0"
              >
                Clear
              </button>
            </div>
            {openFilter === 'created' ? (
              <div className="px-3 pb-3 flex flex-col gap-1">
                {(['all', 'today', '7d', '30d'] as CreatedPreset[]).map(preset => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCreatedFilter(preset)}
                    aria-pressed={createdFilter === preset}
                    className={cn(
                      'text-left text-[13px] px-2.5 py-2 rounded-lg cursor-pointer border-0',
                      createdFilter === preset ? 'bg-[#F7F5E9] text-[#817719] font-bold' : 'bg-transparent text-slate-700 hover:bg-slate-50',
                    )}
                  >
                    {preset === 'all' ? 'All dates' : CREATED_PRESET_LABELS[preset]}
                  </button>
                ))}
              </div>
            ) : (
              <div className="px-3 pb-3 max-h-72 overflow-y-auto flex flex-col gap-0.5">
                {(openFilter === 'source' ? sourceOptions : ownerOptions).length === 0 ? (
                  <p className="text-xs text-slate-400 px-1 py-2">No values in the current list.</p>
                ) : (
                  (openFilter === 'source' ? sourceOptions : ownerOptions).map(option => {
                    const selected = openFilter === 'source'
                      ? sourceFilter.includes(option.value)
                      : ownerFilter.includes(option.value);
                    return (
                      <label key={option.value} className="flex items-center gap-2 px-1.5 py-1.5 rounded-lg hover:bg-slate-50 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => {
                            if (openFilter === 'source') setSourceFilter(prev => toggleFilterValue(prev, option.value));
                            else setOwnerFilter(prev => toggleFilterValue(prev, option.value));
                          }}
                          className="w-4 h-4 accent-[#978C21] cursor-pointer shrink-0"
                        />
                        <span className="text-[13px] text-slate-700 flex-1 truncate">{option.value}</span>
                        <span className="text-[11px] text-slate-400">{option.count}</span>
                      </label>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </>
      )}

      <ReassignLeadDialog
        lead={reassignLead ? { id: reassignLead.id, prospectName: reassignLead.prospectName, assignedTo: reassignLead.assignedTo } : null}
        onClose={() => setReassignLead(null)}
        onReassigned={() => { setReassignLead(null); void loadLeads(); }}
      />

      {isAdmin ? (
        <DirectDeleteDialog
          lead={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={removeDeletedLead}
        />
      ) : (
        <RequestDeleteDialog
          lead={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onRequested={markDeleteRequested}
        />
      )}

      {/* Bulk actions (2026-11-22): after either bulk call the
          list refreshes and the selection clears — the dialogs own
          the result toasts. */}
      <BulkReassignDialog
        leads={bulkReassignOpen ? selectedLeads.map(l => ({ id: l.id, prospectName: l.prospectName, assignedTo: l.assignedTo })) : null}
        onClose={() => setBulkReassignOpen(false)}
        onDone={() => { setBulkReassignOpen(false); clearSelection(); void loadLeads(); }}
      />

      <BulkDeleteDialog
        leads={bulkDeleteOpen ? selectedLeads : null}
        isAdmin={isAdmin}
        onClose={() => setBulkDeleteOpen(false)}
        onDone={() => { setBulkDeleteOpen(false); clearSelection(); void loadLeads(); }}
      />

      {quickViewLead && (
        <LeadQuickViewModal
          lead={quickViewLead}
          ownerName={ownerName(quickViewLead)}
          onClose={() => setQuickViewLead(null)}
        />
      )}

    </div>
  );
}
