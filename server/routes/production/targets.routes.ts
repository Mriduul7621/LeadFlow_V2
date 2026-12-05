/**
 * production/targets.routes.ts — TARGETS domain of the production API
 * (Phase 3 Targets, Mahadi 2026-11-21; build ordered 2026-12-06).
 * ------------------------------------------------------------------
 * Monthly per-person ৳ premium targets (migration 068):
 *
 *   GET  /targets/my?period=YYYY-MM    — the caller's own target +
 *                                        live progress (Employee
 *                                        home card).
 *   GET  /targets/team?period=YYYY-MM  — per-person target vs
 *                                        achieved for the caller's
 *                                        scoped overview set (the
 *                                        Team Overview rollup + the
 *                                        set-target page's data).
 *                                        Same people set and gate
 *                                        as the follow-up league
 *                                        (requireAuth + leads.view).
 *   POST /targets                      — set/update ONE person's
 *                                        target. Manager scope or
 *                                        Admin ONLY (Mahadi's
 *                                        decision: Team Leads and
 *                                        Employees cannot set).
 *
 * The set gate mirrors requireAdmin's DB-fresh contract: the role
 * is resolved from the database via getCallerDbInfo (never the
 * JWT claim), Manager scope is the enterprise Manager arm
 * (callerHasTeamScope().managerScope — FullTeam/Organization
 * data visibility), and every failure denies (fail closed). A
 * Manager may set targets only for people inside their own
 * visibility scope; an Admin for anyone. The person is resolved
 * against the scoped overview set, so an out-of-scope id answers
 * 404 (no existence leak, the KPI drill-down precedent).
 *
 * Notification (Mahadi's notification-by-default rule): a target
 * that is created or whose amount changes notifies the agent —
 * in-app row + FCM via the standard idempotent insert, published
 * AFTER commit (polish-batch pattern). Re-saving the same amount
 * notifies nobody (a client retry can never double-notify), and
 * setting your own target never notifies yourself. The insert
 * rides a SAVEPOINT inside the target transaction so a
 * notification failure can never roll back the target itself.
 *
 * Progress is computed live by TargetsService (conversion-date
 * fallback chain + collectedNCP — the Corporate premium basis);
 * nothing about progress is stored.
 */
import { Router } from 'express';
import { getPool } from '../../database/connection.js';
import { createId, fallbackStore } from '../../fallbackStore.js';
import {
  buildIdempotencyKey,
  flushDeferredFcmPublishes,
  insertNotificationWithIdempotency,
} from '../../services/NotificationService.js';
import type { FcmPublishInput } from '../../services/FcmService.js';
import {
  computeAchievedByAssignee,
  EMPTY_ACHIEVED,
  getTarget,
  listTargetsForPeriod,
  parseTargetPeriod,
  targetProgressPct,
  upsertTarget,
  type TargetPeriod,
} from '../../services/TargetsService.js';
import {
  callerHasTeamScope,
  clean,
  dbErrorStatus,
  getCallerDbInfo,
  hasPermissionCode,
  logAccessChange,
  normalizeRole,
  requireAuth,
  resolveCallerVisibility,
  sendDbUnavailable,
  sendJson,
  useDb,
  type CallerDbInfo,
} from './shared.js';

const router = Router();

export const TARGET_SET_EVENT = 'target-set';

/** Sanity cap for one monthly premium target (৳10 crore). */
export const MAX_TARGET_AMOUNT = 100_000_000;

/**
 * May this caller set targets at all? Admin (DB role) or Manager
 * scope (FullTeam/Organization data visibility — the enterprise
 * Manager arm). Fail closed on any resolution failure.
 */
async function callerCanSetTargets(caller: CallerDbInfo): Promise<boolean> {
  const role = normalizeRole(caller.role_code);
  if (role === 'ADMIN' || role === 'SUPERADMIN') return true;
  try {
    const { managerScope } = await callerHasTeamScope(caller);
    return managerScope === true;
  } catch {
    return false;
  }
}

function formatTaka(amount: number): string {
  return `৳${Math.round(amount).toLocaleString('en-US')}`;
}

/** Validate a posted amount: a finite number in (0, MAX], 2dp. */
export function parseTargetAmount(raw: unknown): number | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_TARGET_AMOUNT) return null;
  return Math.round(n * 100) / 100;
}

