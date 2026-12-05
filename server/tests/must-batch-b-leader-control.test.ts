/**
 * must-batch-b-leader-control.test.ts — Must Batch B: leader
 * control (2026-12-04, product review Must #3/#4).
 * ------------------------------------------------------------------
 * Pins the Batch B behaviour:
 *  (a) the escalation boundary rule (strictly more than 24h past
 *      due; exactly 24h is not yet due);
 *  (b) league sort + click-through link helpers (pure);
 *  (c) GET /team/follow-up-league end to end (PGlite): per-agent
 *      counts per the Queue-bucket definitions, converted-this-
 *      month via the conversion-date fallback chain
 *      (converted_at → first won status-history entry → updated_at),
 *      and scope limits (a leader never sees outside their
 *      subtree; an agent sees only their own row; admin sees all);
 *  (d) overdue escalation (DB): fires ONCE per due-date episode to
 *      the assignee's DIRECT leader, dedupes on re-run, re-fires
 *      on a new due date, skips terminal / unassigned / not-yet-24h
 *      leads, and rides runDailyPushReminders (summary carried);
 *  (e) demo-mode parity for both services (fallbackStore);
 *  (f) source guards: league table mounted on the Team Overview
 *      home, Queue ?assignee= support, escalation wired into the
 *      daily run, NO new Vercel cron, NO new migration.
 *
 * Fixtures use production column shapes (permission_code /
 * module_name / action_name; leads.assigned_to = users.id;
 * notifications with recipient_key / lead_code / event_type /
 * idempotency_key + the 040 unique partial index; FollowUpStatus
 * options carrying meta.isTerminal / meta.isWon like migration 060).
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
import { getDhakaBusinessDayBounds } from '../utils/businessTime.js';
import { parseCorporatePeriod } from '../utils/corporateSummary.js';
import { MIGRATION_IDS } from '../database/runMigrations.js';
import { fallbackStore } from '../fallbackStore.js';
import {
  isOverdueEscalationDue,
  overdueDaysText,
  runOverdueEscalations,
  OVERDUE_ESCALATION_EVENT,
} from '../services/OverdueEscalationService.js';
import { computeLeagueCounts } from '../services/FollowUpLeagueService.js';
import { runDailyPushReminders } from '../services/PushReminderService.js';
import { fcmRouteForNotification } from '../services/FcmService.js';
import {
  DEFAULT_LEAGUE_SORT,
  leagueBucketUrl,
  leagueMemberUrl,
  nextLeagueSort,
  sortLeagueRows,
} from '../../src/modules/workspace/utils/followUpLeague.js';
import type { FollowUpLeagueRow } from '../../src/modules/team/services/followUpLeagueService.js';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8');

import { JWT_SECRET } from '../routes/production/shared.js';

const H = 3600 * 1000;
const D = 24 * H;
const NOW = new Date('2026-12-04T04:00:00.000Z'); // 10:00 Dhaka
const iso = (t: number) => new Date(t).toISOString();

/* ====================================================================
   1. Pure rules
==================================================================== */

describe('Must Batch B — escalation boundary (pure)', () => {
  it('exactly 24h past due is NOT yet due (strictly greater)', () => {
    assert.equal(isOverdueEscalationDue(iso(NOW.getTime() - 24 * H), NOW), false);
  });

  it('24h + 1s past due IS due', () => {
    assert.equal(isOverdueEscalationDue(iso(NOW.getTime() - 24 * H - 1000), NOW), true);
  });

  it('23h59m past due is not due; future and missing dates are not due', () => {
    assert.equal(isOverdueEscalationDue(iso(NOW.getTime() - 23 * H - 59 * 60000), NOW), false);
    assert.equal(isOverdueEscalationDue(iso(NOW.getTime() + H), NOW), false);
    assert.equal(isOverdueEscalationDue(null, NOW), false);
    assert.equal(isOverdueEscalationDue('', NOW), false);
    assert.equal(isOverdueEscalationDue('not-a-date', NOW), false);
  });

  it('overdueDaysText counts whole days, minimum 1', () => {
    assert.equal(overdueDaysText(iso(NOW.getTime() - 25 * H), NOW), '1');
    assert.equal(overdueDaysText(iso(NOW.getTime() - 49 * H), NOW), '2');
    assert.equal(overdueDaysText(iso(NOW.getTime() - 10 * D), NOW), '10');
  });
});

