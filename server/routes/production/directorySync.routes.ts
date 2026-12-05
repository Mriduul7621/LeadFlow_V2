/**
 * production/directorySync.routes.ts — Employee Directory sync
 * (Mahadi, 2026-12-06; unified-identity design, Addendum 4).
 * ------------------------------------------------------------------
 * POST /users/directory-sync — run one sync from the Employee
 *   Directory sheet (Recruitment Database + Payroll Code Map +
 *   RBM Directory + Other Departments) into LeadFlow users.
 *   Gated on the `users.directory_sync` permission code
 *   (migration 069; ADMIN bypasses, like every code).
 * GET  /users/directory-sync/status — the latest run report, so
 *   the admin panel can show when the directory last synced and
 *   what it did. Same gate.
 *
 * The sync itself lives in services/DirectorySyncService.ts; this
 * router only authenticates, authorises and maps the report.
 * Demo mode (no DB) refuses honestly with 503 — a directory sync
 * against the in-memory store would silently lose every account.
 */
import { Router } from 'express';
import { latestSyncRun, syncDirectory } from '../../services/DirectorySyncService.js';
import { PolicyLookupError } from '../../services/PolicyLookupService.js';
import {
  requireAuth,
  requirePermissionCode,
  sendDbUnavailable,
  sendJson,
  useDb,
} from './shared.js';

const router = Router();

router.post('/users/directory-sync', requireAuth, requirePermissionCode('users.directory_sync'), async (_req, res) => {
  if (!useDb()) {
    if (sendDbUnavailable(res)) return;
    return sendJson(res, 503, { success: false, message: 'Directory sync needs a database. Demo mode cannot hold synced accounts.' });
  }
  try {
    const report = await syncDirectory();
    const status = report.status === 'completed' ? 200 : 502;
    return sendJson(res, status, { success: report.status === 'completed', data: report });
  } catch (error: any) {
    if (error instanceof PolicyLookupError) {
      return sendJson(res, error.status, { success: false, error: error.code, message: error.message });
    }
    return sendJson(res, 500, { success: false, message: error?.message || 'Directory sync failed.' });
  }
});

router.get('/users/directory-sync/status', requireAuth, requirePermissionCode('users.directory_sync'), async (_req, res) => {
  if (!useDb()) {
    if (sendDbUnavailable(res)) return;
    return sendJson(res, 503, { success: false, message: 'Directory sync needs a database.' });
  }
  try {
    const run = await latestSyncRun();
    return sendJson(res, 200, { success: true, data: run });
  } catch (error: any) {
    // Pre-069 database (table missing): honest empty state, not a 500.
    if (error?.code === '42P01') {
      return sendJson(res, 200, { success: true, data: null });
    }
    return sendJson(res, 500, { success: false, message: error?.message || 'Could not read the last sync run.' });
  }
});

export default router;