/* ====================================================================
   GET /targets/my — the caller's own target + progress
==================================================================== */
router.get('/targets/my', requireAuth, async (req, res) => {
  if (sendDbUnavailable(res)) return;
  try {
    const period = parseTargetPeriod(req.query?.period);
    if (!period) {
      return sendJson(res, 400, { success: false, message: 'Invalid period. Use YYYY-MM.' });
    }
    const caller = await getCallerDbInfo(req as any);
    if (!caller) {
      return sendJson(res, 403, { success: false, message: 'Your account was not found. Please log in again.' });
    }
    const selfVisibility = {
      all: false,
      userIds: [caller.id],
      employeeIds: [caller.employee_id],
    };
    const [target, achievedMap] = await Promise.all([
      getTarget(caller.id, period.period),
      computeAchievedByAssignee(selfVisibility, period),
    ]);
    const key = useDb()
      ? String(caller.id).toUpperCase()
      : String(caller.employee_id).toUpperCase();
    const achieved = achievedMap.get(key) || EMPTY_ACHIEVED;
    const targetAmount = target ? target.targetAmount : null;
    return sendJson(res, 200, {
      success: true,
      period: period.period,
      label: period.label,
      target: targetAmount,
      achieved: achieved.premium,
      converted: achieved.converted,
      pct: targetProgressPct(achieved.premium, targetAmount),
    });
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Target lookup failed' });
  }
});

/* ====================================================================
   GET /targets/team — scoped rollup (rollup card + set page data)
==================================================================== */
router.get('/targets/team', requireAuth, async (req, res) => {
  if (sendDbUnavailable(res)) return;
  try {
    const period = parseTargetPeriod(req.query?.period);
    if (!period) {
      return sendJson(res, 400, { success: false, message: 'Invalid period. Use YYYY-MM.' });
    }
    const caller = await getCallerDbInfo(req as any);
    if (!caller) {
      return sendJson(res, 403, { success: false, message: 'Your account was not found. Please log in again.' });
    }
    const [canViewLeads, visibility] = await Promise.all([
      hasPermissionCode(caller, 'leads.view'),
      resolveCallerVisibility(caller as any),
    ]);
    if (!canViewLeads) {
      return sendJson(res, 403, { success: false, message: 'You do not have permission to view leads.' });
    }
    // The people set is EXACTLY the team overview's (imported
    // lazily to keep this module's import graph one-way:
    // users.routes does not import targets.routes).
    const { loadTeamOverviewForCaller } = await import('./users.routes.js');
    const [{ scope, people }, achievedMap, canSet] = await Promise.all([
      loadTeamOverviewForCaller(caller, visibility),
      computeAchievedByAssignee(visibility, period),
      callerCanSetTargets(caller),
    ]);
    const targetRows = await listTargetsForPeriod(people.map(p => p.userId), period.period);
    const targetByUser = new Map(targetRows.map(t => [String(t.userId), t]));
    let totalTarget = 0;
    let totalAchieved = 0;
    let totalConverted = 0;
    const rows = people.map(person => {
      const achievedKey = useDb()
        ? String(person.userId).toUpperCase()
        : String(person.employeeId).toUpperCase();
      const achieved = achievedMap.get(achievedKey) || EMPTY_ACHIEVED;
      const target = targetByUser.get(String(person.userId)) || null;
      const targetAmount = target ? target.targetAmount : null;
      if (targetAmount !== null) totalTarget += targetAmount;
      totalAchieved += achieved.premium;
      totalConverted += achieved.converted;
      return {
        userId: person.userId,
        employeeId: person.employeeId,
        name: person.name,
        designation: person.designation,
        roleName: person.roleName,
        tier: person.tier,
        isSelf: person.isSelf,
        target: targetAmount,
        achieved: achieved.premium,
        converted: achieved.converted,
        pct: targetProgressPct(achieved.premium, targetAmount),
      };
    });
    return sendJson(res, 200, {
      success: true,
      scope,
      period: period.period,
      label: period.label,
      canSet,
      totals: {
        target: totalTarget,
        achieved: totalAchieved,
        converted: totalConverted,
        pct: targetProgressPct(totalAchieved, totalTarget > 0 ? totalTarget : null),
      },
      rows,
    });
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Team targets failed' });
  }
});