describe('Must Batch B — league sort + links (pure)', () => {
  const row = (over: Partial<FollowUpLeagueRow>): FollowUpLeagueRow => ({
    userId: 'u1', employeeId: 'E1', name: 'Agent', designation: null, roleName: null,
    tier: 'teamMember', isSelf: false,
    overdue: 0, dueToday: 0, noNextDate: 0, untouched7d: 0, convertedThisMonth: 0,
    ...over,
  });

  it('default sort is Overdue desc; ties break by name A→Z', () => {
    const rows = [
      row({ employeeId: 'E2', name: 'Zaman', overdue: 3 }),
      row({ employeeId: 'E1', name: 'Abul', overdue: 3 }),
      row({ employeeId: 'E3', name: 'Mina', overdue: 7 }),
      row({ employeeId: 'E4', name: 'Rina', overdue: 0 }),
    ];
    assert.deepEqual(
      sortLeagueRows(rows, DEFAULT_LEAGUE_SORT).map(r => r.employeeId),
      ['E3', 'E1', 'E2', 'E4'],
    );
  });

  it('header click flips direction on the same key; name starts asc', () => {
    assert.deepEqual(nextLeagueSort(DEFAULT_LEAGUE_SORT, 'overdue'), { key: 'overdue', dir: 'asc' });
    assert.deepEqual(nextLeagueSort(DEFAULT_LEAGUE_SORT, 'name'), { key: 'name', dir: 'asc' });
    assert.deepEqual(nextLeagueSort(DEFAULT_LEAGUE_SORT, 'dueToday'), { key: 'dueToday', dir: 'desc' });
    const asc = sortLeagueRows(
      [row({ employeeId: 'E1', name: 'B', overdue: 5 }), row({ employeeId: 'E2', name: 'A', overdue: 1 })],
      { key: 'overdue', dir: 'asc' },
    );
    assert.deepEqual(asc.map(r => r.employeeId), ['E2', 'E1']);
  });

  it('click-through links target the existing surfaces', () => {
    assert.equal(leagueMemberUrl('EMP A'), '/leads?member=EMP%20A');
    assert.equal(leagueBucketUrl('overdue', 'EMPA'), '/follow-up?bucket=overdue&assignee=EMPA');
    assert.equal(leagueBucketUrl('today', 'EMPA'), '/follow-up?bucket=today&assignee=EMPA');
    assert.equal(leagueBucketUrl('noaction', 'EMPA'), '/follow-up?bucket=noaction&assignee=EMPA');
  });
});

/* ====================================================================
   2. Demo-mode parity (fallbackStore; no DATABASE_URL)
==================================================================== */

