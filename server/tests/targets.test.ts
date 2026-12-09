/**
 * targets.test.ts — Phase 3 Targets (2026-12-06).
 * ------------------------------------------------------------------
 * Pins the Targets behaviour:
 *  (a) period parsing (Dhaka month keys, labels, bounds; malformed
 *      → null so routes answer 400) + amount validation + pct;
 *  (b) demo-mode parity: achieved premium from conversions
 *      (conversion-date fallback chain + collectedNCP), target
 *      CRUD on the fallback store;
 *  (c) HTTP (PGlite): migration 068 up() is idempotent and is the
 *      migration tail; Admin sets anyone, Manager (FullTeam role)
 *      sets only inside their scope (out-of-scope → 404), Team
 *      Lead (EMPLOYEE role with reports) and Employee get 403,
 *      unauthenticated 401; invalid amount/period → 400; the agent
 *      is notified on create + on change but NOT on a same-amount
 *      re-save and NOT when setting their own target; GET
 *      /targets/my computes achieved from converted_at + the
 *      status-history fallback + custom_fields premium and
 *      answers null target/pct when none is set; GET
 *      /targets/team is scope-bounded (outsider never named),
 *      carries canSet, and totals honestly;
 *  (d) source guards: card mounted on the Employee home, rollup
 *      on the Team Overview home after the league table, nav item
 *      for Manager + Admin only, route gate managerAllowed
 *      WITHOUT teamLeadAllowed, route + router mounted.
 *
 * Fixtures use production column shapes (permission_code /
 * module_name / action_name; leads.assigned_to = users.id;
 * premium in leads.custom_fields JSONB as collectedNCP — the
 * write path of leads.routes.ts; notifications with
 * recipient_key / event_type / idempotency_key + the 040 unique
 * partial index; FollowUpStatus options carrying
 * meta.isTerminal / meta.isWon like migration 060).
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';
import { parseCorporatePeriod } from '../utils/corporateSummary.js';
import { MIGRATION_IDS } from '../database/runMigrations.js';
import { up as migration068Up } from '../database/migrations/068_lead_targets.js';
import { fallbackStore } from '../fallbackStore.js';
import {
  computeAchievedByAssignee,
  currentTargetPeriod,
  getTarget,
  listTargetsForPeriod,
  parseTargetPeriod,
  targetPeriodLabel,
  targetProgressPct,
  upsertTarget,
} from '../services/TargetsService.js';
import { parseTargetAmount, MAX_TARGET_AMOUNT } from '../routes/production/targets.routes.js';
import { JWT_SECRET } from '../routes/production/shared.js';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8');

const H = 3600 * 1000;
const D = 24 * H;
const iso = (t: number) => new Date(t).toISOString();

/* ====================================================================
   1. Pure rules
==================================================================== */

describe('Targets — period + amount + pct (pure)', () => {
  it('defaults to the current Dhaka month; label reads "Month YYYY"', () => {
    const now = new Date('2026-12-06T04:00:00.000Z'); // 10:00 Dhaka
    const p = parseTargetPeriod(undefined, now);
    assert.ok(p);
    assert.equal(p.period, '2026-12');
    assert.equal(p.label, 'December 2026');
    assert.equal(currentTargetPeriod(now), '2026-12');
    assert.equal(targetPeriodLabel('2027-01'), 'January 2027');
  });

  it('bounds are the Dhaka month start (UTC instant) to the next month start', () => {
    const p = parseTargetPeriod('2026-12');
    assert.ok(p);
    // Dhaka is UTC+6: 2026-12-01 00:00 Dhaka = 2026-11-30 18:00 UTC.
    assert.equal(p.start.toISOString(), '2026-11-30T18:00:00.000Z');
    assert.equal(p.end.toISOString(), '2026-12-31T18:00:00.000Z');
  });

  it('malformed periods answer null (routes 400), never a silent month', () => {
    for (const bad of ['2026-13', '2026-00', '2026/12', 'Dec 2026', '2026-1', 'x']) {
      assert.equal(parseTargetPeriod(bad), null, bad);
    }
    assert.equal(parseTargetPeriod('')?.period, currentTargetPeriod(), 'empty means current month');
  });

  it('amount must be a finite number in (0, cap], rounded to 2dp', () => {
    assert.equal(parseTargetAmount(50000), 50000);
    assert.equal(parseTargetAmount('50000.555'), 50000.56);
    assert.equal(parseTargetAmount(MAX_TARGET_AMOUNT), MAX_TARGET_AMOUNT);
    for (const bad of [0, -5, 'abc', '', null, undefined, MAX_TARGET_AMOUNT + 1, Infinity]) {
      assert.equal(parseTargetAmount(bad), null, String(bad));
    }
  });

  it('pct is one decimal; null without a target (never a fake 0%)', () => {
    assert.equal(targetProgressPct(32000, 50000), 64);
    assert.equal(targetProgressPct(1, 3), 33.3);
    assert.equal(targetProgressPct(60000, 50000), 120);
    assert.equal(targetProgressPct(100, null), null);
    assert.equal(targetProgressPct(100, 0), null);
  });
});

