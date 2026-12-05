import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, ChevronDown, Clock3, MapPinned, Pencil, X } from 'lucide-react';
import { toast } from 'sonner';
import { usePermissions } from '../../shared/hooks/usePermissions';
import { useAuthStore } from '../../auth/store/authStore';
import { userService } from '../../users/services/userService';
import type { User } from '../../shared/types';
import { EnterprisePageHeader } from '../../workspace/components/EnterprisePrimitives';
import {
  roadshowService,
  type Roadshow,
  type RoadshowInput,
  type RoadshowStatus,
} from '../services/roadshowService';
import NoAccessYet from '../../shared/components/NoAccessYet';
import { isForbiddenError } from '../../shared/api/forbidden';
import { dhakaYmdParts } from '../../workspace/utils/enterpriseData';

/**
 * RoadshowPage — Role Redesign Batch 4 (Manager board screen 11,
 * audit M11). Board look, live behaviour:
 *   - single list, no tab bar (M11-2): the add form opens from
 *     the bottom "＋ Plan roadshow" button (M11-4); the old
 *     Performance tab's stage breakdown lives in each executed
 *     roadshow's expanded detail (M11-9), still report-gated.
 *   - two stat tiles (M11-3) computed from the same list payload
 *     (the list endpoint already carries totalLeads /
 *     convertedLeads / stageBreakdown — no extra request).
 *   - board status words on the pill (M11-5): Scheduled /
 *     Completed / Rescheduled / Cancelled, with a pending
 *     roadshow scheduled today (Dhaka) reading "Live now" —
 *     display only; the stored workflow values are unchanged
 *     and the Execute/Cancel actions keep their verbs (M11-8).
 *   - inline card stats (M11-6/M11-7): "{N} leads so far" while
 *     live, "Team of {N} assigned" while scheduled,
 *     "{N} leads • {M} converted" once completed.
 */

interface RoadshowFormState {
  organization: string;
  location: string;
  scheduledAt: string;
  assignedUserIds: string[];
  status: RoadshowStatus;
}

const EMPTY_FORM: RoadshowFormState = {
  organization: '',
  location: '',
  scheduledAt: '',
  assignedUserIds: [],
  status: 'pending',
};

// M11-5 (Batch 4): the board's status words. Display only — the
// stored values stay pending/execute/reschedule/cancel.
const STATUS_LABEL: Record<RoadshowStatus, string> = {
  pending: 'Scheduled',
  execute: 'Completed',
  reschedule: 'Rescheduled',
  cancel: 'Cancelled',
};