describe('Must Batch B — demo-mode parity', () => {
  let savedUsers: any[];
  let savedLeads: any[];
  let savedNotifications: any[];
  let savedOptions: any[];

  before(() => {
    savedUsers = [...((fallbackStore as any).users || [])];
    savedLeads = [...((fallbackStore as any).leads || [])];
    savedNotifications = [...((fallbackStore as any).notifications || [])];
    savedOptions = [...((fallbackStore as any).options || [])];
  });

  after(() => {
    (fallbackStore as any).users = savedUsers;
    (fallbackStore as any).leads = savedLeads;
    (fallbackStore as any).notifications = savedNotifications;
    (fallbackStore as any).options = savedOptions;
  });

  beforeEach(() => {
    (fallbackStore as any).users = [
      { id: 'u-mgr', employeeId: 'MGRA', fullName: 'Manager A', status: 'Active', isActive: true },
      { id: 'u-tl', employeeId: 'TLA', fullName: 'Team Lead A', managerId: 'MGRA', status: 'Active', isActive: true },
      { id: 'u-a', employeeId: 'EMPA', fullName: 'Employee A', managerId: 'TLA', status: 'Active', isActive: true },
      { id: 'u-b', employeeId: 'EMPB', fullName: 'Employee B', managerId: 'TLA', status: 'Active', isActive: true },
    ];
    (fallbackStore as any).options = [
      { id: 'o1', type: 'FollowUpStatus', value: 'Converted', meta: { isTerminal: true, isWon: true } },
      { id: 'o2', type: 'FollowUpStatus', value: 'Not Interested', meta: { isTerminal: true, isLost: true } },
      { id: 'o3', type: 'FollowUpStatus', value: 'Contacted', meta: { isTerminal: false } },
      { id: 'o4', type: 'FollowUpStatus', value: 'New', meta: { isTerminal: false } },
    ];
    (fallbackStore as any).leads = [];
    (fallbackStore as any).notifications = [];
  });

  it('demo league counts mirror the bucket definitions', async () => {
    const bounds = getDhakaBusinessDayBounds(NOW);
    const month = parseCorporatePeriod({ period: 'THIS_MONTH' }, NOW);
    const inMonth = new Date(month.start.getTime() + 2 * D).toISOString();
    (fallbackStore as any).leads = [
      // overdue (due before today start)
      { id: 'd1', assignedTo: 'EMPA', currentStatus: 'Contacted', nextFollowUpDate: iso(bounds.todayStart.getTime() - 2 * D), lastFollowUpDate: iso(NOW.getTime() - D), creationDate: iso(NOW.getTime() - 5 * D) },
      // due today
      { id: 'd2', assignedTo: 'EMPA', currentStatus: 'Contacted', nextFollowUpDate: iso(bounds.todayStart.getTime() + 3 * H), lastFollowUpDate: iso(NOW.getTime() - D), creationDate: iso(NOW.getTime() - 5 * D) },
      // no next date + untouched (created 10d ago, never contacted)
      { id: 'd3', assignedTo: 'EMPA', currentStatus: 'New', nextFollowUpDate: null, lastFollowUpDate: null, creationDate: iso(NOW.getTime() - 10 * D) },
      // terminal overdue — must NOT count as overdue
      { id: 'd4', assignedTo: 'EMPA', currentStatus: 'Not Interested', nextFollowUpDate: iso(bounds.todayStart.getTime() - 3 * D), creationDate: iso(NOW.getTime() - 9 * D) },
      // converted this month via convertedAt stamp
      { id: 'd5', assignedTo: 'EMPA', currentStatus: 'Converted', convertedAt: inMonth, creationDate: iso(NOW.getTime() - 20 * D), timestamp: inMonth },
      // converted LAST month via status-history won entry (no stamp)
      { id: 'd6', assignedTo: 'EMPA', currentStatus: 'Converted', convertedAt: null, statusHistory: [{ status: 'Converted', date: iso(month.start.getTime() - 5 * D) }], creationDate: iso(NOW.getTime() - 40 * D), timestamp: iso(month.start.getTime() - 5 * D) },
      // EMPB: one overdue
      { id: 'd7', assignedTo: 'EMPB', currentStatus: 'Contacted', nextFollowUpDate: iso(bounds.todayStart.getTime() - D), lastFollowUpDate: iso(NOW.getTime() - 2 * D), creationDate: iso(NOW.getTime() - 4 * D) },
    ];
    const counts = await computeLeagueCounts({ all: true, userIds: [], employeeIds: [] }, NOW);
    const a = counts.get('EMPA');
    assert.ok(a, 'EMPA counts exist');
    assert.equal(a.overdue, 1, 'terminal overdue excluded');
    assert.equal(a.dueToday, 1);
    assert.equal(a.noNextDate, 1);
    assert.equal(a.untouched7d, 1, 'never-contacted 10d-old lead is untouched');
    assert.equal(a.convertedThisMonth, 1, 'last-month conversion excluded via fallback chain');
    assert.equal(counts.get('EMPB')?.overdue, 1);
  });

  it('demo escalation notifies the direct leader once per episode', async () => {
    (fallbackStore as any).leads = [
      { id: 'e1', leadCode: 'E1', customerName: 'Cust One', assignedTo: 'EMPA', currentStatus: 'Contacted', nextFollowUpDate: iso(NOW.getTime() - 30 * H) },
      { id: 'e2', leadCode: 'E2', customerName: 'Cust Two', assignedTo: 'EMPA', currentStatus: 'Contacted', nextFollowUpDate: iso(NOW.getTime() - 12 * H) },
      { id: 'e3', leadCode: 'E3', customerName: 'Cust Three', assignedTo: 'EMPA', currentStatus: 'Converted', nextFollowUpDate: iso(NOW.getTime() - 72 * H) },
    ];
    const first = await runOverdueEscalations(NOW);
    assert.equal(first.scanned, 1, 'only the >24h non-terminal lead is a candidate');
    assert.equal(first.escalated, 1);
    const notifs = (fallbackStore as any).notifications as any[];
    assert.equal(notifs.length, 1);
    assert.equal(notifs[0].userId, 'u-tl', 'direct leader (TLA) is the recipient');
    assert.equal(notifs[0].eventType, OVERDUE_ESCALATION_EVENT);
    assert.ok(notifs[0].message.includes('Employee A'), 'message names the agent');
    assert.ok(notifs[0].message.includes('Cust One'), 'message names the lead');
    assert.ok(notifs[0].message.includes('1 day overdue'), 'message says how overdue');

    const second = await runOverdueEscalations(NOW);
    assert.equal(second.escalated, 0, 're-run creates nothing');
    assert.equal(second.deduped, 1);
    assert.equal(((fallbackStore as any).notifications as any[]).length, 1);

    // A NEW due date opens a new episode.
    ((fallbackStore as any).leads as any[])[0].nextFollowUpDate = iso(NOW.getTime() - 26 * H);
    const third = await runOverdueEscalations(NOW);
    assert.equal(third.escalated, 1, 'new due date re-escalates');
    assert.equal(((fallbackStore as any).notifications as any[]).length, 2);
  });
});