/* ====================================================================
   POST /targets — set/update one person's target (Manager/Admin)
==================================================================== */
router.post('/targets', requireAuth, async (req, res) => {
  if (sendDbUnavailable(res)) return;
  try {
    const caller = await getCallerDbInfo(req as any);
    if (!caller) {
      return sendJson(res, 403, { success: false, message: 'Your account was not found. Please log in again.' });
    }
    if (!(await callerCanSetTargets(caller))) {
      return sendJson(res, 403, {
        success: false,
        message: 'Only a Manager or Admin can set targets.',
      });
    }
    const period = parseTargetPeriod(req.body?.period);
    if (!period) {
      return sendJson(res, 400, { success: false, message: 'Invalid period. Use YYYY-MM.' });
    }
    const amount = parseTargetAmount(req.body?.amount);
    if (amount === null) {
      return sendJson(res, 400, {
        success: false,
        message: `Target amount must be a number above 0 and at most ${MAX_TARGET_AMOUNT}.`,
      });
    }
    const personRef = clean(req.body?.userId || req.body?.employeeId || '');
    if (!personRef) {
      return sendJson(res, 400, { success: false, message: 'A person (userId or employeeId) is required.' });
    }
    // Resolve the person inside the caller's scoped overview set —
    // a Manager can only set targets within their scope; anyone
    // outside it answers 404 (no existence leak).
    const visibility = await resolveCallerVisibility(caller as any);
    const { loadTeamOverviewForCaller } = await import('./users.routes.js');
    const { people } = await loadTeamOverviewForCaller(caller, visibility);
    const person = people.find(p =>
      String(p.userId) === personRef
      || String(p.employeeId).toUpperCase() === personRef.toUpperCase(),
    );
    if (!person) {
      return sendJson(res, 404, { success: false, message: 'Person not found.' });
    }

    const existing = await getTarget(person.userId, period.period);
    const changed = !existing || existing.targetAmount !== amount;
    const isSelf = String(person.userId) === String(caller.id);
    const notify = changed && !isSelf;

    if (!useDb()) {
      const saved = await upsertTarget(null, {
        userId: person.userId,
        period: period.period,
        targetAmount: amount,
        setBy: caller.id,
      });
      if (notify) {
        notifyTargetSetDemo(person, period, amount, existing?.targetAmount ?? null, saved);
      }
      return sendJson(res, 200, {
        success: true,
        target: {
          userId: saved.userId,
          employeeId: person.employeeId,
          period: saved.period,
          target: saved.targetAmount,
        },
      });
    }

    const pool = getPool();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const saved = await upsertTarget(client, {
        userId: person.userId,
        period: period.period,
        targetAmount: amount,
        setBy: caller.id,
      });
      const deferredFcm: FcmPublishInput[] = [];
      if (notify) {
        // SAVEPOINT: a notification failure (e.g. a minimal schema
        // without the notifications table) must never roll back
        // the target itself.
        await client.query('SAVEPOINT target_notification');
        try {
          await insertNotificationWithIdempotency(client, {
            userId: person.userId,
            recipientKey: person.employeeId,
            title: existing ? 'Monthly target updated' : 'Monthly target set',
            message: existing
              ? `Your ${period.label} target is now ${formatTaka(amount)} (was ${formatTaka(existing.targetAmount)}).`
              : `Your ${period.label} target is ${formatTaka(amount)}. Good luck!`,
            eventType: TARGET_SET_EVENT,
            idempotencyKey: buildIdempotencyKey(
              TARGET_SET_EVENT,
              saved.id,
              person.userId,
              `${period.period}:${amount}:${saved.updatedAt || ''}`,
            ),
            referenceType: 'target',
          }, deferredFcm);
          await client.query('RELEASE SAVEPOINT target_notification');
        } catch (notifyError: any) {
          await client.query('ROLLBACK TO SAVEPOINT target_notification');
          console.warn(`Target notification failed (${person.employeeId}):`, notifyError?.message || notifyError);
        }
      }
      await client.query('COMMIT');
      flushDeferredFcmPublishes(deferredFcm);
      await logAccessChange({
        actorId: caller.id,
        targetUserId: person.userId,
        actionCode: 'targets.set',
        entityType: 'target',
        entityId: saved.id,
        metadata: {
          period: period.period,
          amount,
          previousAmount: existing?.targetAmount ?? null,
        },
      });
      return sendJson(res, 200, {
        success: true,
        target: {
          userId: saved.userId,
          employeeId: person.employeeId,
          period: saved.period,
          target: saved.targetAmount,
        },
      });
    } catch (error: any) {
      try { await client.query('ROLLBACK'); } catch {}
      throw error;
    } finally {
      client.release();
    }
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Setting the target failed' });
  }
});

/** Demo-mode mirror of the target-set notification (dedupe by key). */
function notifyTargetSetDemo(
  person: { userId: string; employeeId: string },
  period: TargetPeriod,
  amount: number,
  previousAmount: number | null,
  saved: { id: string; updatedAt: string | null },
): void {
  const key = buildIdempotencyKey(
    TARGET_SET_EVENT,
    saved.id,
    person.userId,
    `${period.period}:${amount}:${saved.updatedAt || ''}`,
  );
  const exists = (fallbackStore.notifications as any[]).some(n => n.idempotencyKey === key);
  if (exists) return;
  (fallbackStore.notifications as any[]).push({
    id: createId('notification'),
    userId: person.userId,
    title: previousAmount === null ? 'Monthly target set' : 'Monthly target updated',
    message: previousAmount === null
      ? `Your ${period.label} target is ${formatTaka(amount)}. Good luck!`
      : `Your ${period.label} target is now ${formatTaka(amount)} (was ${formatTaka(previousAmount)}).`,
    read: false,
    date: new Date().toISOString(),
    eventType: TARGET_SET_EVENT,
    idempotencyKey: key,
  });
}

export default router;