/* ====================================================================
   2. Demo-mode parity
==================================================================== */

describe('Targets — demo parity (fallbackStore)', () => {
  let savedUsers: any[];
  let savedLeads: any[];
  let savedNotifications: any[];
  let savedOptions: any[];
  let savedTargets: any[];

  before(() => {
    savedUsers = [...((fallbackStore as any).users || [])];
    savedLeads = [...((fallbackStore as any).leads || [])];
    savedNotifications = [...((fallbackStore as any).notifications || [])];
    savedOptions = [...((fallbackStore as any).options || [])];
    savedTargets = [...((fallbackStore as any).targets || [])];
  });

  after(() => {
    (fallbackStore as any).users = savedUsers;
    (fallbackStore as any).leads = savedLeads;
    (fallbackStore as any).notifications = savedNotifications;
    (fallbackStore as any).options = savedOptions;
    (fallbackStore as any).targets = savedTargets;
  });

  beforeEach(() => {
    (fallbackStore as any).users = [
      { id: 'u-tl', employeeId: 'TLA', fullName: 'Team Lead A', status: 'Active', isActive: true },
      { id: 'u-a', employeeId: 'EMPA', fullName: 'Employee A', managerId: 'TLA', status: 'Active', isActive: true },
      { id: 'u-b', employeeId: 'EMPB', fullName: 'Employee B', managerId: 'TLA', status: 'Active', isActive: true },
    ];
    (fallbackStore as any).options = [
      { id: 'o1', type: 'FollowUpStatus', value: 'Converted', meta: { isTerminal: true, isWon: true } },
      { id: 'o2', type: 'FollowUpStatus', value: 'Contacted', meta: { isTerminal: false } },
    ];
    (fallbackStore as any).leads = [];
    (fallbackStore as any).notifications = [];
    (fallbackStore as any).targets = [];
  });

  it('demo achieved sums collectedNCP over in-month conversions only', async () => {
    const period = parseTargetPeriod(undefined, new Date())!;
    const inMonth = iso(period.start.getTime() + 2 * D);
    const lastMonth = iso(period.start.getTime() - 5 * D);
    (fallbackStore as any).leads = [
      { id: 't1', assignedTo: 'EMPA', currentStatus: 'Converted', convertedAt: inMonth, collectedNCP: 12000, creationDate: iso(Date.now() - 20 * D), timestamp: inMonth },
      { id: 't2', assignedTo: 'EMPA', currentStatus: 'Converted', convertedAt: null, statusHistory: [{ status: 'Converted', date: inMonth }], customFields: { collectedNCP: 8000 }, creationDate: iso(Date.now() - 30 * D), timestamp: inMonth },
      { id: 't3', assignedTo: 'EMPA', currentStatus: 'Converted', convertedAt: lastMonth, collectedNCP: 99999, creationDate: iso(Date.now() - 40 * D), timestamp: lastMonth },
      { id: 't4', assignedTo: 'EMPA', currentStatus: 'Contacted', collectedNCP: 5000, creationDate: iso(Date.now() - 3 * D), timestamp: inMonth },
      { id: 't5', assignedTo: 'EMPB', currentStatus: 'Converted', convertedAt: inMonth, collectedNCP: 3000, creationDate: iso(Date.now() - 10 * D), timestamp: inMonth },
    ];
    const counts = await computeAchievedByAssignee({ all: true, userIds: [], employeeIds: [] }, period);
    assert.deepEqual(counts.get('EMPA'), { converted: 2, premium: 20000 });
    assert.deepEqual(counts.get('EMPB'), { converted: 1, premium: 3000 });
  });

  it('demo target CRUD mirrors the table (one row per person+month)', async () => {
    const created = await upsertTarget(null, { userId: 'u-a', period: '2026-12', targetAmount: 50000, setBy: 'u-tl' });
    assert.equal(created.targetAmount, 50000);
    const updated = await upsertTarget(null, { userId: 'u-a', period: '2026-12', targetAmount: 60000, setBy: 'u-tl' });
    assert.equal(updated.id, created.id, 'same row updated, never a second row');
    assert.equal((await getTarget('u-a', '2026-12'))?.targetAmount, 60000);
    assert.equal(await getTarget('u-a', '2026-11'), null);
    const listed = await listTargetsForPeriod(['u-a', 'u-b'], '2026-12');
    assert.equal(listed.length, 1);
    assert.deepEqual(await listTargetsForPeriod([], '2026-12'), []);
  });
});

