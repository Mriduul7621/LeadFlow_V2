/**
 * OverdueEscalationService — follow-up overdue >24h escalates to
 * the assignee's direct leader (Must Batch B, 2026-12-04, product
 * review Must #4).
 * ------------------------------------------------------------------
 * A lead whose next-follow-up date passes and stays untouched is
 * invisible to the leader until someone thinks to look. This
 * service rides the EXISTING morning run (PushReminderService's
 * daily cron — the same rider pattern as LeadSlaService): every
 * lead more than 24 hours past its next-follow-up date (non-
 * terminal, not deleted, assigned) creates exactly ONE in-app
 * notification (+ FCM push via the standard insert fan-out) to
 * the assignee's direct leader, naming the agent, the lead and
 * how overdue it is.
 *
 * TIMING HONESTY: the trigger is the daily 08:30 Dhaka cron, so
 * an escalation fires on the FIRST morning run after the lead
 * crosses 24h overdue — up to ~24h after the crossing, never
 * mid-day. No new Vercel cron is added (Hobby limits); the
 * meeting-reminder endpoint's external-scheduler pattern remains
 * available if Mahadi ever wants a tighter cadence.
 *
 * DEDUPE: the notification idempotency machinery (migration 040).
 * Key = eventType:leadId:leaderUserId:dueDateIso — the due date
 * IS the episode: the same unchanged overdue lead never re-
 * notifies (no daily spam), while a lead that gets a NEW date
 * and goes overdue again opens a new episode and may notify
 * again. A reassignment mid-episode notifies the new assignee's
 * leader (different recipient → different key).
 *
 * RECIPIENT: the assignee's direct leader — the first ACTIVE
 * upline entry from resolveUplineRecipients (the LeadSlaService
 * escalation precedent: direct manager, or the next active
 * leader up when the direct manager is inactive). No active
 * leader = no notification, counted in the summary.
 *
 * BOUNDARY: strictly more than 24h overdue (now − due > 24h).
 * Exactly 24h is not yet due; with a daily run the difference is
 * academic, but the rule is pinned in tests.
 *
 * The assignee's own morning push already carries their overdue
 * count (PushReminderService) — this service adds only the
 * leader escalation, never a second assignee alert.
 */

import { getPool } from '../database/connection.js';
import { createId, fallbackStore } from '../fallbackStore.js';
import { storedTimestampIso } from '../utils/businessTime.js';
import {
  getTerminalStatusNames,
  getTerminalStatusNamesFallback,
} from './StageRulesService.js';
import { useDb } from '../routes/production/shared.js';
import {
  buildIdempotencyKey,
  insertNotificationWithIdempotency,
  resolveUplineRecipients,
} from './NotificationService.js';
import { fcmRouteForNotification, publishToUserTopic } from './FcmService.js';

export const OVERDUE_ESCALATION_EVENT = 'lead-overdue-escalated';

/** Escalate when the follow-up is MORE than this far past due. */
export const OVERDUE_ESCALATION_THRESHOLD_MS = 24 * 3600 * 1000;

const DAY_MS = 24 * 3600 * 1000;

function toMs(value: unknown): number | null {
  if (value == null || value === '') return null;
  const t = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(t) ? t : null;
}

/**
 * Pure boundary rule: is this next-follow-up date more than 24h
 * past due at `now`? Exactly 24h is NOT due (strictly greater).
 */
export function isOverdueEscalationDue(
  nextFollowUpAt: string | Date | null | undefined,
  now: Date = new Date(),
): boolean {
  const dueMs = toMs(nextFollowUpAt);
  if (dueMs === null) return false;
  return now.getTime() - dueMs > OVERDUE_ESCALATION_THRESHOLD_MS;
}

/** Whole overdue days for the message copy (>= 1 when due). */
export function overdueDaysText(nextFollowUpAt: string | Date, now: Date = new Date()): string {
  const dueMs = toMs(nextFollowUpAt);
  if (dueMs === null) return '1';
  return String(Math.max(1, Math.floor((now.getTime() - dueMs) / DAY_MS)));
}

/** Dhaka short date (DD MMM) for the message copy. */
function dhakaShortDate(value: string | Date): string {
  const ms = toMs(value);
  if (ms === null) return '';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    day: '2-digit',
    month: 'short',
  }).format(new Date(ms));
}

export interface OverdueEscalationCandidate {
  leadId: string;
  leadCode: string;
  customerName: string;
  assigneeUserId: string;
  assigneeEmployeeId: string;
  assigneeName: string;
  /** Stored next_follow_up_at, serialized as a UTC ISO instant. */
  dueAtIso: string;
}

export interface OverdueEscalationRunSummary {
  /** Leads more than 24h overdue seen this run. */
  scanned: number;
  /** Leader notifications actually created (dedupe skips excluded). */
  escalated: number;
  /** Inserts skipped because this episode already notified. */
  deduped: number;
  /** Candidates with no active leader to notify. */
  skippedNoLeader: number;
}

