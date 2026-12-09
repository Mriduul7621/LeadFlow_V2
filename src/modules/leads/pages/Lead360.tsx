import React, { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, ChevronLeft, Phone, Mail, MapPin, Briefcase, User as UserIcon,
  Clock, UserCog, FileText, Bell, Plus, Edit2, ChevronRight, Target, Trash2
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../../lib/utils';
import { leadService } from '../services/leadService';
import { scheduledActivityService, type ScheduledActivity } from '../../scheduledActivities/services/scheduledActivityService';
import { notificationService } from '../../notifications/services/notificationService';
import { useAuthStore } from '../../auth/store/authStore';
import { Lead, SystemNotification } from '../../shared/types';
import { getLeadStatusColorClasses } from '../../workflow/utils/leadStatusMeta';
import LeadQualityBadge from '../components/LeadQualityBadge';
import WhatsAppAction from '../components/WhatsAppAction';
import LeadQualityPanel from '../components/LeadQualityPanel';
import CorporateLinkCard from '../components/CorporateLinkCard';
import ReassignLeadDialog from '../components/ReassignLeadDialog';
import RequestDeleteDialog from '../components/RequestDeleteDialog';
import DirectDeleteDialog from '../components/DirectDeleteDialog';
import { usePermissions } from '../../shared/hooks/usePermissions';
import { formatDateDdMmYyyy, formatDateTimeDdMmYyyy } from '../../shared/utils/dateFormat';
import { useCanReassign } from '../hooks/useCanReassign';
import DateField from '../../shared/components/DateField';
import { localDb } from '../../../services/localDb';
import { CacheFreshness } from '../../shared/components/CacheFreshness';

type TimelineEventType = 'status' | 'assignment' | 'document' | 'notification';

interface TimelineEvent {
  id: string;
  type: TimelineEventType;
  date: string;
  title: string;
  detail?: string;
  by?: string;
}

const TYPE_CONFIG: Record<TimelineEventType, { icon: any; color: string }> = {
  status: { icon: Clock, color: 'text-[#978C21] bg-[#978C21]/10' },
  assignment: { icon: UserCog, color: 'text-blue-600 bg-blue-50' },
  document: { icon: FileText, color: 'text-purple-600 bg-purple-50' },
  notification: { icon: Bell, color: 'text-amber-600 bg-amber-50' },
};

export default function Lead360() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const { canAccess } = usePermissions();
  // Instant-load (Mahadi 2026-12-09): seed from the identity-keyed
  // lead mirror so the 360 paints instantly; load() revalidates
  // behind it and the panels fill in. The mirror only ever holds
  // leads this user was already authorized to see.
  const [lead, setLead] = useState<Lead | null>(() => (id && user ? localDb.getLead(id) : null));
  const [leadUpdatedAt, setLeadUpdatedAt] = useState<number | null>(() =>
    id && user && localDb.getLead(id) ? localDb.getLeadsCachedAt() : null,
  );
  const [leadRefreshing, setLeadRefreshing] = useState(false);
  const [reassignOpen, setReassignOpen] = useState(false);
  // Delete request (migration 062): the Request button sits next to
  // Edit (desktop + mobile) and opens the shared request dialog.
  // It is deliberately NOT gated on leads.edit — the server rule is
  // leads.view + in-scope visibility, so anyone who can see the lead
  // may ask; the approval IS the control. A pending lead shows the
  // amber marker instead of the button.
  //
  // Admin direct delete (Mahadi, 2026-11-21): an ADMIN gets the
  // direct-delete dialog instead — no approval, only a confirm
  // click — and leaves the page after the delete (the lead no
  // longer exists). The check is the REAL role (user.role), not
  // the display preview, for the same reason as in LeadList: a
  // super admin previewing as Agent still holds real admin
  // authority, and the server enforces the same real role.
  const isAdmin = ['ADMIN', 'SUPERADMIN'].includes(String(user?.role || '').toUpperCase());
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const markDeleteRequested = () => {
    setLead(prev => prev ? { ...prev, deleteRequest: { id: 'pending', requestedBy: '', requestedAt: null } } : prev);
  };
  const handleDeleted = () => {
    navigate('/leads');
  };
  // Reassign (2026-11-19, extended 2026-11-20, Mahadi): Team
  // Lead / Manager / Admin holding the leads.assign grant may move
  // this lead — a plain Agent never sees the button, and a super
  // admin previewing as Agent hides it too (display role). The
  // hook mirrors the server rule, so the button never shows where
  // the server would 403.
  const canReassign = useCanReassign();
  const [notifications, setNotifications] = useState<SystemNotification[]>([]);
  const [loading, setLoading] = useState(() => !(id && user && localDb.getLead(id)));
  const [filter, setFilter] = useState<TimelineEventType | 'all'>('all');
  const [docName, setDocName] = useState('');
  const [docNote, setDocNote] = useState('');
  const [addingDoc, setAddingDoc] = useState(false);

  const [activities, setActivities] = useState<any[]>([]);
  const [scheduled, setScheduled] = useState<ScheduledActivity[]>([]);
  const [schedForm, setSchedForm] = useState<{ activityType: 'call' | 'meeting' | 'follow_up' | 'task'; scheduledAt: string; title: string; remarks: string; durationMinutes: string; priority: string; meetingType: string; location: string }>({ activityType: 'call', scheduledAt: '', title: '', remarks: '', durationMinutes: '30', priority: 'NORMAL', meetingType: '', location: '' });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<{ title: string; remarks: string; scheduledAt: string; durationMinutes: string; priority: string; meetingType: string; location: string }>({ title: '', remarks: '', scheduledAt: '', durationMinutes: '', priority: 'NORMAL', meetingType: '', location: '' });
  const [schedSaving, setSchedSaving] = useState(false);
  const [mobileSection, setMobileSection] = useState<'overview' | 'activities' | 'history' | 'quality'>('overview');

  const load = async () => {
    if (!id) return;
    // Seed from the mirror when identity arrived after first paint
    // (optimistic shell); never blank an already-painted lead.
    if (!lead) {
      const cached = localDb.getLead(id);
      if (cached) {
        setLead(cached);
        setLeadUpdatedAt(localDb.getLeadsCachedAt());
        setLoading(false);
      } else {
        setLoading(true);
      }
    }
    setLeadRefreshing(true);
    try {
      const [l, n, a, s] = await Promise.all([
        leadService.getLead(id),
        notificationService.getNotificationsForLead(id),
        (leadService as any).getLeadActivities ? (leadService as any).getLeadActivities(id) : Promise.resolve([]),
        scheduledActivityService.getByLead(id).catch(() => []),
      ]);
      setLead(l);
      if (l) setLeadUpdatedAt(Date.now());
      setNotifications(n);
      setActivities(Array.isArray(a) ? a : []);
      setScheduled(Array.isArray(s) ? s : []);
    } finally {
      setLoading(false);
      setLeadRefreshing(false);
    }
  };

  useEffect(() => { load(); }, [id]);

  const handleSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !schedForm.scheduledAt) {
      toast.error('Scheduled date & time is required.');
      return;
    }
    setSchedSaving(true);
    try {
      const d = new Date(schedForm.scheduledAt);
      if (!Number.isFinite(d.getTime())) throw new Error('Invalid date');
      const created = await scheduledActivityService.create({
        leadId: id,
        activityType: schedForm.activityType as any,
        scheduledAt: d.toISOString(),
        title: schedForm.title || null,
        remarks: schedForm.remarks || null,
        durationMinutes: schedForm.durationMinutes ? Number(schedForm.durationMinutes) : null,
        priority: (schedForm.priority as any) || 'NORMAL',
        meetingType: schedForm.meetingType || null,
        location: schedForm.location || null,
      });
      toast.success('Scheduled activity created.');
      setSchedForm({ activityType: 'call', scheduledAt: '', title: '', remarks: '', durationMinutes: '30', priority: 'NORMAL', meetingType: '', location: '' });
      // Authoritative patch — append without full refetch if possible, else fallback to fetch
      if (created && (created as any).id) {
        setScheduled(prev => [...prev, created as ScheduledActivity].sort((a,b)=> new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()));
      } else {
        const s = await scheduledActivityService.getByLead(id).catch(() => []);
        setScheduled(Array.isArray(s) ? s : []);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to schedule activity.');
    } finally {
      setSchedSaving(false);
    }
  };

  const handleCompleteScheduled = async (saId: string) => {
    try {
      const res: any = await scheduledActivityService.complete(saId);
      const updated = res?.scheduled || res?.data?.scheduled;
      if (updated) {
        setScheduled(prev => prev.map(s => s.id === saId ? { ...s, ...updated } : s));
      } else {
        // fallback: patch locally
        setScheduled(prev => prev.map(s => s.id === saId ? { ...s, status: 'completed' as any, completedAt: new Date().toISOString() } : s));
      }
      toast.success('Activity marked completed — history created.');
      // Optionally refresh timeline
      const a = await (leadService as any).getLeadActivities?.(id!).catch(()=>[]);
      if (Array.isArray(a)) setActivities(a);
    } catch (err: any) {
      toast.error(err?.message || 'Complete failed.');
    }
  };

  const handleCancelScheduled = async (saId: string) => {
    try {
      const updated: any = await scheduledActivityService.cancel(saId);
      const data = updated?.data || updated;
      // data may be scheduled activity or wrapper
      const patched = (data && data.id) ? data : (data?.scheduled || data);
      if (patched && patched.id) {
        setScheduled(prev => prev.map(s => s.id === saId ? { ...s, ...patched } : s));
      } else {
        setScheduled(prev => prev.map(s => s.id === saId ? { ...s, status: 'cancelled' as any } : s));
      }
      toast.success('Activity cancelled.');
    } catch (err: any) {
      toast.error(err?.message || 'Cancel failed.');
    }
  };

  const startEditScheduled = (sa: ScheduledActivity) => {
    if (String(sa.status).toLowerCase() !== 'scheduled') {
      toast.error(`Cannot edit a ${sa.status} activity.`);
      return;
    }
    setEditingId(sa.id);
    const dt = sa.scheduledAt ? new Date(sa.scheduledAt) : null;
    // Convert to datetime-local value (Asia/Dhaka not needed, keep local)
    let localVal = '';
    if (dt && !isNaN(dt.getTime())) {
      const pad = (n:number)=> String(n).padStart(2,'0');
      localVal = `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    }
    setEditForm({
      title: sa.title || '',
      remarks: sa.remarks || '',
      scheduledAt: localVal,
      durationMinutes: sa.durationMinutes != null ? String(sa.durationMinutes) : (sa as any).duration_minutes != null ? String((sa as any).duration_minutes) : '',
      priority: (sa as any).priority || 'NORMAL',
      meetingType: (sa as any).meetingType || (sa as any).meeting_type || '',
      location: (sa as any).location || '',
    });
  };

  const handleUpdateScheduled = async (saId: string) => {
    try {
      const payload: any = {};
      if (editForm.title !== undefined) payload.title = editForm.title || null;
      if (editForm.remarks !== undefined) payload.remarks = editForm.remarks || null;
      if (editForm.scheduledAt) {
        const d = new Date(editForm.scheduledAt);
        if (!Number.isFinite(d.getTime())) throw new Error('Invalid date');
        payload.scheduledAt = d.toISOString();
      }
      if (editForm.durationMinutes !== undefined) payload.durationMinutes = editForm.durationMinutes ? Number(editForm.durationMinutes) : null;
      if (editForm.priority) payload.priority = editForm.priority;
      if (editForm.meetingType !== undefined) payload.meetingType = editForm.meetingType || null;
      if (editForm.location !== undefined) payload.location = editForm.location || null;
      const updated = await scheduledActivityService.update(saId, payload);
      setScheduled(prev => prev.map(s => s.id === saId ? { ...s, ...updated } : s));
      setEditingId(null);
      toast.success('Activity updated.');
    } catch (err: any) {
      toast.error(err?.message || 'Update failed.');
    }
  };

  const handleDeleteScheduled = async (saId: string) => {
    try {
      await scheduledActivityService.remove(saId);
      toast.success('Scheduled activity removed.');
      setScheduled(prev => prev.filter(s => s.id !== saId));
    } catch (err: any) {
      toast.error(err?.message || 'Delete failed.');
    }
  };

  const timeline: TimelineEvent[] = useMemo(() => {
    if (!lead) return [];
    const events: TimelineEvent[] = [];

    // Prefer server-authoritative lead_activities when available (NEW LeadFlow events);
    // otherwise fall back to embedded statusHistory for backward compat / legacy leads.
    const authoritativeActivities = activities && activities.length > 0 ? activities : null;
    if (authoritativeActivities) {
      authoritativeActivities.forEach((act: any, i: number) => {
        const status = act.status || act.currentStatus || 'Unknown';
        const date = act.createdAt || act.created_at || act.date || new Date().toISOString();
        const parts: string[] = [];
        const remarks = act.remarks || '';
        if (remarks) parts.push(remarks);
        if (act.lossReason || act.loss_reason) parts.push(`Loss Reason: ${act.lossReason || act.loss_reason}`);
        if (act.meetingType || act.meeting_type) parts.push(`Meeting Type: ${act.meetingType || act.meeting_type}`);
        const nfd = act.nextFollowUpAt || act.next_follow_up_at || act.nextFollowUpDate;
        if (nfd) {
          try { parts.push(`Next follow-up: ${formatDateDdMmYyyy(nfd)}`); } catch {}
        }
        const ncd = act.nextCallAt || act.next_call_at || act.nextCallDate;
        if (ncd) {
          try { parts.push(`Next call: ${formatDateDdMmYyyy(ncd)}`); } catch {}
        }
        const md = act.meetingAt || act.meeting_at || act.meetingDate;
        if (md) {
          try { parts.push(`Meeting: ${formatDateDdMmYyyy(md)}`); } catch {}
        }
        const pn = act.productName || act.product_name;
        if (pn) parts.push(`Product: ${pn}`);
        const sa = act.sumAssured ?? act.sum_assured;
        if (sa) parts.push(`Sum Assured: ${sa}`);
        const pncp = act.projectedNcp ?? act.projected_ncp ?? act.projectedNCP;
        if (pncp) parts.push(`Projected NCP: ${pncp}`);
        const cncp = act.collectedNcp ?? act.collected_ncp ?? act.collectedNCP;
        if (cncp) parts.push(`Collected NCP: ${cncp}`);
        const by = act.actorEmployeeId || act.actor_employee_id || act.actor || act.updatedBy || act.createdBy || act.created_by || act.created_by_employee;
        events.push({
          id: `activity_${act.id || i}_${date}`,
          type: 'status',
          date,
          title: `Status changed to "${status}"`,
          detail: parts.join(' · '),
          by,
        });
      });
      // Also include any legacy statusHistory entries that pre-date the activities table
      // (imported snapshot) so history is not lost — dedupe by date+status when overlapping.
      const seen = new Set(events.map(e => `${e.title}|${e.date}`));
      (lead.statusHistory || []).forEach((h, i) => {
        const key = `Status changed to "${h.status}"|${h.date}`;
        if (seen.has(key)) return;
        const parts: string[] = [];
        if (h.remarks) parts.push(h.remarks);
        if (h.lossReason) parts.push(`Loss Reason: ${h.lossReason}`);
        if (h.meetingType) parts.push(`Meeting Type: ${h.meetingType}`);
        if (h.nextFollowUpDate) parts.push(`Next follow-up: ${formatDateDdMmYyyy(h.nextFollowUpDate)}`);
        if (h.nextCallDate) parts.push(`Next call: ${formatDateDdMmYyyy(h.nextCallDate)}`);
        if (h.meetingDate) parts.push(`Meeting: ${formatDateDdMmYyyy(h.meetingDate)}`);
        if (h.productName) parts.push(`Product: ${h.productName}`);
        if (h.sumAssured) parts.push(`Sum Assured: ${h.sumAssured}`);
        events.push({
          id: `status_${i}_${h.date}`,
          type: 'status',
          date: h.date,
          title: `Status changed to "${h.status}"`,
          detail: parts.join(' · '),
          by: h.updatedBy,
        });
      });
    } else {
      (lead.statusHistory || []).forEach((h, i) => {
        const parts: string[] = [];
        if (h.remarks) parts.push(h.remarks);
        if (h.lossReason) parts.push(`Loss Reason: ${h.lossReason}`);
        if (h.meetingType) parts.push(`Meeting Type: ${h.meetingType}`);
        if (h.nextFollowUpDate) parts.push(`Next follow-up: ${formatDateDdMmYyyy(h.nextFollowUpDate)}`);
        if (h.nextCallDate) parts.push(`Next call: ${formatDateDdMmYyyy(h.nextCallDate)}`);
        if (h.meetingDate) parts.push(`Meeting: ${formatDateDdMmYyyy(h.meetingDate)}`);
        if (h.productName) parts.push(`Product: ${h.productName}`);
        if (h.sumAssured) parts.push(`Sum Assured: ${h.sumAssured}`);
        events.push({
          id: `status_${i}_${h.date}`,
          type: 'status',
          date: h.date,
          title: `Status changed to "${h.status}"`,
          detail: parts.join(' · '),
          by: h.updatedBy,
        });
      });
    }

    (lead.assignmentHistory || []).forEach((a, i) => {
      events.push({
        id: `assign_${i}_${a.date}`,
        type: 'assignment',
        date: a.date,
        title: a.fromEmployeeId
          ? `Reassigned from ${a.fromEmployeeId} to ${a.toEmployeeId}`
          : `Assigned to ${a.toEmployeeId}`,
        detail: a.note,
        by: a.changedBy,
      });
    });

    (lead.documents || []).forEach((d, i) => {
      events.push({
        id: `doc_${i}_${d.date}`,
        type: 'document',
        date: d.date,
        title: `Document added: ${d.name}`,
        detail: d.note,
        by: d.uploadedBy,
      });
    });

    notifications.forEach(n => {
      events.push({
        id: `notif_${n.id}`,
        type: 'notification',
        date: n.date,
        title: n.title,
        detail: n.message,
      });
    });

    return events.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [lead, notifications, activities]);

  const filteredTimeline = filter === 'all' ? timeline : timeline.filter(e => e.type === filter);

  const handleAddDocument = async () => {
    if (!docName.trim() || !id || !user) return;
    try {
      await leadService.addDocument(id, docName.trim(), docNote.trim() || undefined, user.name);
      toast.success('Document reference added to timeline');
      setDocName('');
      setDocNote('');
      setAddingDoc(false);
      load();
    } catch {
      toast.error('Failed to add document');
    }
  };

  if (loading) {
    return <div className="p-10 text-center text-[11px] text-slate-300 uppercase tracking-widest italic">Loading lead...</div>;
  }

  if (!lead) {
    return (
      <div className="p-10 text-center space-y-4">
        <p className="text-[11px] text-slate-400 uppercase tracking-widest italic">Lead not found, or you don't have access to it.</p>
        <button onClick={() => navigate(-1)} className="text-sm font-medium text-[#978C21] hover:underline">Go Back</button>
      </div>
    );
  }

  // Role Redesign Batch 2 (2026-12-05, board screen 5): the three
  // stat tiles' real values — server quality score, logged
  // status-activity count from the timeline, and the next
  // follow-up date (dd/mm/yyyy). No invented numbers: missing data
  // renders '—'.
  const activitiesLogged = timeline.filter(e => e.type === 'status').length;
  const nextFollowUpDateLabel = lead.nextFollowUpDate
    ? formatDateDdMmYyyy(lead.nextFollowUpDate)
    : '—';
  const leadInitials = String(lead.prospectName || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || '?';

  // Mobile: no horizontal padding of our own — the shell's 14px inset is the
  // only margin, same as the lead list (2026-11-21: p-6 here stacked on the
  // shell padding and squeezed the 360 card into a narrow centred column).
  // Desktop keeps its roomy p-10.
  return (
    <div className="px-0 py-6 md:p-10 max-w-5xl mx-auto space-y-8">
      <CacheFreshness updatedAt={leadUpdatedAt} refreshing={leadRefreshing} />
      {/* Batch 2 (E5-1): on phones the back chevron lives inside
          the mobile identity header (board screen 5); this text
          Back button is desktop-only so there is exactly one
          visible back control per width. */}
      <button onClick={() => navigate(-1)} className="hidden md:flex items-center gap-2 text-sm font-medium text-slate-500 hover:text-[#978C21] transition-colors">
        <ArrowLeft className="w-3.5 h-3.5" /> Back
      </button>

      {/* Header */}
      <div className="hidden md:block bg-white rounded-sm border border-slate-100 shadow-sm p-8">
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div className="flex items-start gap-4">
            {/* E5-3 (Batch 2): the board's initials avatar, on the
                desktop header too. */}
            <span className="ep-row-avatar !w-12 !h-12 !text-base" aria-hidden="true">{leadInitials}</span>
            <div>
              <h1 className="text-xl font-bold text-slate-800">{lead.prospectName}</h1>
              <div className="flex items-center gap-4 mt-2 flex-wrap text-[11px] text-slate-500 font-bold">
                <span className="flex items-center gap-1"><Phone className="w-3.5 h-3.5" /> {lead.mobile}</span>
                {lead.email && <span className="flex items-center gap-1"><Mail className="w-3.5 h-3.5" /> {lead.email}</span>}
                {lead.profession && <span className="flex items-center gap-1"><Briefcase className="w-3.5 h-3.5" /> {lead.profession}</span>}
                {(lead.district || lead.thana) && <span className="flex items-center gap-1"><MapPin className="w-3.5 h-3.5" /> {[lead.thana, lead.district].filter(Boolean).join(', ')}</span>}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className={cn("px-3 py-1.5 rounded-sm text-[10px] font-black uppercase tracking-widest border", getLeadStatusColorClasses(lead.currentStatus))}>
              {lead.currentStatus}
            </span>
            <LeadQualityBadge quality={lead.leadQuality} />
            <WhatsAppAction mobile={lead.mobile} name={lead.prospectName} />
            {canAccess('lead_tracking', 'edit') && (
              <>
                <button
                  type="button"
                  onClick={() => navigate(`/leads/${encodeURIComponent(lead.id)}/update`)}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-[#978C21]/40 bg-[#978C21]/10 text-[#6b6416] hover:bg-[#978C21]/20"
                  aria-label="Update lead status"
                  title="Update status"
                >
                  <Target className="h-[18px] w-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() => navigate(`/leads/${encodeURIComponent(lead.id)}/edit`)}
                  className="inline-flex min-h-10 items-center gap-2 rounded-[10px] border border-stone-200 bg-white px-3 text-xs font-semibold text-stone-700 hover:bg-stone-50"
                >
                  <Edit2 className="h-3.5 w-3.5" /> Edit
                </button>
              </>
            )}
            {lead.deleteRequest ? (
              <span
                className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-amber-200 bg-amber-50 text-amber-500"
                title="Delete requested — waiting for admin review"
                aria-label="Delete requested — waiting for admin review"
              >
                <Trash2 className="h-[18px] w-[18px]" />
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setDeleteDialogOpen(true)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-stone-200 bg-white text-stone-700 hover:bg-red-50 hover:text-red-600 hover:border-red-200"
                aria-label={isAdmin ? 'Delete lead' : 'Request deletion'}
                title={isAdmin ? 'Delete lead' : 'Request deletion — an admin reviews it'}
              >
                <Trash2 className="h-[18px] w-[18px]" />
              </button>
            )}
            {canReassign && (
              <button
                type="button"
                onClick={() => setReassignOpen(true)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-[10px] border border-stone-200 bg-white text-stone-700 hover:bg-stone-50"
                aria-label="Reassign lead"
                title="Reassign"
              >
                <UserCog className="h-[18px] w-[18px]" />
              </button>
            )}
          </div>
        </div>
        {lead.deleteRequest && (
          <div className="mt-6 flex items-center gap-3 rounded-[10px] border border-amber-200 bg-amber-50 px-4 py-3">
            <Clock className="w-4 h-4 text-amber-600 shrink-0" />
            <p className="text-xs font-semibold text-amber-800">
              Delete requested — waiting for admin review. The lead stays in place until an admin approves the request.
            </p>
          </div>
        )}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mt-6 pt-6 border-t border-slate-50">
          <div>
            <p className="text-xs font-medium text-slate-500">Assigned To</p>
            <p className="text-[12px] font-black text-brand-text flex items-center gap-1 mt-1"><UserIcon className="w-3.5 h-3.5" /> {lead.assignedTo || '-'}</p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Product</p>
            <p className="text-[12px] font-black text-brand-text mt-1">{lead.productName || '-'}</p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Source</p>
            <p className="text-[12px] font-black text-brand-text mt-1">{lead.source || '-'}</p>
          </div>
          <div>
            <p className="text-xs font-medium text-slate-500">Created</p>
            <p className="text-[12px] font-black text-brand-text mt-1">{lead.creationDate ? formatDateDdMmYyyy(lead.creationDate) : '-'}</p>
          </div>
        </div>
      </div>

      <section className="space-y-4 md:hidden">
        <div className="border-y border-stone-100 bg-white px-4 py-5">
          {/* E5-1/E5-2/E5-3 (Batch 2, board screen 5): back
              chevron + initials avatar + name, with
              "{product} • {source}" under the name. */}
          <div className="flex items-start gap-2">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="-ml-1 mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-stone-600 hover:bg-stone-50"
              aria-label="Back"
            >
              <ChevronLeft className="h-5 w-5" />
            </button>
            <span className="ep-row-avatar !w-11 !h-11 !text-sm" aria-hidden="true">{leadInitials}</span>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-xl font-bold tracking-tight text-brand-text">{lead.prospectName}</h1>
              <p className="mt-1 truncate text-xs text-stone-500">
                {[lead.productName, lead.source].filter(Boolean).join(' • ') || lead.area || lead.profession || 'Lead details'}
              </p>
            </div>
            <span className={cn("shrink-0 rounded-full border px-2.5 py-1 text-[10px] font-semibold", getLeadStatusColorClasses(lead.currentStatus))}>
              {lead.currentStatus}
            </span>
          </div>
          {/* Contact line above, actions below (2026-11-21): five 40px
              icons beside the phone number squeezed it until the icons
              overlapped the digits. Stacked, both get full width. */}
          <div className="mt-4 flex flex-col gap-3 border-t border-stone-100 pt-4">
            <div className="min-w-0 space-y-1">
              <a href={`tel:${lead.mobile}`} className="flex items-center gap-2 text-sm font-semibold text-stone-800">
                <Phone className="h-3.5 w-3.5 text-stone-500" /> {lead.mobile || 'No mobile'}
              </a>
              {lead.email ? (
                <a href={`mailto:${lead.email}`} className="flex items-center gap-2 truncate text-xs text-stone-500">
                  <Mail className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">{lead.email}</span>
                </a>
              ) : null}
            </div>
            {/* Icon-only actions. The icons keep their accessible names.
                Batch 2 (E5-13): WhatsApp is NOT here anymore — the
                board's full-width WhatsApp button below is the one
                mobile WhatsApp control.
                Batch 3 (T6-15): Reassign is NOT here anymore either
                — the Team Lead board's full-width outlined
                "Reassign" button below (after Call + WhatsApp) is
                the one mobile Reassign control. */}
            <div className="flex shrink-0 items-center gap-2">
              {canAccess('lead_tracking', 'edit') && (
                <>
                  <button
                    type="button"
                    onClick={() => navigate(`/leads/${encodeURIComponent(lead.id)}/update`)}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#978C21] text-white"
                    aria-label="Update lead status"
                    title="Update status"
                  >
                    <Target className="h-[18px] w-[18px]" />
                  </button>
                  <button
                    type="button"
                    onClick={() => navigate(`/leads/${encodeURIComponent(lead.id)}/edit`)}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-700"
                    aria-label="Edit lead"
                    title="Edit lead"
                  >
                    <Edit2 className="h-[18px] w-[18px]" />
                  </button>
                </>
              )}
              {lead.deleteRequest ? (
                <span
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-amber-200 bg-amber-50 text-amber-500"
                  title="Delete requested — waiting for admin review"
                  aria-label="Delete requested — waiting for admin review"
                >
                  <Trash2 className="h-[18px] w-[18px]" />
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => setDeleteDialogOpen(true)}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-700"
                  aria-label={isAdmin ? 'Delete lead' : 'Request deletion'}
                  title={isAdmin ? 'Delete lead' : 'Request deletion — an admin reviews it'}
                >
                  <Trash2 className="h-[18px] w-[18px]" />
                </button>
              )}
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-stone-100 pt-4">
            {[
              ['Product', lead.productName],
              ['Assigned to', lead.assignedTo],
              ['Source', lead.source],
              ['Created', lead.creationDate ? formatDateDdMmYyyy(lead.creationDate) : ''],
            ].filter(([, value]) => Boolean(value)).map(([label, value]) => (
              <div key={label}>
                <p className="text-[11px] text-stone-500">{label}</p>
                <p className="mt-0.5 truncate text-xs font-semibold text-stone-800">{value}</p>
              </div>
            ))}
          </div>
          {/* E5-4/E5-5/E5-6 (Batch 2, board screen 5): the three
              stat tiles — quality score, activities logged, next
              follow-up weekday. */}
          <div className="ep-stat-tiles mt-4">
            <div className="ep-stat-tile">
              <div className="ep-stat-value">{lead.leadQuality ? lead.leadQuality.score : '—'}</div>
              <div className="ep-stat-label">Quality score</div>
            </div>
            <div className="ep-stat-tile">
              <div className="ep-stat-value">{activitiesLogged}</div>
              <div className="ep-stat-label">Activities logged</div>
            </div>
            <div className="ep-stat-tile">
              <div className="ep-stat-value">{nextFollowUpDateLabel}</div>
              <div className="ep-stat-label">Next follow-up</div>
            </div>
          </div>
          {/* E5-12/E5-13 (Batch 2): the board's full-width Call
              (olive) and WhatsApp (orange) actions.
              T6-15 (Batch 3): the Team Lead board adds a third
              full-width outlined "Reassign" button after them
              (gated on the same useCanReassign rule). */}
          <div className="ep-board-actions">
            {lead.mobile ? (
              <a href={`tel:${lead.mobile}`} className="ep-board-btn ep-board-btn--olive">
                <Phone className="h-4 w-4" /> Call
              </a>
            ) : null}
            <WhatsAppAction variant="full" mobile={lead.mobile} name={lead.prospectName} />
            {canReassign && (
              <button
                type="button"
                onClick={() => setReassignOpen(true)}
                className="ep-board-btn ep-board-btn--outline"
                aria-label="Reassign lead"
              >
                <UserCog className="h-4 w-4" /> Reassign
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setMobileSection('quality')}
            className="mt-4 flex min-h-10 w-full items-center justify-between border-t border-stone-100 pt-3 text-left text-xs text-stone-600"
          >
            <span>Lead quality</span>
            <span className="flex items-center gap-2"><LeadQualityBadge quality={lead.leadQuality} /><ChevronRight className="h-3.5 w-3.5" /></span>
          </button>
          {lead.deleteRequest && (
            <div className="mt-4 flex items-center gap-3 rounded-[10px] border border-amber-200 bg-amber-50 px-4 py-3">
              <Clock className="w-4 h-4 text-amber-600 shrink-0" />
              <p className="text-xs font-semibold text-amber-800">
                Delete requested — waiting for admin review. The lead stays in place until an admin approves the request.
              </p>
            </div>
          )}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Lead details sections">
          {([
            ['overview', 'Overview'],
            ['activities', 'Activities'],
            ['history', 'History'],
            ['quality', 'Quality'],
          ] as const).map(([section, label]) => (
            <button
              key={section}
              type="button"
              role="tab"
              aria-selected={mobileSection === section}
              onClick={() => setMobileSection(section)}
              className={cn(
                'min-h-10 shrink-0 rounded-full border px-3.5 text-xs font-semibold',
                mobileSection === section ? 'border-[#978C21] bg-[#978C21] text-white' : 'border-stone-200 bg-white text-stone-600',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </section>

      {/* Corporate client link (065; clear/re-link in the polish batch) */}
      {(lead.corporateClientCode || lead.source === 'Corporate Client Group Insurance') && (
        <div className={cn(mobileSection === 'overview' ? 'block' : 'hidden md:block')}>
          <CorporateLinkCard
            lead={lead}
            canEdit={canAccess('lead_tracking', 'edit')}
            onChanged={(patch) => setLead(prev => prev ? {
              ...prev,
              corporateClientCode: patch.corporateClientCode || undefined,
              corporateClientName: patch.corporateClientName || undefined,
              source: patch.source || prev.source,
            } : prev)}
          />
        </div>
      )}

      {/* Lead Quality — server-authoritative explanation (score arrives with the lead record) */}
      <div className={cn('bg-white rounded-sm border border-slate-100 shadow-sm p-6', mobileSection === 'quality' ? 'block' : 'hidden md:block')}>
        <h3 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700 mb-1">Lead Quality</h3>
        <p className="text-[11px] text-slate-400 mb-4">Deterministic, explainable score computed on the server from operational sales signals — never demographics.</p>
        <LeadQualityPanel quality={lead.leadQuality} />
      </div>

      {/* Scheduled Activities — server-authoritative calendar (Step 5C) */}
      <div className={cn('bg-white rounded-sm border border-slate-100 shadow-sm p-6', mobileSection === 'activities' ? 'block' : 'hidden md:block')}>
        <h3 className="text-sm font-black uppercase tracking-[0.14em] text-slate-700 mb-4">Scheduled Activities</h3>
        <p className="text-[11px] text-slate-400 mb-4">Server-authoritative calendar (Asia/Dhaka, visibility-enforced) — calls, meetings, follow-ups and tasks tied to this lead. Stored in <code className="px-1 py-0.5 bg-slate-100 rounded text-[10px]">scheduled_activities</code>.</p>
        <form onSubmit={handleSchedule} className="grid grid-cols-1 md:grid-cols-5 gap-3 mb-6 bg-[#FBFAF8] border border-slate-100 p-4 rounded-sm">
          <select value={schedForm.activityType} onChange={e => setSchedForm({ ...schedForm, activityType: e.target.value as any })} className="border border-slate-200 rounded-sm px-2 py-2 text-xs bg-white">
            <option value="call">Call</option>
            <option value="meeting">Meeting</option>
            <option value="follow_up">Follow-up</option>
            <option value="task">Task</option>
          </select>
          <DateField mode="datetime" value={schedForm.scheduledAt} onChange={scheduledAt => setSchedForm({ ...schedForm, scheduledAt })} className="border border-slate-200 rounded-sm px-2 py-2 text-xs" required />
          <input type="text" placeholder="Title (optional)" value={schedForm.title} onChange={e => setSchedForm({ ...schedForm, title: e.target.value })} className="border border-slate-200 rounded-sm px-2 py-2 text-xs" />
          <input type="number" placeholder="Duration (min)" value={schedForm.durationMinutes} onChange={e => setSchedForm({ ...schedForm, durationMinutes: e.target.value })} className="border border-slate-200 rounded-sm px-2 py-2 text-xs" min={1} max={1440} />
          <select value={schedForm.priority} onChange={e => setSchedForm({ ...schedForm, priority: e.target.value })} className="border border-slate-200 rounded-sm px-2 py-2 text-xs bg-white">
            <option value="LOW">Low</option>
            <option value="NORMAL">Normal</option>
            <option value="MEDIUM">Medium</option>
            <option value="HIGH">High</option>
          </select>
          <input type="text" placeholder="Meeting type (optional)" value={schedForm.meetingType} onChange={e => setSchedForm({ ...schedForm, meetingType: e.target.value })} className="border border-slate-200 rounded-sm px-2 py-2 text-xs" />
          <input type="text" placeholder="Location (optional)" value={schedForm.location} onChange={e => setSchedForm({ ...schedForm, location: e.target.value })} className="border border-slate-200 rounded-sm px-2 py-2 text-xs" />
          <input type="text" placeholder="Remarks (optional)" value={schedForm.remarks} onChange={e => setSchedForm({ ...schedForm, remarks: e.target.value })} className="md:col-span-5 border border-slate-200 rounded-sm px-2 py-2 text-xs" />
          <button type="submit" disabled={schedSaving} className="bg-[#978C21] text-white text-xs font-bold px-3 py-2 rounded-sm disabled:opacity-50 md:col-span-2">Schedule</button>
        </form>
        {scheduled.length === 0 ? (
          <p className="text-xs text-slate-400 border border-dashed border-slate-200 rounded-sm px-4 py-6 text-center">No scheduled activities for this lead yet.</p>
        ) : (
          <div className="space-y-2">
            {scheduled.map(sa => {
              const isScheduled = String(sa.status).toLowerCase() === 'scheduled';
              const isEditing = editingId === sa.id;
              return (
              <div key={sa.id} className="border border-slate-100 rounded-sm px-3 py-2.5">
                {isEditing ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                      <input type="text" value={editForm.title} onChange={e=> setEditForm({...editForm, title:e.target.value})} placeholder="Title" className="border border-slate-200 rounded-sm px-2 py-1.5 text-xs" />
                      <DateField mode="datetime" value={editForm.scheduledAt} onChange={scheduledAt=> setEditForm({...editForm, scheduledAt})} className="border border-slate-200 rounded-sm px-2 py-1.5 text-xs" />
                      <input type="number" value={editForm.durationMinutes} onChange={e=> setEditForm({...editForm, durationMinutes:e.target.value})} placeholder="Duration" className="border border-slate-200 rounded-sm px-2 py-1.5 text-xs" min={1} max={1440} />
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                      <select value={editForm.priority} onChange={e=> setEditForm({...editForm, priority:e.target.value})} className="border border-slate-200 rounded-sm px-2 py-1.5 text-xs bg-white">
                        <option value="LOW">Low</option><option value="NORMAL">Normal</option><option value="MEDIUM">Medium</option><option value="HIGH">High</option>
                      </select>
                      <input type="text" value={editForm.meetingType} onChange={e=> setEditForm({...editForm, meetingType:e.target.value})} placeholder="Meeting type" className="border border-slate-200 rounded-sm px-2 py-1.5 text-xs" />
                      <input type="text" value={editForm.location} onChange={e=> setEditForm({...editForm, location:e.target.value})} placeholder="Location" className="border border-slate-200 rounded-sm px-2 py-1.5 text-xs" />
                    </div>
                    <input type="text" value={editForm.remarks} onChange={e=> setEditForm({...editForm, remarks:e.target.value})} placeholder="Remarks" className="w-full border border-slate-200 rounded-sm px-2 py-1.5 text-xs" />
                    <div className="flex gap-2 justify-end">
                      <button onClick={()=> setEditingId(null)} className="text-[11px] font-bold text-slate-500 border border-slate-200 px-3 py-1 rounded-sm">Cancel</button>
                      <button onClick={()=> handleUpdateScheduled(sa.id)} className="text-[11px] font-bold text-white bg-[#978C21] px-3 py-1 rounded-sm">Save</button>
                    </div>
                  </div>
                ) : (
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-slate-800 truncate">{sa.title || (sa.activityType === 'call' ? 'Call' : sa.activityType === 'meeting' ? 'Meeting' : sa.activityType === 'task' ? 'Task' : 'Follow-up')} · {sa.activityType} {(sa as any).priority ? `· ${(sa as any).priority}` : ''}</p>
                    <p className="text-[11px] text-slate-400">{formatDateTimeDdMmYyyy(sa.scheduledAt)} · {sa.status} {(sa as any).meetingType ? `· ${(sa as any).meetingType}` : ''} {(sa as any).location ? `· ${(sa as any).location}` : ''} {sa.remarks ? `· ${sa.remarks}` : ''}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
                    {isScheduled ? (
                      <>
                        <button onClick={() => handleCompleteScheduled(sa.id)} className="text-[11px] font-bold text-emerald-600 hover:text-emerald-800 border border-emerald-100 px-2 py-1 rounded-sm">Complete</button>
                        <button onClick={() => handleCancelScheduled(sa.id)} className="text-[11px] font-bold text-amber-600 hover:text-amber-800 border border-amber-100 px-2 py-1 rounded-sm">Cancel</button>
                        <button onClick={() => startEditScheduled(sa)} className="text-[11px] font-bold text-slate-600 hover:text-slate-800 border border-slate-200 px-2 py-1 rounded-sm">Edit</button>
                        <button onClick={() => handleDeleteScheduled(sa.id)} className="text-[11px] font-bold text-red-500 hover:text-red-700 border border-red-100 px-2 py-1 rounded-sm">Delete</button>
                      </>
                    ) : (
                      <>
                        <span className={`text-[10px] font-black uppercase tracking-wider px-2 py-1 rounded-sm border ${String(sa.status).toLowerCase()==='completed' ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-100 text-slate-500 border-slate-200'}`}>{sa.status}</span>
                        <button disabled className="text-[11px] font-bold text-slate-300 border border-slate-100 px-2 py-1 rounded-sm cursor-not-allowed">Edit</button>
                      </>
                    )}
                  </div>
                </div>
                )}
              </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Timeline */}
      <div className={cn('bg-white rounded-sm border border-slate-100 shadow-sm overflow-hidden', mobileSection === 'history' ? 'block' : 'hidden md:block')}>
        <div className="px-6 py-4 border-b border-slate-50 bg-[#FBFAF8] flex items-center justify-between flex-wrap gap-3">
          <h3 className="text-[12px] font-black text-brand-text uppercase tracking-[0.15em]">Timeline</h3>
          <div className="flex items-center gap-2 flex-wrap">
            {(['all', 'status', 'assignment', 'document', 'notification'] as const).map(f => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={cn(
                  "px-3 py-1.5 rounded-sm text-[9px] font-black uppercase tracking-widest border transition-all",
                  filter === f ? "bg-[#978C21] text-white border-[#978C21]" : "bg-white text-slate-400 border-slate-200"
                )}
              >
                {f === 'all' ? 'All' : f}
              </button>
            ))}
            <button
              onClick={() => setAddingDoc(v => !v)}
              className="px-3 py-1.5 rounded-sm text-[9px] font-black uppercase tracking-widest border border-[#978C21]/30 text-[#978C21] flex items-center gap-1 hover:bg-[#978C21]/5"
            >
              <Plus className="w-3 h-3" /> Add Document
            </button>
          </div>
        </div>

        {addingDoc && (
          <div className="px-6 py-4 border-b border-slate-50 bg-slate-50 flex flex-col md:flex-row gap-3 items-end">
            <div className="flex-1 w-full space-y-1">
              <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Document Name / Reference</label>
              <input value={docName} onChange={e => setDocName(e.target.value)} placeholder="e.g. NID copy, Signed proposal form"
                className="w-full bg-white border border-slate-200 rounded-sm px-4 py-2.5 text-[11px] font-bold outline-none focus:ring-2 focus:ring-[#978C21]/10" />
            </div>
            <div className="flex-1 w-full space-y-1">
              <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest">Note / Link (optional)</label>
              <input value={docNote} onChange={e => setDocNote(e.target.value)} placeholder="Drive link or note"
                className="w-full bg-white border border-slate-200 rounded-sm px-4 py-2.5 text-[11px] font-bold outline-none focus:ring-2 focus:ring-[#978C21]/10" />
            </div>
            <button onClick={handleAddDocument} className="bg-[#978C21] text-white px-6 py-2.5 rounded-sm font-black text-[10px] uppercase tracking-widest hover:bg-black transition-all whitespace-nowrap">
              Save
            </button>
          </div>
        )}

        <div className="p-6 space-y-1">
          {filteredTimeline.length === 0 ? (
            <p className="text-[11px] text-slate-300 uppercase tracking-widest italic text-center py-10">No timeline events yet</p>
          ) : (
            filteredTimeline.map((event, idx) => {
              const config = TYPE_CONFIG[event.type];
              const Icon = config.icon;
              return (
                <div key={event.id} className="flex gap-4 relative pb-6 last:pb-0">
                  {idx !== filteredTimeline.length - 1 && (
                    <div className="absolute left-[15px] top-8 bottom-0 w-px bg-slate-100" />
                  )}
                  <div className={cn("w-8 h-8 rounded-full flex items-center justify-center shrink-0 z-10", config.color)}>
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0 flex-1 pt-1">
                    <div className="flex items-center justify-between flex-wrap gap-1">
                      <p className="text-[11px] font-black text-brand-text">{event.title}</p>
                      <span className="text-[9px] text-slate-300 font-bold uppercase tracking-widest shrink-0">{new Date(event.date).toLocaleString()}</span>
                    </div>
                    {event.detail && <p className="text-[10px] text-slate-500 mt-1">{event.detail}</p>}
                    {event.by && <p className="text-[9px] text-slate-300 uppercase tracking-widest mt-1 font-bold">by {event.by}</p>}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
      {lead && (
        <ReassignLeadDialog
          lead={reassignOpen ? { id: lead.id, prospectName: lead.prospectName, assignedTo: lead.assignedTo } : null}
          onClose={() => setReassignOpen(false)}
          onReassigned={() => void load()}
        />
      )}
      {lead && (isAdmin ? (
        <DirectDeleteDialog
          lead={deleteDialogOpen ? lead : null}
          onClose={() => setDeleteDialogOpen(false)}
          onDeleted={handleDeleted}
        />
      ) : (
        <RequestDeleteDialog
          lead={deleteDialogOpen ? lead : null}
          onClose={() => setDeleteDialogOpen(false)}
          onRequested={markDeleteRequested}
        />
      ))}
    </div>
  );
}