/* ====================================================================
   3. HTTP integration (PGlite)
==================================================================== */

const permModuleAction = (code: string): [string, string] => {
  const [mod = '', act = ''] = code.split('.');
  const moduleName =
    mod === 'hierarchy' || mod === 'audit'
      ? 'Users'
      : mod === 'permissions'
        ? 'Roles'
        : mod.charAt(0).toUpperCase() + mod.slice(1);
  const actionName =
    act === 'manage' || code === 'users.activate' || code === 'users.lock'
      ? 'EDIT'
      : act.toUpperCase();
  return [moduleName, actionName];
};

function signToken(payload: Record<string, any>): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '1h' });
}

function createTestApp() {
  return import('../routes/production.routes.js').then(mod => {
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api', mod.default);
    return app;
  });
}

async function setupSchema(pool: any) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS departments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      department_code VARCHAR(100),
      department_name VARCHAR(255),
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS roles (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      role_code VARCHAR(100) UNIQUE,
      role_name VARCHAR(255),
      hierarchy_level INT DEFAULT 0,
      data_visibility VARCHAR(30) DEFAULT 'Own',
      menu_access JSONB,
      actions JSONB,
      feature_permissions JSONB
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id VARCHAR(30) UNIQUE NOT NULL,
      idra_fa_code VARCHAR(30) UNIQUE,
      full_name VARCHAR(150) NOT NULL,
      email VARCHAR(150) UNIQUE NOT NULL,
      password VARCHAR(255) NOT NULL,
      role_id UUID,
      department_id UUID,
      manager_id UUID,
      designation VARCHAR(150),
      is_active BOOLEAN DEFAULT TRUE,
      must_change_password BOOLEAN DEFAULT FALSE,
      reporting_chain JSONB DEFAULT '[]'::jsonb,
      subordinates JSONB DEFAULT '[]'::jsonb,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS permissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      permission_code VARCHAR(100) UNIQUE NOT NULL,
      module_name VARCHAR(100) NOT NULL,
      action_name VARCHAR(30) NOT NULL
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id UUID NOT NULL,
      permission_id UUID NOT NULL,
      is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
      PRIMARY KEY (role_id, permission_id)
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_permissions (
      user_id UUID NOT NULL,
      permission_id UUID NOT NULL,
      is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
      PRIMARY KEY (user_id, permission_id)
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS leads (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      lead_code VARCHAR(50) UNIQUE,
      customer_name VARCHAR(255) NOT NULL,
      mobile VARCHAR(30) NOT NULL,
      source VARCHAR(100),
      assigned_to UUID,
      assigned_by UUID,
      last_contacted_at TIMESTAMP,
      next_follow_up_at TIMESTAMP,
      current_status VARCHAR(255) DEFAULT 'New',
      status_history JSONB DEFAULT '[]'::jsonb,
      custom_fields JSONB DEFAULT '{}'::jsonb,
      created_by UUID,
      updated_by UUID,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      is_deleted BOOLEAN DEFAULT FALSE,
      converted_at TIMESTAMP,
      follow_up_count INT DEFAULT 0
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lead_activities (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      lead_id UUID NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
      activity_type VARCHAR(50) NOT NULL DEFAULT 'follow_up',
      status VARCHAR(255),
      created_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS options (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      field_key VARCHAR(100) NOT NULL,
      option_value VARCHAR(255) NOT NULL,
      option_label VARCHAR(255),
      sort_order INT DEFAULT 0,
      is_default BOOLEAN DEFAULT FALSE,
      is_active BOOLEAN DEFAULT TRUE,
      meta JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(field_key, option_value)
    );
  `);
  // Production notifications shape (010 + 035 + 040).
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      type VARCHAR(50) NOT NULL DEFAULT 'info',
      reference_type VARCHAR(100),
      reference_id UUID,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      read_at TIMESTAMP,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      recipient_key VARCHAR(255),
      lead_code VARCHAR(50),
      event_type VARCHAR(100),
      idempotency_key VARCHAR(500)
    );
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_idempotency_key
    ON notifications(idempotency_key) WHERE idempotency_key IS NOT NULL;
  `);
}

describe('Targets — endpoints (HTTP, PGlite)', () => {
  let pool: any;
  let app: express.Express;
  let adminUser: any;
  let managerUser: any;
  let tlUser: any;
  let employeeA: any;
  let employeeB: any;
  let outsider: any;

  before(async () => {
    process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.NODE_ENV = 'test';
    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);
    await setupSchema(pool);

    await pool.query(`DELETE FROM notifications`);
    await pool.query(`DELETE FROM lead_activities`);
    await pool.query(`DELETE FROM leads`);
    await pool.query(`DELETE FROM user_permissions`);
    await pool.query(`DELETE FROM role_permissions`);
    await pool.query(`DELETE FROM users`);
    await pool.query(`DELETE FROM permissions`);
    await pool.query(`DELETE FROM roles`);
    await pool.query(`DELETE FROM departments`);
    await pool.query(`DELETE FROM options`);

    const deptId = (await pool.query(
      `INSERT INTO departments (department_code, department_name) VALUES ('DEPT1', 'Sales') RETURNING id`,
    )).rows[0].id;
    // FullTeam visibility = department + downline, so the outsider
    // must sit in ANOTHER department to be out of the Manager's
    // scope (the league's DownTeam fixture needed no such split).
    const otherDeptId = (await pool.query(
      `INSERT INTO departments (department_code, department_name) VALUES ('DEPT2', 'Other') RETURNING id`,
    )).rows[0].id;
    const adminRoleId = (await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility) VALUES ('ADMIN', 'Admin', 100, 'Organization') RETURNING id`,
    )).rows[0].id;
    // Manager = FullTeam data visibility (the enterprise Manager arm).
    const managerRoleId = (await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility) VALUES ('MANAGER', 'Manager', 50, 'FullTeam') RETURNING id`,
    )).rows[0].id;
    const employeeRoleId = (await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility) VALUES ('EMPLOYEE', 'Employee', 10, 'Own') RETURNING id`,
    )).rows[0].id;

    const permIds: Record<string, string> = {};
    for (const code of ['leads.view', 'leads.create', 'leads.edit']) {
      const res: any = await pool.query(
        `INSERT INTO permissions (permission_code, module_name, action_name) VALUES ($1, $2, $3) RETURNING id`,
        [code, ...permModuleAction(code)],
      );
      permIds[code] = res.rows[0].id;
    }
    for (const roleId of [adminRoleId, managerRoleId, employeeRoleId]) {
      for (const code of Object.keys(permIds)) {
        await pool.query(
          `INSERT INTO role_permissions (role_id, permission_id, is_allowed) VALUES ($1, $2, true) ON CONFLICT DO NOTHING`,
          [roleId, permIds[code]],
        );
      }
    }

    const statuses: Array<[string, Record<string, any>]> = [
      ['New', { isTerminal: false }],
      ['Contacted', { isTerminal: false }],
      ['Converted', { isTerminal: true, isWon: true }],
      ['Not Interested', { isTerminal: true, isLost: true }],
    ];
    for (let i = 0; i < statuses.length; i++) {
      await pool.query(
        `INSERT INTO options (field_key, option_value, option_label, sort_order, is_active, meta) VALUES ('FollowUpStatus', $1, $1, $2, true, $3::jsonb) ON CONFLICT DO NOTHING`,
        [statuses[i][0], i + 1, JSON.stringify(statuses[i][1])],
      );
    }

    const insertUser = async (empId: string, name: string, email: string, roleId: string, managerId: string | null, chain: string[], departmentId: string = deptId) => {
      const res: any = await pool.query(
        `INSERT INTO users (employee_id, full_name, email, password, role_id, department_id, manager_id, reporting_chain, is_active)
         VALUES ($1, $2, $3, 'hashed', $4, $5, $6, $7::jsonb, true) RETURNING id`,
        [empId, name, email, roleId, departmentId, managerId, JSON.stringify(chain)],
      );
      return res.rows[0].id as string;
    };

    const adminId = await insertUser('ADMIN1', 'Admin User', 'admin@test.com', adminRoleId, null, []);
    adminUser = { id: adminId, employeeId: 'ADMIN1', email: 'admin@test.com', role: 'ADMIN' };
    const mgrId = await insertUser('MGRA', 'Manager A', 'mgra@test.com', managerRoleId, null, []);
    managerUser = { id: mgrId, employeeId: 'MGRA', email: 'mgra@test.com', role: 'MANAGER' };
    // TL = EMPLOYEE role WITH reports (the enterprise Team Lead) —
    // must NOT be able to set targets.
    const tlId = await insertUser('TLA', 'Team Lead A', 'tla@test.com', employeeRoleId, mgrId, ['MGRA']);
    tlUser = { id: tlId, employeeId: 'TLA', email: 'tla@test.com', role: 'EMPLOYEE' };
    const empAId = await insertUser('EMPA', 'Employee A', 'empaa@test.com', employeeRoleId, tlId, ['TLA', 'MGRA']);
    employeeA = { id: empAId, employeeId: 'EMPA', email: 'empaa@test.com', role: 'EMPLOYEE' };
    const empBId = await insertUser('EMPB', 'Employee B', 'empb@test.com', employeeRoleId, tlId, ['TLA', 'MGRA']);
    employeeB = { id: empBId, employeeId: 'EMPB', email: 'empb@test.com', role: 'EMPLOYEE' };
    const outId = await insertUser('OUT1', 'Outsider One', 'out1@test.com', employeeRoleId, null, [], otherDeptId);
    outsider = { id: outId, employeeId: 'OUT1', email: 'out1@test.com', role: 'EMPLOYEE' };

    // Migration 068 creates lead_targets (FK → users, so after the
    // users table exists). The migration test below re-runs up()
    // to prove idempotency.
    await migration068Up();

    app = await createTestApp();
  });

  after(async () => {
    await closePool();
    _resetPoolsForTest();
    resetPGlite();
    delete process.env.DATABASE_URL;
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM notifications`);
    await pool.query(`DELETE FROM lead_activities`);
    await pool.query(`DELETE FROM leads`);
    await pool.query(`DELETE FROM lead_targets`);
  });

  function token(user: any) {
    return signToken({ id: user.id, employeeId: user.employeeId, role: user.role, email: user.email });
  }

  async function insertLead(opts: {
    code: string;
    assignedTo: string;
    status?: string;
    convertedAt?: string | null;
    statusHistory?: any[];
    collectedNCP?: number;
    createdAt?: string;
    updatedAt?: string;
  }) {
    await pool.query(
      `INSERT INTO leads (lead_code, customer_name, mobile, assigned_to, created_by, updated_by,
         current_status, created_at, updated_at, converted_at, status_history, is_deleted, custom_fields, follow_up_count)
       VALUES ($1,$1,'01710000000',$2,$2,$2,$3,$4,$5,$6,$7::jsonb,false,$8::jsonb,0)`,
      [
        opts.code,
        opts.assignedTo,
        opts.status || 'Converted',
        opts.createdAt || iso(Date.now() - 20 * D),
        opts.updatedAt || opts.createdAt || iso(Date.now() - 20 * D),
        opts.convertedAt ?? null,
        JSON.stringify(opts.statusHistory || []),
        JSON.stringify(opts.collectedNCP !== undefined ? { collectedNCP: opts.collectedNCP } : {}),
      ],
    );
  }

  it('migration 068 up() runs twice cleanly (070 is now the migration tail)', async () => {
    await migration068Up();
    await migration068Up();
    const cols = (await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'lead_targets' ORDER BY column_name`,
    )).rows.map((r: any) => r.column_name);
    assert.deepEqual(cols, ['created_at', 'id', 'period', 'set_by', 'target_amount', 'updated_at', 'user_id']);
    assert.equal(MIGRATION_IDS[MIGRATION_IDS.length - 1], '072_identity_unification');
    assert.ok(MIGRATION_IDS.indexOf('068_lead_targets') > MIGRATION_IDS.indexOf('067_stage_rules_next_action'));
  });

  it('admin sets a target; agent notified once; same amount re-save stays silent; change notifies again', async () => {
    const period = currentTargetPeriod();
    const set = (amount: number) => request(app)
      .post('/api/targets')
      .set('Authorization', `Bearer ${token(adminUser)}`)
      .send({ employeeId: 'EMPA', period, amount });

    const first = await set(50000);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.target.target, 50000);
    let notifs = (await pool.query(
      `SELECT title, message, event_type FROM notifications WHERE user_id = $1`, [employeeA.id],
    )).rows;
    assert.equal(notifs.length, 1);
    assert.equal(notifs[0].event_type, 'target-set');
    assert.ok(notifs[0].message.includes('৳50,000'), notifs[0].message);

    const again = await set(50000);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    notifs = (await pool.query(`SELECT id FROM notifications WHERE user_id = $1`, [employeeA.id])).rows;
    assert.equal(notifs.length, 1, 'same-amount re-save must not re-notify');

    const changed = await set(60000);
    assert.equal(changed.status, 200, JSON.stringify(changed.body));
    notifs = (await pool.query(
      `SELECT title, message FROM notifications WHERE user_id = $1 ORDER BY created_at`, [employeeA.id],
    )).rows;
    assert.equal(notifs.length, 2, 'a changed amount notifies again');
    assert.ok(notifs[1].message.includes('৳60,000') && notifs[1].message.includes('was ৳50,000'), notifs[1].message);

    const rows = (await pool.query(`SELECT target_amount FROM lead_targets WHERE user_id = $1 AND period = $2`, [employeeA.id, period])).rows;
    assert.equal(rows.length, 1, 'one row per person+month');
    assert.equal(Number(rows[0].target_amount), 60000);
  });

  it('setting your own target never notifies yourself', async () => {
    const res = await request(app)
      .post('/api/targets')
      .set('Authorization', `Bearer ${token(adminUser)}`)
      .send({ employeeId: 'ADMIN1', period: currentTargetPeriod(), amount: 10000 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const notifs = (await pool.query(`SELECT id FROM notifications WHERE user_id = $1`, [adminUser.id])).rows;
    assert.equal(notifs.length, 0);
  });

  it('manager sets inside scope; out-of-scope person answers 404', async () => {
    const ok = await request(app)
      .post('/api/targets')
      .set('Authorization', `Bearer ${token(managerUser)}`)
      .send({ employeeId: 'EMPB', period: currentTargetPeriod(), amount: 40000 });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));

    const out = await request(app)
      .post('/api/targets')
      .set('Authorization', `Bearer ${token(managerUser)}`)
      .send({ employeeId: 'OUT1', period: currentTargetPeriod(), amount: 40000 });
    assert.equal(out.status, 404, JSON.stringify(out.body));
    const rows = (await pool.query(`SELECT id FROM lead_targets WHERE user_id = $1`, [outsider.id])).rows;
    assert.equal(rows.length, 0, 'nothing was written for the outsider');
  });

  it('team lead and employee cannot set (403); unauthenticated 401', async () => {
    for (const user of [tlUser, employeeA]) {
      const res = await request(app)
        .post('/api/targets')
        .set('Authorization', `Bearer ${token(user)}`)
        .send({ employeeId: 'EMPB', period: currentTargetPeriod(), amount: 1000 });
      assert.equal(res.status, 403, `${user.employeeId}: ${JSON.stringify(res.body)}`);
    }
    const anon = await request(app)
      .post('/api/targets')
      .send({ employeeId: 'EMPB', period: currentTargetPeriod(), amount: 1000 });
    assert.equal(anon.status, 401);
  });

  it('invalid amount or period answers 400 and writes nothing', async () => {
    for (const body of [
      { employeeId: 'EMPA', period: currentTargetPeriod(), amount: 0 },
      { employeeId: 'EMPA', period: currentTargetPeriod(), amount: -5 },
      { employeeId: 'EMPA', period: currentTargetPeriod(), amount: 'lots' },
      { employeeId: 'EMPA', period: currentTargetPeriod(), amount: MAX_TARGET_AMOUNT + 1 },
      { employeeId: 'EMPA', period: '2026-13', amount: 1000 },
    ]) {
      const res = await request(app)
        .post('/api/targets')
        .set('Authorization', `Bearer ${token(adminUser)}`)
        .send(body);
      assert.equal(res.status, 400, `${JSON.stringify(body)} → ${JSON.stringify(res.body)}`);
    }
    const rows = (await pool.query(`SELECT id FROM lead_targets`)).rows;
    assert.equal(rows.length, 0);
  });

  it('GET /targets/my computes achieved from conversions (stamp + history fallback + custom_fields premium)', async () => {
    const month = parseCorporatePeriod({ period: 'THIS_MONTH' }, new Date());
    const inMonth = iso(month.start.getTime() + 2 * D);
    const lastMonth = iso(month.start.getTime() - 5 * D);
    await insertLead({ code: 'm_conv', assignedTo: employeeA.id, convertedAt: inMonth, collectedNCP: 12000, updatedAt: inMonth });
    await insertLead({
      code: 'm_hist', assignedTo: employeeA.id, convertedAt: null,
      statusHistory: [{ status: 'Converted', date: inMonth }], collectedNCP: 8000, updatedAt: inMonth,
    });
    await insertLead({ code: 'm_old', assignedTo: employeeA.id, convertedAt: lastMonth, collectedNCP: 99999, updatedAt: lastMonth });
    await insertLead({ code: 'm_open', assignedTo: employeeA.id, status: 'Contacted', collectedNCP: 5000, updatedAt: inMonth });
    await request(app)
      .post('/api/targets')
      .set('Authorization', `Bearer ${token(adminUser)}`)
      .send({ employeeId: 'EMPA', period: currentTargetPeriod(), amount: 50000 });

    const res = await request(app)
      .get('/api/targets/my')
      .set('Authorization', `Bearer ${token(employeeA)}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.target, 50000);
    assert.equal(res.body.achieved, 20000, 'last-month + non-converted excluded');
    assert.equal(res.body.converted, 2);
    assert.equal(res.body.pct, 40);
  });

  it('GET /targets/my without a target answers null target + null pct (achieved still real)', async () => {
    const month = parseCorporatePeriod({ period: 'THIS_MONTH' }, new Date());
    const inMonth = iso(month.start.getTime() + 1 * D);
    await insertLead({ code: 'n_conv', assignedTo: employeeB.id, convertedAt: inMonth, collectedNCP: 7000, updatedAt: inMonth });
    const res = await request(app)
      .get('/api/targets/my')
      .set('Authorization', `Bearer ${token(employeeB)}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.target, null);
    assert.equal(res.body.pct, null);
    assert.equal(res.body.achieved, 7000);
    assert.equal(res.body.converted, 1);
  });

  it('GET /targets/team is scope-bounded with canSet + honest totals', async () => {
    const month = parseCorporatePeriod({ period: 'THIS_MONTH' }, new Date());
    const inMonth = iso(month.start.getTime() + 2 * D);
    await insertLead({ code: 't_conv', assignedTo: employeeA.id, convertedAt: inMonth, collectedNCP: 20000, updatedAt: inMonth });
    await insertLead({ code: 't_out', assignedTo: outsider.id, convertedAt: inMonth, collectedNCP: 777777, updatedAt: inMonth });
    await request(app)
      .post('/api/targets')
      .set('Authorization', `Bearer ${token(managerUser)}`)
      .send({ employeeId: 'EMPA', period: currentTargetPeriod(), amount: 50000 });

    const mgr = await request(app)
      .get('/api/targets/team')
      .set('Authorization', `Bearer ${token(managerUser)}`);
    assert.equal(mgr.status, 200, JSON.stringify(mgr.body));
    const ids = (mgr.body.rows as any[]).map(r => r.employeeId);
    assert.ok(!ids.includes('OUT1'), 'outsider never named for the manager');
    assert.equal(mgr.body.canSet, true, 'manager may set');
    const a = (mgr.body.rows as any[]).find(r => r.employeeId === 'EMPA');
    assert.equal(a.target, 50000);
    assert.equal(a.achieved, 20000);
    assert.equal(a.pct, 40);
    assert.equal(mgr.body.totals.target, 50000);
    assert.equal(mgr.body.totals.achieved, 20000, 'outsider premium never enters the totals');
    assert.equal(mgr.body.totals.pct, 40);

    const tl = await request(app)
      .get('/api/targets/team')
      .set('Authorization', `Bearer ${token(tlUser)}`);
    assert.equal(tl.status, 200, JSON.stringify(tl.body));
    assert.equal(tl.body.canSet, false, 'team lead may read the rollup but never set');
    assert.ok(!(tl.body.rows as any[]).map(r => r.employeeId).includes('OUT1'));

    const own = await request(app)
      .get('/api/targets/team')
      .set('Authorization', `Bearer ${token(employeeA)}`);
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual((own.body.rows as any[]).map(r => r.employeeId), ['EMPA']);
    assert.equal(own.body.canSet, false);
  });
});

/* ====================================================================
   4. Source guards
==================================================================== */

describe('Targets — wiring guards (source)', () => {
  it('progress card is mounted on the Employee home', () => {
    const src = read('src/modules/workspace/pages/AgentHome.tsx');
    assert.ok(src.includes('TargetProgressCard'), 'card imported + rendered');
    assert.ok(src.indexOf('<TargetProgressCard') > src.indexOf('KpiCard'), 'card sits under the KPI grid');
  });

  it('rollup is mounted on the Team Overview home AFTER the league table', () => {
    const src = read('src/modules/workspace/pages/TeamOverviewHome.tsx');
    assert.ok(src.includes('TargetRollupTable'));
    assert.ok(
      src.indexOf('<TargetRollupTable') > src.indexOf('<FollowUpLeagueTable'),
      'rollup directly under follow-up control',
    );
  });

  it('nav: Targets for Manager + Admin only (exactly two entries)', () => {
    const src = read('src/layouts/enterpriseNav.ts');
    const entries = src.match(/\{ label: 'Targets', path: '\/targets'/g) || [];
    assert.equal(entries.length, 2, 'manager + admin lists only — never teamLead/agent');
    assert.ok(src.includes("'/targets': 'Targets'"), 'fallback label registered');
    assert.ok(src.includes("'Targets': 'Set monthly premium targets and track progress.'"), 'page description registered');
  });

  it('route gate: /targets is managerAllowed WITHOUT teamLeadAllowed', () => {
    const src = read('src/layouts/featureRouteAccess.ts');
    const line = src.split('\n').find(l => l.includes("'/targets':"));
    assert.ok(line, 'FEATURE_ROUTES entry exists');
    assert.ok(line!.includes('managerAllowed: true'));
    assert.ok(!line!.includes('teamLeadAllowed'), 'team leads stay out of the set screen');
  });

  it('App route + server router are mounted', () => {
    const app = read('src/App.tsx');
    assert.ok(app.includes("path: '/targets'"));
    assert.ok(app.includes('<FeatureGate route="/targets">'));
    const prod = read('server/routes/production.routes.ts');
    assert.ok(prod.includes('router.use(targetsRouter)'));
  });

  it('no new permission code was invented for the set gate', () => {
    const src = read('server/routes/production/targets.routes.ts');
    assert.ok(!src.includes("hasPermissionCode(caller, 'targets"), 'no permission-code gate');
    assert.ok(!src.includes("requirePermissionCode('targets"), 'no permission-code middleware');
    assert.ok(src.includes('callerHasTeamScope'), 'Manager arm via data visibility');
    assert.ok(src.includes('getCallerDbInfo'), 'role resolved DB-fresh');
  });
});