const EMPTY_RUN: OverdueEscalationRunSummary = {
  scanned: 0,
  escalated: 0,
  deduped: 0,
  skippedNoLeader: 0,
};

function escalationTitle(): string {
  return 'Follow-up Overdue — Team Alert';
}

function escalationMessage(c: OverdueEscalationCandidate, now: Date): string {
  const days = overdueDaysText(c.dueAtIso, now);
  const due = dhakaShortDate(c.dueAtIso);
  return (
    `Lead '${c.customerName}' (${c.leadCode}) assigned to ${c.assigneeName} (${c.assigneeEmployeeId}) ` +
    `is ${days} day${days === '1' ? '' : 's'} overdue — the follow-up was due ${due} and is still open. ` +
    `Please check with the agent.`
  );
}

/* ====================================================================
   Scan (DB + demo mirrors)
==================================================================== */

async function scanCandidatesDb(now: Date): Promise<OverdueEscalationCandidate[]> {
  const terminal = await getTerminalStatusNames();
  const cutoffIso = new Date(now.getTime() - OVERDUE_ESCALATION_THRESHOLD_MS).toISOString();
  // Strictly more than 24h past due: next_follow_up_at < now − 24h.
  const result = await getPool().query(
    `SELECT l.id, l.lead_code, l.customer_name, l.assigned_to,
            l.next_follow_up_at,
            au.employee_id AS assignee_employee_id,
            au.full_name AS assignee_name
       FROM leads l
       JOIN users au ON au.id = l.assigned_to
      WHERE l.is_deleted = FALSE
        AND l.assigned_to IS NOT NULL
        AND l.next_follow_up_at IS NOT NULL
        AND l.next_follow_up_at < $1::timestamp
        AND l.current_status <> ALL($2::text[])`,
    [cutoffIso, terminal],
  );
  const candidates: OverdueEscalationCandidate[] = [];
  for (const row of result.rows as any[]) {
    const dueAtIso = storedTimestampIso(row.next_follow_up_at);
    if (!dueAtIso || !isOverdueEscalationDue(dueAtIso, now)) continue;
    candidates.push({
      leadId: String(row.id),
      leadCode: row.lead_code || String(row.id),
      customerName: row.customer_name || 'Unknown',
      assigneeUserId: String(row.assigned_to),
      assigneeEmployeeId: String(row.assignee_employee_id || ''),
      assigneeName: String(row.assignee_name || row.assignee_employee_id || ''),
      dueAtIso,
    });
  }
  return candidates;
}

function demoUserIsActive(u: any): boolean {
  return String(u?.status || '').toLowerCase() !== 'inactive' && u?.isActive !== false;
}

function scanCandidatesDemo(now: Date): OverdueEscalationCandidate[] {
  const terminalSet = new Set(
    getTerminalStatusNamesFallback().map(s => s.toLowerCase()),
  );
  const candidates: OverdueEscalationCandidate[] = [];
  for (const lead of (fallbackStore.leads as any[]) || []) {
    if (lead.is_deleted === true || lead.isDeleted === true) continue;
    const assignedTo = String(lead.assignedTo || '').trim();
    if (!assignedTo) continue;
    if (terminalSet.has(String(lead.currentStatus || '').toLowerCase())) continue;
    const dueRaw = lead.nextFollowUpDate || lead.next_follow_up_at;
    if (!isOverdueEscalationDue(dueRaw, now)) continue;
    const assignee = (fallbackStore.users as any[]).find(
      u => String(u.employeeId || '').toUpperCase() === assignedTo.toUpperCase(),
    );
    if (!assignee) continue;
    const dueAtIso = storedTimestampIso(dueRaw);
    if (!dueAtIso) continue;
    candidates.push({
      leadId: String(lead.id),
      leadCode: String((lead as any).leadCode || lead.id),
      customerName: lead.customerName || lead.prospectName || 'Unknown',
      assigneeUserId: String(assignee.id),
      assigneeEmployeeId: String(assignee.employeeId || ''),
      assigneeName: String(assignee.fullName || assignee.name || assignee.employeeId || ''),
      dueAtIso,
    });
  }
  return candidates;
}

/** Every lead currently more than 24h past its follow-up date. */
export async function findOverdueEscalationCandidates(
  now: Date = new Date(),
): Promise<OverdueEscalationCandidate[]> {
  return useDb() ? scanCandidatesDb(now) : scanCandidatesDemo(now);
}

/* ====================================================================
   Escalation (idempotent leader notification)
==================================================================== */

