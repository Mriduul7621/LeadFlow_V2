/**
 * audit-batch1-security-scope.test.ts
 * ------------------------------------------------------------------
 * LeadFlow full-audit Batch 1 — security/scope fixes (2026-12-04):
 *
 *   1. Roster PII guard (server H1): GET /users and GET /users/:id
 *      returned every colleague's email, phone, IDRA FA code, last
 *      login and lockout state to ANY logged-in employee. Now the
 *      full payload stays with ADMIN/SUPERADMIN callers (DB role,
 *      fresh) and the person themselves; everyone else gets the
 *      same rows with those fields blanked, picker fields intact.
 *      The list query is also bounded (LIMIT 1000).
 *   2. requireAdmin DB-resolves the role (server M1): the gate
 *      trusted the JWT role claim (7-day lifetime), so a demoted
 *      admin kept admin access until the token expired. It now
 *      resolves the role from the DB via getCallerDbInfo — the
 *      same memoized resolution the permission engine uses — and
 *      fails closed. Demo mode (no DB) keeps the claim check.
 *   3. Notification history LIMIT (server M2): GET
 *      /notifications/users/:userId had no LIMIT and notifications
 *      are never pruned. Now default 100, ?limit= up to 500,
 *      response shape identical (plain array, newest first).
 *
 * Fixture tables use the PRODUCTION column shapes — including the
 * permissions table (permission_code, module_name, action_name),
 * the users PII columns (phone 004, last_login 004,
 * failed_login_attempts + locked_until + account_status 022,
 * must_change_password 035, idra_fa_code 064) and the
 * notifications table (010 + 035 + 040).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { fileURLToPath } from 'node:url';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';
import { up as migrate062 } from '../database/migrations/062_lead_delete_requests.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

function signToken(payload: Record<string, any>): string {
  return jwt.sign(payload, process.env.JWT_SECRET as string, { expiresIn: '1h' });
}

describe('audit batch 1 — security/scope fixes', () => {
  let pool: any;
  let app: express.Express;
  const ids: Record<string, string> = {};
  const tokens: Record<string, string> = {};

  const getUsers = (token: string) =>
    request(app).get('/api/users').set('Authorization', `Bearer ${token}`);
  const getUser = (token: string, id: string) =>
    request(app).get(`/api/users/${id}`).set('Authorization', `Bearer ${token}`);
  const listDeleteRequests = (token: string | null) => {
    const req = request(app).get('/api/leads/delete-requests');
    return token ? req.set('Authorization', `Bearer ${token}`) : req;
  };
  const getNotifications = (token: string, userId: string, query = '') =>
    request(app).get(`/api/notifications/users/${userId}${query}`).set('Authorization', `Bearer ${token}`);

  /** The six contact/security fields the roster guard blanks. */
  const assertStripped = (row: any, label: string) => {
    assert.equal(row.email, '', `${label}: email blanked`);
    assert.equal(row.phone, '', `${label}: phone blanked`);
    assert.equal(row.idraFaCode, '', `${label}: idraFaCode blanked`);
    assert.equal(row.lastLogin, null, `${label}: lastLogin null`);
    assert.equal(row.failedLoginAttempts, 0, `${label}: failedLoginAttempts 0`);
    assert.equal(row.lockedUntil, null, `${label}: lockedUntil null`);
  };
  const assertFull = (row: any, emp: string, label: string) => {
    assert.equal(row.email, `${emp.toLowerCase()}@test.com`, `${label}: email present`);
    assert.equal(row.phone, '01700000001', `${label}: phone present`);
    assert.equal(row.idraFaCode, `FA-${emp}`, `${label}: idraFaCode present`);
    assert.ok(row.lastLogin, `${label}: lastLogin present`);
    assert.equal(row.failedLoginAttempts, 3, `${label}: failedLoginAttempts present`);
    assert.ok(row.lockedUntil, `${label}: lockedUntil present`);
  };

  before(async () => {
    process.env.DATABASE_URL = 'pglite://memory';
    process.env.JWT_SECRET = 'test-secret';
    process.env.NODE_ENV = 'test';
    await resetPGlite();
    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);

    await pool.query(`
      CREATE TABLE departments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        department_code VARCHAR(100),
        department_name VARCHAR(255),
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE roles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        role_code VARCHAR(100) UNIQUE,
        role_name VARCHAR(255),
        hierarchy_level INT DEFAULT 0,
        data_visibility VARCHAR(30) DEFAULT 'Own',
        menu_access JSONB,
        actions JSONB,
        feature_permissions JSONB,
        permissions_snapshot JSONB
      );
    `);
    // Production users shape (004 + 022 + 035 + 064 + chain columns).
    await pool.query(`
      CREATE TABLE users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        employee_id VARCHAR(30) UNIQUE NOT NULL,
        idra_fa_code VARCHAR(30) UNIQUE,
        full_name VARCHAR(150) NOT NULL,
        email VARCHAR(150) UNIQUE NOT NULL,
        phone VARCHAR(20),
        password VARCHAR(255) NOT NULL,
        role_id UUID,
        department_id UUID,
        team_id UUID,
        manager_id UUID,
        designation VARCHAR(100),
        joining_date DATE,
        profile_photo TEXT,
        last_login TIMESTAMP,
        is_active BOOLEAN DEFAULT TRUE,
        account_status VARCHAR(20),
        failed_login_attempts INTEGER NOT NULL DEFAULT 0,
        locked_until TIMESTAMP,
        must_change_password BOOLEAN NOT NULL DEFAULT FALSE,
        reporting_chain JSONB DEFAULT '[]'::jsonb,
        subordinates JSONB DEFAULT '[]'::jsonb,
        hierarchy_level INT,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);
    // PRODUCTION permissions shape (migration 025): permission_code,
    // module_name, action_name — no permission_name column.
    await pool.query(`
      CREATE TABLE permissions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        permission_code VARCHAR(100) UNIQUE NOT NULL,
        module_name VARCHAR(100) NOT NULL,
        action_name VARCHAR(30) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE role_permissions (
        role_id UUID NOT NULL,
        permission_id UUID NOT NULL,
        is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
        PRIMARY KEY (role_id, permission_id)
      );
    `);
    await pool.query(`
      CREATE TABLE user_permissions (
        user_id UUID NOT NULL,
        permission_id UUID NOT NULL,
        is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
        PRIMARY KEY (user_id, permission_id)
      );
    `);
    await pool.query(`
      CREATE TABLE audit_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        actor_user_id UUID,
        target_user_id UUID,
        action_code VARCHAR(100) NOT NULL,
        entity_type VARCHAR(100) NOT NULL,
        entity_id UUID,
        metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE TABLE leads (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        lead_code VARCHAR(50),
        customer_name VARCHAR(255),
        mobile VARCHAR(30),
        current_status VARCHAR(255),
        assigned_to UUID REFERENCES users(id),
        created_by UUID REFERENCES users(id),
        is_deleted BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
    `);
    // Notifications, production shape (migrations 010 + 035 + 040).
    await pool.query(`
      CREATE TABLE notifications (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recipient_key VARCHAR(255),
        title VARCHAR(255) NOT NULL,
        message TEXT NOT NULL,
        type VARCHAR(50) NOT NULL DEFAULT 'info',
        event_type VARCHAR(100),
        idempotency_key VARCHAR(500),
        lead_code VARCHAR(50),
        reference_type VARCHAR(100),
        reference_id UUID,
        is_read BOOLEAN NOT NULL DEFAULT FALSE,
        read_at TIMESTAMP,
        created_at TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMP NOT NULL DEFAULT NOW()
      );
    `);
    await pool.query(`
      CREATE UNIQUE INDEX idx_notifications_idempotency_key
        ON notifications(idempotency_key)
        WHERE idempotency_key IS NOT NULL;
    `);
    await pool.query(`
      CREATE TABLE options (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        field_key VARCHAR(100) NOT NULL,
        option_value VARCHAR(255) NOT NULL,
        option_label VARCHAR(255),
        sort_order INT DEFAULT 0,
        is_default BOOLEAN DEFAULT FALSE,
        is_active BOOLEAN DEFAULT TRUE,
        meta JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        UNIQUE(field_key, option_value)
      );
    `);
    // The REAL migration 062 — GET /leads/delete-requests (the
    // requireAdmin probe endpoint) needs the table.
    await migrate062();

    const dept: any = await pool.query(`INSERT INTO departments (department_code, department_name) VALUES ('DSF', 'DSF') RETURNING id`);
    const deptId = dept.rows[0].id;
    const mkRole = async (code: string, level: number, vis: string) => {
      const r: any = await pool.query(
        `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility) VALUES ($1, $2, $3, $4) RETURNING id`,
        [code, code, level, vis]
      );
      return r.rows[0].id;
    };
    const roRoleId = await mkRole('RO', 6, 'Own');
    const adminRoleId = await mkRole('ADMIN', 1, 'Organization');

    const mkUser = async (emp: string, roleId: string, managerId: string | null) => {
      const r: any = await pool.query(
        `INSERT INTO users (employee_id, idra_fa_code, full_name, email, phone, password, role_id, department_id, manager_id, designation, is_active, last_login, failed_login_attempts, locked_until)
         VALUES ($1, $2, $3, $4, '01700000001', 'hashed', $5, $6, $7, 'Field Officer', TRUE, '2026-01-15 10:00:00', 3, NOW() + INTERVAL '1 hour') RETURNING id`,
        [emp, `FA-${emp}`, `Name ${emp}`, `${emp.toLowerCase()}@test.com`, roleId, deptId, managerId]
      );
      return { id: r.rows[0].id, employeeId: emp, email: `${emp.toLowerCase()}@test.com`, name: `Name ${emp}` };
    };
    const adm = await mkUser('BADM', adminRoleId, null);
    const emp1 = await mkUser('BEMP1', roRoleId, adm.id);
    const emp2 = await mkUser('BEMP2', roRoleId, adm.id);
    // Demoted admin: DB role RO, but the token still claims ADMIN.
    const dem = await mkUser('BDEM', roRoleId, adm.id);
    // Promoted: DB role ADMIN, token still claims RO.
    const pro = await mkUser('BPRO', adminRoleId, null);
    ids.ADM = adm.id; ids.EMP1 = emp1.id; ids.EMP2 = emp2.id; ids.DEM = dem.id; ids.PRO = pro.id;
    tokens.ADM = signToken({ ...adm, role: 'ADMIN' });
    tokens.EMP1 = signToken({ ...emp1, role: 'RO' });
    tokens.EMP2 = signToken({ ...emp2, role: 'RO' });
    tokens.DEM = signToken({ ...dem, role: 'ADMIN' });
    tokens.PRO = signToken({ ...pro, role: 'RO' });

    // 510 notifications for EMP1, strictly increasing created_at so
    // "newest first" is deterministic (N510 is the newest).
    await pool.query(
      `INSERT INTO notifications (user_id, title, message, created_at)
       SELECT $1, 'N' || g, 'body ' || g, TIMESTAMP '2026-01-01 00:00:00' + (g || ' seconds')::interval
       FROM generate_series(1, 510) AS g`,
      [emp1.id]
    );

    const mod = await import('../routes/production.routes.js');
    app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api', mod.default);
  });

  after(async () => {
    await closePool();
    _resetPoolsForTest();
    resetPGlite();
  });

  it('GET /users as a non-admin: own row full, peer and admin rows stripped, picker fields intact', async () => {
    const res = await getUsers(tokens.EMP1);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(Array.isArray(res.body), 'the roster stays a plain array');
    const byEmp = new Map(res.body.map((u: any) => [u.employeeId, u]));
    assertFull(byEmp.get('BEMP1'), 'BEMP1', 'own row');
    assertStripped(byEmp.get('BEMP2'), 'peer row');
    assertStripped(byEmp.get('BADM'), 'admin row seen by non-admin');
    // Picker fields survive the strip — the roster is still usable.
    const peer = byEmp.get('BEMP2');
    assert.equal(peer.name, 'Name BEMP2', 'name intact');
    assert.equal(peer.designation, 'Field Officer', 'designation intact');
    assert.equal(peer.roleCode, 'RO', 'roleCode intact');
    assert.ok(peer.departmentId, 'departmentId intact');
    assert.equal(peer.isActive, true, 'isActive intact');
    assert.ok(peer.managerId, 'managerId intact');
    assert.ok(Array.isArray(peer.reportingChain), 'reportingChain intact');
    assert.ok(Array.isArray(peer.subordinates), 'subordinates intact');
  });

  it('GET /users as an admin: every row keeps the full payload (UserManagement unaffected)', async () => {
    const res = await getUsers(tokens.ADM);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const byEmp = new Map(res.body.map((u: any) => [u.employeeId, u]));
    assertFull(byEmp.get('BEMP1'), 'BEMP1', 'peer row seen by admin');
    assertFull(byEmp.get('BEMP2'), 'BEMP2', 'peer row seen by admin');
    assertFull(byEmp.get('BADM'), 'BADM', 'own row');
  });

  it('GET /users: the DB role wins — a promoted user (JWT RO, DB ADMIN) sees full PII', async () => {
    const res = await getUsers(tokens.PRO);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const byEmp = new Map(res.body.map((u: any) => [u.employeeId, u]));
    assertFull(byEmp.get('BEMP2'), 'BEMP2', 'peer row seen by DB admin');
  });

  it('GET /users/:id: peer stripped for non-admin, self full, admin full', async () => {
    const peer = await getUser(tokens.EMP1, ids.EMP2);
    assert.equal(peer.status, 200, JSON.stringify(peer.body));
    assertStripped(peer.body, 'single peer row');
    assert.equal(peer.body.name, 'Name BEMP2', 'picker name intact on single read');

    const self = await getUser(tokens.EMP1, ids.EMP1);
    assert.equal(self.status, 200, JSON.stringify(self.body));
    assertFull(self.body, 'BEMP1', 'single self row');

    const byAdmin = await getUser(tokens.ADM, ids.EMP2);
    assert.equal(byAdmin.status, 200, JSON.stringify(byAdmin.body));
    assertFull(byAdmin.body, 'BEMP2', 'single peer row seen by admin');
  });

  it('requireAdmin: a demoted admin (JWT ADMIN, DB RO) is denied immediately', async () => {
    const res = await listDeleteRequests(tokens.DEM);
    assert.equal(res.status, 403, JSON.stringify(res.body));
  });

  it('requireAdmin: a promoted user (JWT RO, DB ADMIN) passes; plain employee 403; no token 401', async () => {
    const promoted = await listDeleteRequests(tokens.PRO);
    assert.equal(promoted.status, 200, JSON.stringify(promoted.body));
    assert.equal(promoted.body.success, true);

    const plain = await listDeleteRequests(tokens.EMP1);
    assert.equal(plain.status, 403, JSON.stringify(plain.body));

    const admin = await listDeleteRequests(tokens.ADM);
    assert.equal(admin.status, 200, JSON.stringify(admin.body));

    const anon = await listDeleteRequests(null);
    assert.equal(anon.status, 401, JSON.stringify(anon.body));
  });

  it('notifications: default limit 100, newest first, shape unchanged', async () => {
    const res = await getNotifications(tokens.EMP1, ids.EMP1);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(Array.isArray(res.body), 'still a plain array');
    assert.equal(res.body.length, 100, 'default cap is 100');
    assert.equal(res.body[0].title, 'N510', 'newest first');
    assert.equal(res.body[99].title, 'N411', 'the 100 most recent, in order');
  });

  it('notifications: ?limit= honoured, clamped at 500, junk falls back to 100', async () => {
    const five = await getNotifications(tokens.EMP1, ids.EMP1, '?limit=5');
    assert.equal(five.status, 200, JSON.stringify(five.body));
    assert.equal(five.body.length, 5);
    assert.equal(five.body[0].title, 'N510');

    const clamped = await getNotifications(tokens.EMP1, ids.EMP1, '?limit=9999');
    assert.equal(clamped.status, 200, JSON.stringify(clamped.body));
    assert.equal(clamped.body.length, 500, 'clamped at the 500 max');

    const junk = await getNotifications(tokens.EMP1, ids.EMP1, '?limit=abc');
    assert.equal(junk.status, 200, JSON.stringify(junk.body));
    assert.equal(junk.body.length, 100, 'non-numeric limit falls back to the default');

    const zero = await getNotifications(tokens.EMP1, ids.EMP1, '?limit=0');
    assert.equal(zero.status, 200, JSON.stringify(zero.body));
    assert.equal(zero.body.length, 100, 'non-positive limit falls back to the default');
  });

  it('GET /users is bounded: more than 1000 users still answers exactly 1000 rows', async () => {
    const role: any = await pool.query(`SELECT id FROM roles WHERE role_code = 'RO'`);
    const dept: any = await pool.query(`SELECT id FROM departments LIMIT 1`);
    await pool.query(
      `INSERT INTO users (employee_id, full_name, email, password, role_id, department_id, is_active)
       SELECT 'CAP' || g, 'Cap User ' || g, 'cap' || g || '@test.com', 'hashed', $1, $2, TRUE
       FROM generate_series(1, 1005) AS g`,
      [role.rows[0].id, dept.rows[0].id]
    );
    const res = await getUsers(tokens.ADM);
    assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 200));
    assert.equal(res.body.length, 1000, 'the roster read is capped at 1000');
  });
});

describe('audit batch 1 — source guards', () => {
  it('requireAdmin resolves the role from the DB and fails closed', () => {
    const shared = read('server/routes/production/shared.ts');
    const start = shared.indexOf('export async function requireAdmin');
    assert.ok(start >= 0, 'requireAdmin is async (DB resolution)');
    const block = shared.slice(start, shared.indexOf('export async function callerIsAdmin', start));
    assert.ok(block.includes('await getCallerDbInfo(req)'), 'the role comes from the DB, not the token claim');
    assert.ok(block.includes("role !== 'ADMIN' && role !== 'SUPERADMIN'"), 'only ADMIN/SUPERADMIN pass');
    assert.ok(block.includes('if (!useDb())'), 'demo mode keeps the claim check');
    assert.ok(block.includes('catch'), 'a DB failure denies instead of throwing');
  });

  it('the roster reads strip PII and the list is LIMIT-bounded', () => {
    const routes = read('server/routes/production/users.routes.ts');
    assert.ok(routes.includes('ORDER BY u.created_at DESC LIMIT 1000'), 'GET /users carries the 1000-row cap');
    assert.ok(routes.includes('stripUserPiiForCaller(mapUserRow('), 'the list maps through the PII guard');
    assert.ok(
      routes.includes('stripUserPiiForCaller(mapUserRow(masked || row, row.manager_employee_id), caller)'),
      'the single read maps through the PII guard'
    );
    assert.ok(routes.includes('maskOpenLeadCountsForCaller(withCounts, visibility)'), 'the open-lead-count masking is untouched');
    const shared = read('server/routes/production/shared.ts');
    const start = shared.indexOf('export function stripUserPiiForCaller');
    const block = shared.slice(start, shared.indexOf('export const USER_SELECT', start));
    for (const field of ['email', 'phone', 'idraFaCode', 'lastLogin', 'failedLoginAttempts', 'lockedUntil']) {
      assert.ok(block.includes(`${field}:`), `the guard blanks ${field}`);
    }
    assert.ok(block.includes("callerRole === 'ADMIN' || callerRole === 'SUPERADMIN'"), 'admins keep the full payload');
  });

  it('the notification history read is LIMIT-bounded with a 500 clamp', () => {
    const routes = read('server/routes/production/notifications.routes.ts');
    const start = routes.indexOf("router.get('/notifications/users/:userId'");
    const block = routes.slice(start, routes.indexOf("router.get('/notifications/leads/:leadId'", start));
    assert.ok(block.includes('Math.min(Math.floor(rawLimit), 500)'), 'the limit clamps at 500');
    assert.ok(block.includes('LIMIT $4'), 'the DB query carries the LIMIT');
    assert.ok(block.includes('list.slice(0, limit)'), 'the demo branch applies the same bound');
    assert.ok(block.includes("requireSelfOrAdmin('userId')"), 'the self-or-admin gate is unchanged');
  });
});