/* ====================================================================
   3. HTTP integration (PGlite)
==================================================================== */

// Production module/action for a permission code (migrations 025/042/063
// seeds); mechanical derivation for codes production does not seed.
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
      alternate_mobile VARCHAR(30),
      email VARCHAR(255),
      marital_status VARCHAR(50),
      occupation VARCHAR(150),
      address TEXT,
      area VARCHAR(150),
      district VARCHAR(100),
      division VARCHAR(100),
      source VARCHAR(100),
      priority VARCHAR(30) DEFAULT 'NORMAL',
      expected_premium NUMERIC(14,2),
      expected_value NUMERIC(14,2),
      notes TEXT,
      assigned_to UUID,
      assigned_by UUID,
      assigned_at TIMESTAMP,
      previous_assigned_to UUID,
      last_contacted_at TIMESTAMP,
      next_follow_up_at TIMESTAMP,
      current_status VARCHAR(255) DEFAULT 'New',
      status_history JSONB DEFAULT '[]'::jsonb,
      assignment_history JSONB DEFAULT '[]'::jsonb,
      documents JSONB DEFAULT '[]'::jsonb,
      custom_fields JSONB DEFAULT '{}'::jsonb,
      tags JSONB DEFAULT '[]'::jsonb,
      created_by UUID,
      updated_by UUID,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      is_deleted BOOLEAN DEFAULT FALSE,
      deleted_at TIMESTAMP,
      deleted_by UUID,
      corporate_client_code VARCHAR(50),
      corporate_client_name VARCHAR(200),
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
      remarks TEXT,
      next_follow_up_at TIMESTAMP,
      next_call_at TIMESTAMP,
      meeting_at TIMESTAMP,
      meeting_type VARCHAR(255),
      collected_ncp NUMERIC(14,2),
      projected_ncp NUMERIC(14,2),
      sum_assured NUMERIC(14,2),
      product_name VARCHAR(255),
      loss_reason TEXT,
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

