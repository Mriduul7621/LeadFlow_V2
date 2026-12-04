/**
 * polish-batch.test.ts
 * ------------------------------------------------------------------
 * LeadFlow polish batch (2026-12-05) — pinning tests for the
 * behaviour changes:
 *
 *   1. callerIsAdmin DB-fresh (audit Low): the in-handler admin
 *      check no longer trusts the JWT role claim when a DB is
 *      configured — a demoted admin's stale claim is rejected, a
 *      promoted user's fresh DB role wins. Fail closed.
 *   2. FCM publish after commit (audit Low): inside a transaction
 *      the publish intent is QUEUED, never fired; the caller
 *      flushes after COMMIT, so a rollback can no longer push a
 *      notification that never lands in the bell.
 *   8. Manager resolution by FA code (bulk user import): the
 *      manager value may be an Employee ID or an IDRA FA code;
 *      Employee ID wins on ambiguity (documented precedence).
 *
 * converted_at + corporate-link pins live in
 * corporate-group-leads.test.ts (that file owns the leads harness).
 * Source guards pin the de-duplication (blob downloads) and the
 * orphan translation-key removal.
 *
 * Fixture shapes are production-shaped (roles/users columns as
 * selected by getCallerDbInfo; bulk-import reference maps built by
 * the real buildReferenceMaps).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

describe('polish batch — callerIsAdmin DB-fresh', () => {
  let pool: any;
  let callerIsAdmin: (req: any) => Promise<boolean>;
  const userIds: Record<string, string> = {};

  const reqFor = (id: string, employeeId: string, claimRole: string) => ({
    currentUser: { id, employeeId, email: `${employeeId.toLowerCase()}@test.com`, role: claimRole },
    headers: {},
  });

  before(async () => {
    process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
    process.env.JWT_SECRET = 'polish-batch-test-secret';
    process.env.NODE_ENV = 'test';
    await resetPGlite();
    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);

    // The exact columns getCallerDbInfo selects (production shape).
    await pool.query(`
      CREATE TABLE roles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        role_code VARCHAR(100) UNIQUE,
        role_name VARCHAR(255),
        hierarchy_level INT DEFAULT 0
      );`);
    await pool.query(`
      CREATE TABLE users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        employee_id VARCHAR(30) UNIQUE NOT NULL,
        email VARCHAR(150) UNIQUE NOT NULL,
        role_id UUID,
        department_id UUID
      );`);
    const adminRole: any = await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level) VALUES ('ADMIN', 'Administrator', 1) RETURNING id`,
    );
    const empRole: any = await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level) VALUES ('EMPLOYEE', 'Employee', 10) RETURNING id`,
    );
    const mkUser = async (emp: string, roleId: string) => {
      const r: any = await pool.query(
        `INSERT INTO users (employee_id, email, role_id) VALUES ($1, $2, $3) RETURNING id`,
        [emp, `${emp.toLowerCase()}@test.com`, roleId],
      );
      return r.rows[0].id;
    };
    // DB role EMPLOYEE — the token will still claim ADMIN (demoted).
    userIds.demoted = await mkUser('DEMOTED1', empRole.rows[0].id);
    // DB role ADMIN — the token will still claim EMPLOYEE (promoted).
    userIds.promoted = await mkUser('PROMOTED1', adminRole.rows[0].id);

    const shared = await import('../routes/production/shared.js');
    callerIsAdmin = shared.callerIsAdmin;
  });

  after(async () => {
    await closePool();
    _resetPoolsForTest();
    resetPGlite();
    delete process.env.DATABASE_URL;
  });

  it('a demoted admin with a stale ADMIN claim is NOT admin (DB role wins)', async () => {
    assert.equal(await callerIsAdmin(reqFor(userIds.demoted, 'DEMOTED1', 'ADMIN')), false);
  });

  it('a promoted user with a stale EMPLOYEE claim IS admin (DB role wins)', async () => {
    assert.equal(await callerIsAdmin(reqFor(userIds.promoted, 'PROMOTED1', 'EMPLOYEE')), true);
  });

  it('an unknown caller fails closed', async () => {
    assert.equal(
      await callerIsAdmin(reqFor('00000000-0000-0000-0000-000000000000', 'GHOST99', 'ADMIN')),
      false,
    );
  });

  it('no currentUser fails closed', async () => {
    assert.equal(await callerIsAdmin({ headers: {} }), false);
  });
});

describe('polish batch — FCM publish deferral', () => {
  let insertNotificationWithIdempotency: any;
  let flushDeferredFcmPublishes: any;

  const input = {
    userId: '00000000-0000-0000-0000-0000000000aa',
    recipientKey: '2026010',
    title: 'Lead assigned',
    message: 'A lead was assigned to you',
    eventType: 'lead_assigned',
    idempotencyKey: 'polish-test-key',
    leadCode: 'LD-1',
    leadId: '00000000-0000-0000-0000-0000000000bb',
    referenceType: 'lead',
  };

  before(async () => {
    const svc = await import('../services/NotificationService.js');
    insertNotificationWithIdempotency = svc.insertNotificationWithIdempotency;
    flushDeferredFcmPublishes = svc.flushDeferredFcmPublishes;
  });

  it('inside a transaction the publish intent is queued, not fired', async () => {
    const deferred: any[] = [];
    const exec = { query: async () => ({ rows: [{ id: 'notif-1' }] }) };
    const row = await insertNotificationWithIdempotency(exec, input, deferred);
    assert.ok(row, 'row returned to the caller');
    assert.equal(deferred.length, 1, 'exactly one publish intent queued');
    assert.equal(deferred[0].employeeId, '2026010');
    assert.equal(deferred[0].title, 'Lead assigned');
    assert.equal(deferred[0].body, 'A lead was assigned to you');
    assert.equal(deferred[0].route, '/leads?leadId=LD-1', 'route opens the lead (lead code ref)');
  });

  it('an idempotent skip (no row) queues nothing', async () => {
    const deferred: any[] = [];
    const exec = { query: async () => ({ rows: [] }) };
    const row = await insertNotificationWithIdempotency(exec, input, deferred);
    assert.equal(row, null);
    assert.equal(deferred.length, 0, 'no duplicate publish for an existing notification');
  });

  it('flush is a safe no-op for empty / missing queues', () => {
    assert.doesNotThrow(() => flushDeferredFcmPublishes([]));
    assert.doesNotThrow(() => flushDeferredFcmPublishes(undefined));
    // FCM is unconfigured in tests: flushing a queued intent must
    // still never throw (fire-and-forget contract).
    assert.doesNotThrow(() =>
      flushDeferredFcmPublishes([{ employeeId: '2026010', title: 't', body: 'b', route: '/workbench' }]),
    );
  });

  it('source guard: every transaction caller flushes after COMMIT', () => {
    const leads = read('server/routes/production/leads.routes.ts');
    const users = read('server/routes/production/users.routes.ts');
    assert.ok(leads.includes('flushDeferredFcmPublishes(deferredFcm)'), 'leads routes flush deferred publishes');
    assert.ok(users.includes('flushDeferredFcmPublishes(deferredFcm)'), 'users routes flush deferred publishes');
    // The flush must sit after a COMMIT, never inside the tx.
    for (const [name, src] of [['leads', leads], ['users', users]] as const) {
      const flushAt = src.indexOf('flushDeferredFcmPublishes(deferredFcm)');
      const commitBefore = src.lastIndexOf("query('COMMIT')", flushAt);
      assert.ok(commitBefore !== -1 && commitBefore < flushAt, `${name}: first flush follows a COMMIT`);
    }
    const svc = read('server/services/NotificationService.ts');
    assert.ok(svc.includes('POST-COMMIT PUBLISH'), 'the contract is documented in the service header');
  });
});

describe('polish batch — manager resolution by FA code (bulk import)', () => {
  let buildReferenceMaps: any;
  let normalizeUserBulkRow: any;
  let validateBulkRows: any;

  const DEPT = 'dept-sales';
  const ROLE_UM = 'role-um';
  const ROLE_RO = 'role-ro';

  function maps() {
    return buildReferenceMaps({
      roles: [
        { id: ROLE_UM, role_code: 'UM', role_name: 'UM', hierarchy_level: 3 },
        { id: ROLE_RO, role_code: 'RO', role_name: 'RO', hierarchy_level: 5 },
      ],
      departments: [{ id: DEPT, department_code: 'SALES', department_name: 'Sales' }],
      teams: [],
      existingUsers: [
        // Manager reachable ONLY by FA code.
        {
          id: 'u-mgr9', employee_id: 'MGR009', email: 'mgr009@test.com', role_id: ROLE_UM,
          department_id: DEPT, department_ids: [DEPT], team_id: null, manager_id: null,
          is_active: true, role_code: 'UM', hierarchy_level: 3, idra_fa_code: 'FA-GM9',
        },
        // Ambiguity pair: A's Employee ID equals B's FA code.
        {
          id: 'u-emp-wins', employee_id: 'FA-UM1', email: 'empwins@test.com', role_id: ROLE_UM,
          department_id: DEPT, department_ids: [DEPT], team_id: null, manager_id: null,
          is_active: true, role_code: 'UM', hierarchy_level: 3, idra_fa_code: 'FA-OTHER',
        },
        {
          id: 'u-fa-loses', employee_id: 'MGR001', email: 'mgr001@test.com', role_id: ROLE_UM,
          department_id: DEPT, department_ids: [DEPT], team_id: null, manager_id: null,
          is_active: true, role_code: 'UM', hierarchy_level: 3, idra_fa_code: 'FA-UM1',
        },
      ],
      allUsers: [
        { id: 'u-mgr9', employee_id: 'MGR009', manager_id: null },
        { id: 'u-emp-wins', employee_id: 'FA-UM1', manager_id: null },
        { id: 'u-fa-loses', employee_id: 'MGR001', manager_id: null },
      ],
    });
  }

  const mkRow = (emp: string, manager: string, extra: Record<string, any> = {}) =>
    normalizeUserBulkRow({
      rowNumber: 1, employeeId: emp, fullName: 'Test User', email: `${emp.toLowerCase()}@test.com`,
      phone: '', designation: '', department: 'SALES', role: 'RO',
      reportingManagerEmployeeId: manager, team: '', temporaryPassword: 'TempPass123',
      mustChangePassword: '', status: 'Active', ...extra,
    } as any);

  const validate = (rows: any[]) =>
    validateBulkRows({ rows, maps: maps(), mode: 'createOnly', permissions: { canCreate: true, canEdit: false } });

  before(async () => {
    const mod = await import('../routes/userBulkImport.js');
    buildReferenceMaps = mod.buildReferenceMaps;
    normalizeUserBulkRow = mod.normalizeUserBulkRow;
    validateBulkRows = mod.validateBulkRows;
  });

  it('a manager referenced by FA code resolves to that person', () => {
    const result = validate([mkRow('NEW100', 'FA-GM9')]);
    assert.equal(result.rows[0].isValid, true, JSON.stringify(result.rows[0].errors));
    assert.equal(result.rows[0].managerResolved, 'MGR009');
    assert.equal(result.rows[0].managerId, 'u-mgr9');
  });

  it('FA-code matching is case-insensitive', () => {
    const result = validate([mkRow('NEW101', 'fa-gm9')]);
    assert.equal(result.rows[0].managerResolved, 'MGR009');
  });

  it('Employee ID wins over FA code on ambiguity', () => {
    const result = validate([mkRow('NEW102', 'FA-UM1')]);
    assert.equal(result.rows[0].managerId, 'u-emp-wins', 'the Employee ID owner wins, not the FA-code owner');
    assert.equal(result.rows[0].managerResolved, 'FA-UM1');
  });

  it('a same-batch manager referenced by FA code resolves in-batch', () => {
    const mgrRow = mkRow('BATCHMGR', '', { role: 'UM', idraFaCode: 'FA-B1' });
    const empRow = mkRow('NEW103', 'FA-B1');
    const result = validate([mgrRow, empRow]);
    assert.equal(result.rows[1].managerIsSameBatch, true);
    assert.equal(result.rows[1].managerResolved, 'BATCHMGR');
  });

  it('self-report through the own FA code is an error', () => {
    const result = validate([mkRow('NEW104', 'FA-NEW1', { idraFaCode: 'FA-NEW1' })]);
    assert.ok(result.rows[0].errors.some((e: string) => /cannot report to self/.test(e)), JSON.stringify(result.rows[0].errors));
  });

  it('an unknown manager still errors as not found', () => {
    const result = validate([mkRow('NEW105', 'NOPE99')]);
    assert.ok(result.rows[0].errors.some((e: string) => /not found/.test(e)), JSON.stringify(result.rows[0].errors));
  });
});

describe('polish batch — source guards', () => {
  it('blob downloads: one shared helper, no hand-rolled sites remain', () => {
    const helper = read('src/modules/shared/utils/downloadBlob.ts');
    assert.ok(helper.includes('export function downloadBlob'), 'helper exists');
    assert.ok(helper.includes('URL.createObjectURL'), 'helper owns the mechanism');
    for (const rel of [
      'src/modules/shared/utils/excel.ts',
      'src/modules/leads/pages/LeadList.tsx',
      'src/modules/dashboard/components/AgentPerformance.tsx',
      'src/modules/settings/pages/Settings.tsx',
      'src/modules/team/pages/TeamKpiDrilldown.tsx',
    ]) {
      const src = read(rel);
      assert.ok(!src.includes('URL.createObjectURL'), `${rel} no longer hand-rolls the download`);
      assert.ok(src.includes('downloadBlob'), `${rel} uses the shared helper`);
    }
  });

  it('orphan translation keys are gone (pages retired in Batch 5)', () => {
    const translations = read('src/modules/shared/utils/translations.ts');
    assert.ok(!translations.includes('navTrendCharts'));
    assert.ok(!translations.includes('navCampaignBreakdown'));
  });

  it('callerIsAdmin is async + DB-resolved in source', () => {
    const shared = read('server/routes/production/shared.ts');
    const start = shared.indexOf('export async function callerIsAdmin');
    assert.ok(start !== -1, 'callerIsAdmin is async');
    const body = shared.slice(start, start + 600);
    assert.ok(body.includes('getCallerDbInfo(req)'), 'resolves from the DB');
    assert.ok(body.includes('if (!useDb())'), 'demo keeps the claim check');
  });

  it('converted_at stamp helper is wired on the upsert + bulk + roadshow paths', () => {
    const leads = read('server/routes/production/leads.routes.ts');
    assert.ok(leads.includes('stampConvertedAtIfWon(client'), 'POST /leads upsert stamps');
    assert.ok(leads.includes('stampConvertedAtIfWon(client, writtenLeadId'), 'bulk import stamps');
    const roadshows = read('server/routes/production/roadshows.routes.ts');
    assert.ok(roadshows.includes('converted_at = COALESCE(converted_at, NOW())'), 'roadshow completion stamps');
  });
});