function dateInputValue(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Date unavailable';
  return new Intl.DateTimeFormat('en-BD', {
    timeZone: 'Asia/Dhaka',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

/** Board card date line pieces (M11): "Today • 4:00 PM" etc. */
function dhakaDayLabel(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Date unavailable';
  const { y, m, d } = dhakaYmdParts(date);
  const today = dhakaYmdParts(new Date());
  const diff = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(today.y, today.m - 1, today.d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Dhaka', day: 'numeric', month: 'short' }).format(date);
}

function dhakaTimeLabel(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

function isScheduledToday(value: string): boolean {
  return dhakaDayLabel(value) === 'Today';
}

/** The board's display status (M11-5). */
function displayStatus(roadshow: Roadshow): { label: string; tone: string } {
  if (roadshow.status === 'pending' && isScheduledToday(roadshow.scheduledAt)) {
    return { label: 'Live now', tone: 'bg-emerald-50 text-emerald-800' };
  }
  const tone: Record<RoadshowStatus, string> = {
    pending: 'bg-sky-50 text-sky-800',
    execute: 'bg-stone-100 text-stone-600',
    reschedule: 'bg-amber-50 text-amber-800',
    cancel: 'bg-stone-100 text-stone-500',
  };
  return { label: STATUS_LABEL[roadshow.status], tone: tone[roadshow.status] };
}

function toInput(form: RoadshowFormState): RoadshowInput {
  return {
    organization: form.organization.trim(),
    location: form.location.trim(),
    scheduledAt: dhakaLocalToIso(form.scheduledAt),
    assignedUserIds: form.assignedUserIds,
  };
}

function dhakaLocalToIso(value: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error('Enter a valid roadshow date and time.');
  const [, year, month, day, hour, minute] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour) - 6, Number(minute))).toISOString();
}

function StatusPill({ roadshow }: { roadshow: Roadshow }) {
  const { label, tone } = displayStatus(roadshow);
  return <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-semibold ${tone}`}>{label}</span>;
}

/** The board's inline card stat line (M11-6/M11-7). */
function cardStatLine(roadshow: Roadshow): string | null {
  if (roadshow.status === 'execute') {
    return `${roadshow.totalLeads} leads • ${roadshow.convertedLeads} converted`;
  }
  if (roadshow.status === 'pending' && isScheduledToday(roadshow.scheduledAt)) {
    return `${roadshow.totalLeads} leads so far`;
  }
  if (roadshow.status === 'pending' || roadshow.status === 'reschedule') {
    const n = roadshow.assignedUsers.length;
    return `Team of ${n} assigned`;
  }
  return null;
}

export default function RoadshowPage() {
  const { canAccess, userRoleNormalized } = usePermissions();
  const { user: currentUser } = useAuthStore();
  const canView = canAccess('roadshow_follow_up', 'view');
  const canCreate = canAccess('roadshow_follow_up', 'create');
  const canEdit = canAccess('roadshow_follow_up', 'edit');
  const canCancel = canAccess('roadshow_follow_up', 'cancel');
  const canReport = canAccess('roadshow_follow_up', 'report');
  const isAdmin = userRoleNormalized === 'ADMIN' || userRoleNormalized === 'SUPERADMIN';

  const [roadshows, setRoadshows] = useState<Roadshow[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  // F3: a 403 from /api/roadshows is a missing grant, not a failed fetch.
  const [forbidden, setForbidden] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingCreatorId, setEditingCreatorId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<RoadshowFormState>(EMPTY_FORM);

  const activeUsers = useMemo(
    () => users.filter(person => person.status === 'Active' || person.employmentStatus === 'Active'),
    [users],
  );

  // M11-3 (Batch 4): the board's two stat tiles, from the list
  // payload itself. "This month" is the Dhaka calendar month of
  // the schedule; done = executed, upcoming = scheduled or
  // rescheduled (cancelled counted in the total and named when
  // present, so the figures always add up).
  const stats = useMemo(() => {
    const now = dhakaYmdParts(new Date());
    let monthTotal = 0;
    let done = 0;
    let upcoming = 0;
    let cancelled = 0;
    let captured = 0;
    let converted = 0;
    for (const roadshow of roadshows) {
      captured += roadshow.totalLeads;
      converted += roadshow.convertedLeads;
      const at = new Date(roadshow.scheduledAt);
      if (!Number.isFinite(at.getTime())) continue;
      const parts = dhakaYmdParts(at);
      if (parts.y !== now.y || parts.m !== now.m) continue;
      monthTotal += 1;
      if (roadshow.status === 'execute') done += 1;
      else if (roadshow.status === 'cancel') cancelled += 1;
      else upcoming += 1;
    }
    return { monthTotal, done, upcoming, cancelled, captured, converted };
  }, [roadshows]);

  const loadRoadshows = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setForbidden(false);
    try {
      setRoadshows(await roadshowService.list());
    } catch (error) {
      if (isForbiddenError(error)) {
        setRoadshows([]);
        setForbidden(true);
      } else {
        setLoadError(error instanceof Error ? error.message : 'Roadshows could not be loaded.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadRoadshows(); }, [loadRoadshows]);

  useEffect(() => {
    if (!canCreate && !canEdit) return;
    userService.getAllUsers()
      .then(setUsers)
      .catch(error => toast.error(error instanceof Error ? error.message : 'Assignee list could not be loaded.'));
  }, [canCreate, canEdit]);

  const resetForm = () => {
    setEditingId(null);
    setEditingCreatorId(null);
    setForm(EMPTY_FORM);
    setShowForm(false);
  };

  const beginEdit = (roadshow: Roadshow) => {
    if (!canEdit || (roadshow.status === 'execute' && !isAdmin) || (roadshow.status === 'cancel' && !isAdmin)) return;
    setSelectedId(roadshow.id);
    setEditingId(roadshow.id);
    setEditingCreatorId(roadshow.createdBy);
    setShowForm(true);
    setForm({
      organization: roadshow.organization,
      location: roadshow.location,
      scheduledAt: dateInputValue(roadshow.scheduledAt),
      assignedUserIds: roadshow.assignedUsers.map(person => person.id),
      status: roadshow.status,
    });
  };

  // Assignment rule: the assigned people are exactly the roadshow's
  // creator plus the picked "assist" users — the creator's row is pinned
  // in the picker below and always sent, so a roadshow can be saved with
  // zero assists (creator only).
  const pinnedAssigneeId = editingId ? editingCreatorId : (currentUser?.id ?? null);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form.organization.trim() || !form.location.trim() || !form.scheduledAt) {
      toast.error('Organization, location, and date/time are required.');
      return;
    }
    if (Number.isNaN(new Date(form.scheduledAt).getTime())) {
      toast.error('Enter a valid roadshow date and time.');
      return;
    }
    if (form.status === 'cancel' && !canCancel && !isAdmin) {
      toast.error('You do not have permission to cancel Roadshows.');
      return;
    }
    setSaving(true);
    try {
      const input = toInput({
        ...form,
        assignedUserIds: [...new Set([...(pinnedAssigneeId ? [pinnedAssigneeId] : []), ...form.assignedUserIds])],
      });
      if (editingId) {
        await roadshowService.update(editingId, { ...input, status: form.status });
        toast.success(form.status === 'execute' ? 'Roadshow executed. Its source code is now active.' : 'Roadshow updated.');
      } else {
        await roadshowService.create(input);
        toast.success('Roadshow added.');
      }
      resetForm();
      await loadRoadshows();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Roadshow could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const changeStatus = async (roadshow: Roadshow, status: RoadshowStatus) => {
    if (status === 'cancel' && !canCancel && !isAdmin) {
      toast.error('You do not have permission to cancel Roadshows.');
      return;
    }
    if (status !== 'cancel' && !canEdit && !isAdmin) {
      toast.error('You do not have permission to edit Roadshows.');
      return;
    }
    if (roadshow.status === 'execute' && !isAdmin) return;
    try {
      await roadshowService.update(roadshow.id, { status });
      toast.success(status === 'execute' ? 'Roadshow executed. Its source code is now active.' : `Roadshow marked ${STATUS_LABEL[status].toLowerCase()}.`);
      await loadRoadshows();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Roadshow status could not be updated.');
    }
  };

  if (!canView) {
    return (
      <div className="ep-page" style={{ maxWidth: 640 }}>
        <div className="ep-card" style={{ textAlign: 'center' }}>
          <h2 className="text-lg font-semibold text-stone-800">Roadshow access unavailable</h2>
          <p className="ep-muted" style={{ marginTop: 8 }}>Your role does not have permission to view Roadshow Follow-up.</p>
        </div>
      </div>
    );
  }

  const formOpen = showForm || Boolean(editingId);

  return (
    <div className="ep-page" style={{ maxWidth: 1024 }}>
      {/* M11-1 (Batch 4): no BackButton — the board's Roadshow
          screen is top-level; navigation runs through the shell. */}
      <EnterprisePageHeader path="/roadshows" />

      {/* M11-3 (Batch 4): the board's stat tiles. */}
      {!loading && !forbidden && !loadError && (
        <div className="ep-stat-tiles ep-stat-tiles--two" style={{ marginBottom: 18 }}>
          <div className="ep-stat-tile">
            <div className="ep-stat-value">{stats.monthTotal}</div>
            <div className="ep-stat-label">This month</div>
            <div className="ep-stat-sub">
              {stats.done} done • {stats.upcoming} upcoming
              {stats.cancelled > 0 ? ` • ${stats.cancelled} cancelled` : ''}
            </div>
          </div>
          <div className="ep-stat-tile">
            <div className="ep-stat-value">{stats.captured}</div>
            <div className="ep-stat-label">Leads captured</div>
            <div className="ep-stat-sub">{stats.converted} converted so far</div>
          </div>
        </div>
      )}

      {formOpen && (
        <form onSubmit={submit} className="ep-card space-y-5" style={{ marginBottom: 18 }}>
          <div className="ep-cardhead">
            <div>
              <h3>{editingId ? 'Update Roadshow' : 'Plan Roadshow'}</h3>
              <div className="ep-muted">Enter the host organization, venue, schedule and assigned team.</div>
            </div>
            <button type="button" onClick={resetForm} className="ep-btn" aria-label="Close roadshow form"><X className="h-4 w-4" /></button>
          </div>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-1.5 text-xs font-medium text-stone-600">
              Organization
              <input required maxLength={255} value={form.organization} onChange={event => setForm(current => ({ ...current, organization: event.target.value }))} className="ep-input" placeholder="Organization name" />
            </label>
            <label className="space-y-1.5 text-xs font-medium text-stone-600">
              Location
              <input required maxLength={255} value={form.location} onChange={event => setForm(current => ({ ...current, location: event.target.value }))} className="ep-input" placeholder="Venue or area" />
            </label>
            <label className="space-y-1.5 text-xs font-medium text-stone-600">
              Date and time
              <input required type="datetime-local" value={form.scheduledAt} onChange={event => setForm(current => ({ ...current, scheduledAt: event.target.value }))} className="ep-input" />
              <span className="block text-[11px] text-stone-400">Bangladesh time (Asia/Dhaka)</span>
            </label>
            {editingId && (
              <label className="space-y-1.5 text-xs font-medium text-stone-600">
                Status
                <select value={form.status} onChange={event => setForm(current => ({ ...current, status: event.target.value as RoadshowStatus }))} className="ep-select">
                  {ROADSHOW_STATUSES.filter(status => status !== 'cancel' || canCancel || isAdmin).map(status => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
                </select>
              </label>
            )}
          </div>
          <fieldset className="space-y-2">
            <legend className="text-xs font-semibold text-stone-700">Assist users <span className="font-normal text-stone-500">(the creator is always assigned — pick who assists)</span></legend>
            {activeUsers.length === 0 ? (
              <p className="text-xs text-stone-500">No active users are available to assign.</p>
            ) : (
              <div className="grid max-h-48 gap-2 overflow-y-auto rounded-lg border border-stone-200 p-3 sm:grid-cols-2">
                {activeUsers.map(person => {
                  const isPinned = pinnedAssigneeId != null && person.id === pinnedAssigneeId;
                  const checked = isPinned || form.assignedUserIds.includes(person.id);
                  return (
                    <label key={person.id} className="flex min-h-10 items-center gap-2 rounded-md px-2 text-sm text-stone-700 hover:bg-stone-50">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={isPinned}
                        onChange={event => setForm(current => ({
                          ...current,
                          assignedUserIds: event.target.checked
                            ? [...current.assignedUserIds, person.id]
                            : current.assignedUserIds.filter(id => id !== person.id),
                        }))}
                      />
                      <span className="truncate">{person.name} <span className="text-xs text-stone-400">· {person.employeeId}{isPinned ? (editingId ? ' · Creator — always assigned' : ' · You, the creator — always assigned') : ''}</span></span>
                    </label>
                  );
                })}
              </div>
            )}
          </fieldset>
          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={saving} className="ep-btn ep-btn-primary">
              {saving ? 'Saving…' : editingId ? 'Save changes' : 'Add Roadshow'}
            </button>
            {editingId && form.status === 'execute' && (
              <p className="text-xs text-amber-700">Executing locks this record for everyone except administrators.</p>
            )}
          </div>
        </form>
      )}

      {!editingId && (
        <section className="space-y-3">
          {forbidden ? (
            <NoAccessYet module="Roadshow Follow-up" hint="Roadshows are a separate grant from the leads module." />
          ) : loadError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              <span>{loadError}</span>
              <button type="button" onClick={() => void loadRoadshows()} className="font-semibold underline underline-offset-2">Retry</button>
            </div>
          )}
          {loading ? (
            <div className="ep-card"><p className="ep-empty" style={{ textAlign: 'center' }}>Loading Roadshows…</p></div>
          ) : forbidden || loadError ? null : roadshows.length === 0 ? (
            <div className="ep-card" style={{ textAlign: 'center' }}>
              <MapPinned className="mx-auto h-7 w-7 text-stone-400" />
              <p className="mt-3 text-sm font-semibold text-stone-700">No Roadshows added</p>
              <p className="mt-1 text-xs text-stone-500">Roadshows created for your team will appear here.</p>
            </div>
          ) : (
            <>
              {/* M11-10 (Batch 4): the board's list heading. */}
              <h3 className="ep-section-title">All roadshows</h3>
              {roadshows.map(roadshow => {
                const isSelected = selectedId === roadshow.id;
                const locked = roadshow.status === 'execute' || roadshow.status === 'cancel';
                const canManage = canEdit && (!locked || isAdmin);
                const statLine = cardStatLine(roadshow);
                return (
                  <article key={roadshow.id} className="ep-card" style={{ padding: 0, overflow: 'hidden' }}>
                    <button type="button" onClick={() => setSelectedId(isSelected ? null : roadshow.id)} aria-expanded={isSelected} className="flex min-h-[76px] w-full items-center gap-3 px-4 py-3 text-left sm:px-5">
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-semibold text-stone-800">{roadshow.organization}</span>
                          <StatusPill roadshow={roadshow} />
                        </span>
                        <span className="mt-1 block truncate text-xs text-stone-500">
                          {roadshow.status === 'execute'
                            ? `${dhakaDayLabel(roadshow.scheduledAt)} • Completed`
                            : `${dhakaDayLabel(roadshow.scheduledAt)} • ${dhakaTimeLabel(roadshow.scheduledAt)} • ${roadshow.location}`}
                        </span>
                        {statLine && (
                          <span className="mt-0.5 block text-xs font-semibold text-stone-700">{statLine}</span>
                        )}
                      </span>
                      <ChevronDown className={`h-4 w-4 shrink-0 text-stone-400 transition-transform ${isSelected ? 'rotate-180' : ''}`} />
                    </button>
                    {isSelected && (
                      <div className="space-y-4 border-t border-stone-100 px-4 py-4 sm:px-5">
                        <div className="grid gap-3 text-sm sm:grid-cols-2">
                          <p><span className="text-xs text-stone-500">Organization</span><span className="mt-0.5 block font-medium text-stone-800">{roadshow.organization}</span></p>
                          <p><span className="text-xs text-stone-500">Location</span><span className="mt-0.5 block font-medium text-stone-800">{roadshow.location}</span></p>
                          <p><span className="text-xs text-stone-500">Date & time</span><span className="mt-0.5 flex items-center gap-1.5 font-medium text-stone-800"><Clock3 className="h-3.5 w-3.5 text-stone-400" />{formatDate(roadshow.scheduledAt)}</span></p>
                          <p><span className="text-xs text-stone-500">Assigned team</span><span className="mt-0.5 block font-medium text-stone-800">{roadshow.assignedUsers.map(person => person.name).join(', ') || 'No assignees'}</span></p>
                        </div>
                        {roadshow.sourceCode && (
                          <div className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
                            Lead source code <strong>{roadshow.sourceCode}</strong> · {roadshow.totalLeads} collected · {roadshow.convertedLeads} converted
                          </div>
                        )}
                        {/* M11-9 (Batch 4): the old Performance tab's
                            stage breakdown, rehoused in the detail —
                            still gated on the report permission. */}
                        {canReport && roadshow.stageBreakdown.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {roadshow.stageBreakdown.map(stage => (
                              <span key={stage.status} className="ep-pill">{stage.status || 'Unassigned'} · {stage.count}</span>
                            ))}
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          {canManage && (
                            <button type="button" onClick={() => beginEdit(roadshow)} className="ep-btn">
                              <Pencil className="h-3.5 w-3.5" /> Edit
                            </button>
                          )}
                          {roadshow.status !== 'execute' && roadshow.status !== 'cancel' && canEdit && (
                            <button type="button" onClick={() => void changeStatus(roadshow, 'execute')} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800">
                              <Check className="h-4 w-4" /> Execute
                            </button>
                          )}
                          {roadshow.status !== 'execute' && roadshow.status !== 'cancel' && canCancel && (
                            <button type="button" onClick={() => void changeStatus(roadshow, 'cancel')} className="ep-btn">
                              <X className="h-4 w-4" /> Cancel
                            </button>
                          )}
                          {roadshow.status === 'execute' && !isAdmin && <span className="text-xs text-stone-500">Executed roadshows are locked.</span>}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </>
          )}
        </section>
      )}

      {/* M11-4 (Batch 4): the board's bottom "＋ Plan roadshow"
          button opens the add form (the old Add tab). */}
      {canCreate && !formOpen && (
        <div className="ep-board-actions">
          <button
            type="button"
            className="ep-board-btn ep-board-btn--olive"
            onClick={() => { resetForm(); setShowForm(true); }}
          >
            ＋ Plan roadshow
          </button>
        </div>
      )}
    </div>
  );
}

const ROADSHOW_STATUSES: RoadshowStatus[] = ['pending', 'execute', 'reschedule', 'cancel'];