describe('Must Batch B — league endpoint + escalation (HTTP, PGlite)', () => {
  let pool: any;
  let app: express.Express;
  let adminUser: any;
  let managerUser: any;
  let tlUser: any;
  let employeeA: any;
  let employeeB: any;
  let outsider: any;
  let noPermUser: any;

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
    const adminRoleId = (await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility) VALUES ('ADMIN', 'Admin', 100, 'Organization') RETURNING id`,
    )).rows[0].id;
    const managerRoleId = (await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility) VALUES ('MANAGER', 'Manager', 50, 'DownTeam') RETURNING id`,
    )).rows[0].id;
    const employeeRoleId = (await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility) VALUES ('EMPLOYEE', 'Employee', 10, 'Own') RETURNING id`,
    )).rows[0].id;
    const noLeadRoleId = (await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility) VALUES ('NOLEAD', 'No Lead Access', 10, 'Own') RETURNING id`,
    )).rows[0].id;

    const permIds: Record<string, string> = {};
    for (const code of ['leads.view', 'leads.create', 'leads.edit', 'leads.delete', 'leads.assign', 'leads.transfer', 'leads.import', 'leads.export']) {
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

    // FollowUpStatus dictionary with production meta flags (060).
    const statuses: Array<[string, Record<string, any>]> = [
      ['New', { isTerminal: false }],
      ['Contacted', { isTerminal: false }],
      ['No Response', { isTerminal: false }],
      ['Busy', { isTerminal: false }],
      ['Interested', { isTerminal: false }],
      ['Follow-up Set', { isTerminal: false }],
      ['Meeting Fixed', { isTerminal: false }],
      ['Meeting Completed', { isTerminal: false }],
      ['Pipeline Locked', { isTerminal: false }],
      ['Converted', { isTerminal: true, isWon: true }],
      ['Not Interested', { isTerminal: true, isLost: true }],
    ];
    for (let i = 0; i < statuses.length; i++) {
      await pool.query(
        `INSERT INTO options (field_key, option_value, option_label, sort_order, is_active, meta) VALUES ('FollowUpStatus', $1, $1, $2, true, $3::jsonb) ON CONFLICT DO NOTHING`,
        [statuses[i][0], i + 1, JSON.stringify(statuses[i][1])],
      );
    }

    const insertUser = async (empId: string, name: string, email: string, roleId: string, managerId: string | null, chain: string[]) => {
      const res: any = await pool.query(
        `INSERT INTO users (employee_id, full_name, email, password, role_id, department_id, manager_id, reporting_chain, is_active)
         VALUES ($1, $2, $3, 'hashed', $4, $5, $6, $7::jsonb, true) RETURNING id`,
        [empId, name, email, roleId, deptId, managerId, JSON.stringify(chain)],
      );
      return res.rows[0].id as string;
    };

    const adminId = await insertUser('ADMIN1', 'Admin User', 'admin@test.com', adminRoleId, null, []);
    adminUser = { id: adminId, employeeId: 'ADMIN1', email: 'admin@test.com', role: 'ADMIN' };
    const mgrId = await insertUser('MGRA', 'Manager A', 'mgra@test.com', managerRoleId, null, []);
    managerUser = { id: mgrId, employeeId: 'MGRA', email: 'mgra@test.com', role: 'MANAGER' };
    const tlId = await insertUser('TLA', 'Team Lead A', 'tla@test.com', employeeRoleId, mgrId, ['MGRA']);
    tlUser = { id: tlId, employeeId: 'TLA', email: 'tla@test.com', role: 'EMPLOYEE' };
    const empAId = await insertUser('EMPA', 'Employee A', 'empaa@test.com', employeeRoleId, tlId, ['TLA', 'MGRA']);
    employeeA = { id: empAId, employeeId: 'EMPA', email: 'empaa@test.com', role: 'EMPLOYEE' };
    const empBId = await insertUser('EMPB', 'Employee B', 'empb@test.com', employeeRoleId, tlId, ['TLA', 'MGRA']);
    employeeB = { id: empBId, employeeId: 'EMPB', email: 'empb@test.com', role: 'EMPLOYEE' };
    const outId = await insertUser('OUT1', 'Outsider One', 'out1@test.com', employeeRoleId, null, []);
    outsider = { id: outId, employeeId: 'OUT1', email: 'out1@test.com', role: 'EMPLOYEE' };
    const noPermId = await insertUser('NOPERM', 'No Perm', 'noperm@test.com', noLeadRoleId, null, []);
    noPermUser = { id: noPermId, employeeId: 'NOPERM', email: 'noperm@test.com', role: 'NOLEAD' };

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
  });

  function token(user: any) {
    return signToken({ id: user.id, employeeId: user.employeeId, role: user.role, email: user.email });
  }

  async function insertLead(opts: {
    code: string;
    name?: string;
    assignedTo: string | null;
    nextAt?: string | null;
    status?: string;
    lastContactedAt?: string | null;
    createdAt?: string;
    updatedAt?: string;
    convertedAt?: string | null;
    statusHistory?: any[];
    deleted?: boolean;
  }) {
    await pool.query(
      `INSERT INTO leads (lead_code, customer_name, mobile, assigned_to, created_by, updated_by,
         current_status, next_follow_up_at, last_contacted_at, created_at, updated_at,
         converted_at, status_history, is_deleted, custom_fields, follow_up_count)
       VALUES ($1,$2,'01710000000',$3,$3,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,'{}'::jsonb,0)`,
      [
        opts.code,
        opts.name || opts.code,
        opts.assignedTo,
        opts.status || 'Contacted',
        opts.nextAt ?? null,
        opts.lastContactedAt ?? null,
        opts.createdAt || iso(Date.now() - 5 * D),
        opts.updatedAt || opts.createdAt || iso(Date.now() - 5 * D),
        opts.convertedAt ?? null,
        JSON.stringify(opts.statusHistory || []),
        opts.deleted === true,
      ],
    );
  }

  const bounds = () => getDhakaBusinessDayBounds(new Date());

  it('league: manager sees subtree rows with exact per-bucket counts', async () => {
    const b = bounds();
    const month = parseCorporatePeriod({ period: 'THIS_MONTH' }, new Date());
    const inMonth = new Date(month.start.getTime() + 2 * D).toISOString();
    const lastMonth = new Date(month.start.getTime() - 5 * D).toISOString();

    // EMPA: 2 overdue (one is terminal-status → excluded → 1), 1 due
    // today, 1 no-date+untouched, 1 converted this month (stamp),
    // 1 converted last month (history fallback), 1 converted this
    // month via updated_at fallback (no stamp, empty history).
    await insertLead({ code: 'a_over', assignedTo: employeeA.id, nextAt: iso(b.todayStart.getTime() - 2 * D), lastContactedAt: iso(Date.now() - D) });
    await insertLead({ code: 'a_term', assignedTo: employeeA.id, status: 'Not Interested', nextAt: iso(b.todayStart.getTime() - 3 * D) });
    await insertLead({ code: 'a_today', assignedTo: employeeA.id, nextAt: iso(b.todayStart.getTime() + 3 * H), lastContactedAt: iso(Date.now() - D) });
    await insertLead({ code: 'a_dark', assignedTo: employeeA.id, status: 'New', nextAt: null, lastContactedAt: null, createdAt: iso(Date.now() - 10 * D) });
    await insertLead({ code: 'a_conv', assignedTo: employeeA.id, status: 'Converted', convertedAt: inMonth, createdAt: iso(Date.now() - 20 * D), updatedAt: inMonth });
    await insertLead({
      code: 'a_conv_old', assignedTo: employeeA.id, status: 'Converted', convertedAt: null,
      statusHistory: [{ status: 'Converted', date: lastMonth }],
      createdAt: iso(Date.now() - 40 * D), updatedAt: lastMonth,
    });
    await insertLead({
      code: 'a_conv_upd', assignedTo: employeeA.id, status: 'Converted', convertedAt: null,
      statusHistory: [], createdAt: iso(Date.now() - 30 * D), updatedAt: inMonth,
    });
    // EMPB: 1 overdue.
    await insertLead({ code: 'b_over', assignedTo: employeeB.id, nextAt: iso(b.todayStart.getTime() - D), lastContactedAt: iso(Date.now() - 2 * D) });
    // OUT1 (outside MGRA subtree): 3 overdue — must never appear.
    await insertLead({ code: 'o_1', assignedTo: outsider.id, nextAt: iso(b.todayStart.getTime() - D) });
    await insertLead({ code: 'o_2', assignedTo: outsider.id, nextAt: iso(b.todayStart.getTime() - D) });
    await insertLead({ code: 'o_3', assignedTo: outsider.id, nextAt: iso(b.todayStart.getTime() - D) });

    const res = await request(app)
      .get('/api/team/follow-up-league')
      .set('Authorization', `Bearer ${token(managerUser)}`);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const rows = res.body.rows as any[];
    const empIds = rows.map(r => r.employeeId);
    assert.ok(!empIds.includes('OUT1'), 'outsider never named for the manager');
    assert.ok(!empIds.includes('ADMIN1'), 'admin outside the subtree not named');

    const a = rows.find(r => r.employeeId === 'EMPA');
    assert.ok(a, 'EMPA row exists');
    assert.equal(a.overdue, 1, 'terminal overdue excluded');
    assert.equal(a.dueToday, 1);
    assert.equal(a.noNextDate, 1);
    assert.equal(a.untouched7d, 1, 'never-contacted 10d-old lead');
    assert.equal(a.convertedThisMonth, 2, 'stamp + updated_at fallback; last-month history excluded');

    const bb = rows.find(r => r.employeeId === 'EMPB');
    assert.equal(bb.overdue, 1);
    assert.equal(bb.convertedThisMonth, 0);
  });

  it('league: an agent sees only their own row; admin sees everyone', async () => {
    const b = bounds();
    await insertLead({ code: 'x_over', assignedTo: outsider.id, nextAt: iso(b.todayStart.getTime() - D) });
    await insertLead({ code: 'a_over2', assignedTo: employeeA.id, nextAt: iso(b.todayStart.getTime() - D) });

    const own = await request(app)
      .get('/api/team/follow-up-league')
      .set('Authorization', `Bearer ${token(employeeA)}`);
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual((own.body.rows as any[]).map(r => r.employeeId), ['EMPA']);

    const admin = await request(app)
      .get('/api/team/follow-up-league')
      .set('Authorization', `Bearer ${token(adminUser)}`);
    assert.equal(admin.status, 200, JSON.stringify(admin.body));
    const adminIds = (admin.body.rows as any[]).map(r => r.employeeId);
    assert.ok(adminIds.includes('OUT1') && adminIds.includes('EMPA') && adminIds.includes('MGRA'));
    assert.equal((admin.body.rows as any[]).find(r => r.employeeId === 'OUT1').overdue, 1);
  });

  it('league: without leads.view the endpoint refuses (403)', async () => {
    const res = await request(app)
      .get('/api/team/follow-up-league')
      .set('Authorization', `Bearer ${token(noPermUser)}`);
    assert.equal(res.status, 403, JSON.stringify(res.body));
  });

  it('escalation: fires once to the direct leader, dedupes, re-fires on a new date', async () => {
    const now = new Date();
    await insertLead({ code: 'esc_1', name: 'Esc One', assignedTo: employeeA.id, nextAt: iso(now.getTime() - 30 * H) });

    const first = await runOverdueEscalations(now);
    assert.equal(first.scanned, 1);
    assert.equal(first.escalated, 1);
    assert.equal(first.deduped, 0);

    const notifs = (await pool.query(
      `SELECT * FROM notifications WHERE event_type = $1`, [OVERDUE_ESCALATION_EVENT],
    )).rows;
    assert.equal(notifs.length, 1);
    assert.equal(String(notifs[0].user_id), tlUser.id, 'direct leader TLA is the recipient');
    assert.equal(notifs[0].recipient_key, 'TLA');
    assert.ok(notifs[0].message.includes('Employee A'), 'names the agent');
    assert.ok(notifs[0].message.includes('Esc One'), 'names the lead');
    assert.ok(notifs[0].message.includes('1 day overdue'), 'says how overdue');
    assert.equal(
      fcmRouteForNotification({ eventType: OVERDUE_ESCALATION_EVENT, referenceType: 'lead', leadCode: 'esc_1' }),
      '/leads?leadId=esc_1',
      'tap route opens the lead (existing pattern)',
    );

    const second = await runOverdueEscalations(now);
    assert.equal(second.escalated, 0, 're-run creates nothing');
    assert.equal(second.deduped, 1);
    assert.equal(
      (await pool.query(`SELECT COUNT(*)::int AS c FROM notifications`)).rows[0].c, 1,
    );

    // New due date (still >24h past) = new episode.
    await pool.query(
      `UPDATE leads SET next_follow_up_at = $1 WHERE lead_code = 'esc_1'`,
      [iso(now.getTime() - 26 * H)],
    );
    const third = await runOverdueEscalations(now);
    assert.equal(third.escalated, 1, 'new due date re-escalates');
    assert.equal(
      (await pool.query(`SELECT COUNT(*)::int AS c FROM notifications`)).rows[0].c, 2,
    );
  });

  it('escalation: skips not-yet-24h, exactly-24h, terminal and unassigned leads', async () => {
    const now = new Date();
    await insertLead({ code: 'esc_23h', assignedTo: employeeA.id, nextAt: iso(now.getTime() - 23 * H) });
    await insertLead({ code: 'esc_24h', assignedTo: employeeA.id, nextAt: iso(now.getTime() - 24 * H) });
    await insertLead({ code: 'esc_term', assignedTo: employeeA.id, status: 'Converted', nextAt: iso(now.getTime() - 72 * H) });
    await insertLead({ code: 'esc_unassigned', assignedTo: null, nextAt: iso(now.getTime() - 72 * H) });
    await insertLead({ code: 'esc_deleted', assignedTo: employeeA.id, nextAt: iso(now.getTime() - 72 * H), deleted: true });

    const run = await runOverdueEscalations(now);
    assert.equal(run.scanned, 0, 'none of the five is a candidate');
    assert.equal(run.escalated, 0);
    assert.equal(
      (await pool.query(`SELECT COUNT(*)::int AS c FROM notifications`)).rows[0].c, 0,
    );
  });

  it('escalation: rides the daily push run (summary carried, VAPID-independent)', async () => {
    const now = new Date();
    await insertLead({ code: 'esc_cron', name: 'Cron Lead', assignedTo: employeeB.id, nextAt: iso(now.getTime() - 50 * H) });

    const summary = await runDailyPushReminders(now);
    assert.equal(summary.overdueEscalation.scanned, 1);
    assert.equal(summary.overdueEscalation.escalated, 1);
    const notifs = (await pool.query(
      `SELECT * FROM notifications WHERE event_type = $1`, [OVERDUE_ESCALATION_EVENT],
    )).rows;
    assert.equal(notifs.length, 1);
    assert.equal(String(notifs[0].user_id), tlUser.id, 'EMPB escalates to TLA');
    assert.ok(notifs[0].message.includes('2 days overdue'));
  });
});