async function escalateDb(
  candidate: OverdueEscalationCandidate,
  now: Date,
  summary: OverdueEscalationRunSummary,
): Promise<void> {
  const pool = getPool();
  // Direct leader = first ACTIVE upline entry (LeadSlaService
  // precedent). The assignee themself is never a recipient.
  const upline = await resolveUplineRecipients(
    pool, candidate.assigneeUserId, candidate.assigneeEmployeeId,
  );
  const leader = upline.find(m => m.userId !== candidate.assigneeUserId);
  if (!leader) {
    summary.skippedNoLeader++;
    return;
  }
  const row = await insertNotificationWithIdempotency(pool, {
    userId: leader.userId,
    recipientKey: leader.employeeId,
    title: escalationTitle(),
    message: escalationMessage(candidate, now),
    eventType: OVERDUE_ESCALATION_EVENT,
    // The due date IS the episode: same unchanged overdue lead
    // dedupes forever; a new date opens a new episode.
    idempotencyKey: buildIdempotencyKey(
      OVERDUE_ESCALATION_EVENT, candidate.leadId, leader.userId, candidate.dueAtIso,
    ),
    leadId: candidate.leadId,
    leadCode: candidate.leadCode,
    referenceType: 'lead',
  });
  if (row) summary.escalated++;
  else summary.deduped++;
}

function escalateDemo(
  candidate: OverdueEscalationCandidate,
  now: Date,
  summary: OverdueEscalationRunSummary,
): void {
  const store = fallbackStore as any;
  if (!Array.isArray(store.notifications)) store.notifications = [];
  const existingKeys = new Set(
    store.notifications.map((n: any) => n.idempotencyKey).filter(Boolean),
  );

  // Direct leader = first ACTIVE hop of the demo managerId walk
  // (mirrors the DB path's first-active-upline rule).
  const assignee = (fallbackStore.users as any[]).find(
    u => String(u.id) === candidate.assigneeUserId,
  );
  let leader: any = null;
  let currentEmpId = String(assignee?.managerId || assignee?.reportingManagerId || '');
  const visited = new Set<string>([candidate.assigneeEmployeeId.toUpperCase()]);
  let depth = 0;
  while (currentEmpId && depth < 20) {
    if (visited.has(currentEmpId.toUpperCase())) break;
    visited.add(currentEmpId.toUpperCase());
    const mgr = (fallbackStore.users as any[]).find(
      u => String(u.employeeId || '').toUpperCase() === currentEmpId.toUpperCase(),
    );
    if (!mgr) break;
    if (demoUserIsActive(mgr)) {
      leader = mgr;
      break;
    }
    currentEmpId = String(mgr.managerId || mgr.reportingManagerId || '');
    depth++;
  }
  if (!leader) {
    summary.skippedNoLeader++;
    return;
  }

  // Demo convention (mirrors LeadSlaService demo): keys are built
  // on the recipient's employee id.
  const key = buildIdempotencyKey(
    OVERDUE_ESCALATION_EVENT, candidate.leadId, String(leader.employeeId), candidate.dueAtIso,
  );
  if (existingKeys.has(key)) {
    summary.deduped++;
    return;
  }
  const message = escalationMessage(candidate, now);
  store.notifications.push({
    id: createId('notification'),
    userId: leader.id,
    title: escalationTitle(),
    message,
    leadId: candidate.leadId,
    read: false,
    date: new Date().toISOString(),
    eventType: OVERDUE_ESCALATION_EVENT,
    idempotencyKey: key,
  });
  summary.escalated++;
  // FCM fan-out (fire-and-forget), mirroring the DB path's insert hook.
  void publishToUserTopic({
    employeeId: String(leader.employeeId),
    title: escalationTitle(),
    body: message,
    route: fcmRouteForNotification({
      eventType: OVERDUE_ESCALATION_EVENT, referenceType: 'lead',
      leadId: candidate.leadId, leadCode: candidate.leadCode,
    }),
  }).catch(() => undefined);
}

/**
 * One escalation pass: notify the direct leader of every lead
 * more than 24h past its follow-up date that has not already
 * escalated for its current due date. Idempotent — re-running
 * creates nothing new. Individual failures are logged, never
 * fatal. Rides the daily morning run (PushReminderService).
 */
export async function runOverdueEscalations(
  now: Date = new Date(),
): Promise<OverdueEscalationRunSummary> {
  const summary: OverdueEscalationRunSummary = { ...EMPTY_RUN };
  const candidates = await findOverdueEscalationCandidates(now);
  summary.scanned = candidates.length;
  for (const candidate of candidates) {
    try {
      if (useDb()) await escalateDb(candidate, now, summary);
      else escalateDemo(candidate, now, summary);
    } catch (error: any) {
      console.warn(
        `[overdue-escalation] failed for lead ${candidate.leadCode}: ${error?.message || 'unknown error'}`,
      );
    }
  }
  console.log(
    `[overdue-escalation] run complete: scanned=${summary.scanned} escalated=${summary.escalated} ` +
    `deduped=${summary.deduped} skippedNoLeader=${summary.skippedNoLeader}`,
  );
  return summary;
}