/* ====================================================================
   4. Source guards
==================================================================== */

describe('Must Batch B — source guards', () => {
  it('league table is mounted on the Team Overview home (one place)', () => {
    const home = read('src/modules/workspace/pages/TeamOverviewHome.tsx');
    assert.ok(home.includes('<FollowUpLeagueTable'), 'TeamOverviewHome mounts the league table');
    assert.ok(home.includes('scopeEmployeeIds={scopeIds}'), 'league rows join onto the home scope');
    const table = read('src/modules/workspace/components/FollowUpLeagueTable.tsx');
    assert.ok(table.includes("loadFollowUpLeague"), 'table loads the league endpoint');
    assert.ok(table.includes('leagueBucketUrl('), 'count cells click through to Queue buckets');
    assert.ok(table.includes('leagueMemberUrl('), 'name/untouched/converted click through to LeadList');
  });

  it('the Queue page reads ?assignee= and passes it to the server filter', () => {
    const queue = read('src/modules/leads/pages/FollowUpStrategy.tsx');
    assert.ok(queue.includes("searchParams.get('assignee')"), 'Queue reads the assignee param');
    assert.ok(queue.includes('assignedTo: assigneeParam'), 'Queue forwards it to getFollowUpQueue');
    assert.ok(queue.includes('clearAssignee'), 'the filter can be cleared in place');
  });

  it('escalation is wired into the daily run; no new cron; no new migration', () => {
    const push = read('server/services/PushReminderService.ts');
    assert.ok(push.includes('runOverdueEscalations(now)'), 'daily run executes the escalation pass');
    assert.ok(push.includes('overdueEscalation'), 'summary carries the escalation counts');
    const vercel = JSON.parse(read('vercel.json'));
    assert.equal(vercel.crons.length, 2, 'still exactly the two existing crons');
    assert.equal(
      MIGRATION_IDS[MIGRATION_IDS.indexOf('067_stage_rules_next_action') + 1],
      '068_lead_targets',
      'Batch B added no migration (idempotency machinery reused); 068 arrived later with Targets',
    );
  });

  it('league endpoint is gated like the KPI drill-down (leads.view)', () => {
    const users = read('server/routes/production/users.routes.ts');
    const idx = users.indexOf("router.get('/team/follow-up-league'");
    assert.ok(idx > 0, 'endpoint exists');
    const slice = users.slice(idx, idx + 1200);
    assert.ok(slice.includes("hasPermissionCode(caller, 'leads.view')"), 'leads.view gate');
    assert.ok(slice.includes('loadTeamOverviewForCaller'), 'people set = overview scope');
    assert.ok(slice.includes('computeLeagueCounts'), 'counts from the league service');
  });
});
