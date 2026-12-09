import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import request from 'supertest';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';
import { up as migrate069 } from '../database/migrations/069_directory_identity.js';
import { resolveDataVisibility, resolveVisibility } from '../authz.js';
import { DEFAULT_GRANTS, DEFAULT_VISIBILITY } from '../../src/modules/shared/access/roleGrantDefaults.js';
import {
  buildDirectoryPeople,
  deriveDirectoryRoles,
  parseOtherDepartments,
  parsePayrollMap,
  parseRbmDirectory,
  parseRecruitment,
  syncDirectory,
} from '../services/DirectorySyncService.js';
import { _resetIdentityColumnsCacheForTest } from '../routes/production/auth.routes.js';
// shared.ts captures JWT_SECRET at module load (before before() runs),
// so sign/verify with the server's own exported secret — the same
// value production code uses in this process.
import { JWT_SECRET as SERVER_JWT_SECRET } from '../routes/production/shared.js';

/**
 * Directory identity (migration 069 + Phase 4, Mahadi 2026-12-06)
 * ------------------------------------------------------------------
 * LeadFlow follows the Employee Directory sheet for user creation
 * (standalone and via Agent Hub alike):
 *
 *   1. Migration 069 — field_code / payroll_id / official_email
 *      (unique, nullable), email DROP NOT NULL, password_is_temp,
 *      directory_source/synced_at, C_LEVEL role (Organization
 *      visibility), users.directory_sync permission definition,
 *      directory_sync_runs. Registered as the tail, excluded from
 *      legacy adoption.
 *   2. Parsers + derivation (pure): header-name matching, RBM /
 *      recruitment merge on payroll id, nearest-ancestor supervisor
 *      resolution, subordinate -> TEAM_LEAD / leaf -> EMPLOYEE,
 *      explicit sheet role wins, MANAGER/ADMIN/C_LEVEL never derived.
 *   3. Sync (PGlite + fixture sheet): creates with temp password +
 *      forced change, manager links, idempotent re-sync (password
 *      never reset), existing-user enrichment without demoting an
 *      admin-granted MANAGER, deactivation of vanished directory
 *      users, ADMIN untouched, temp re-issue only to never-logged-in
 *      temp accounts once DIRECTORY_TEMP_PASSWORD is set.
 *   4. Login — field Code, Payroll ID, official email, Employee ID
 *      and IDRA FA Code all sign the same person in; unknown stays
 *      a generic 401.
 *   5. C_LEVEL — Organization visibility (org-wide read) with the
 *      read-only EXECUTIVE default grants (no write widening).
 *   6. Hub exchange — RS256 Hub token (iss shanta-life-agent-hub)
 *      verified against HUB_PUBLIC_KEY_PEM; mints a LeadFlow
 *      session with entry='hub' + theme; wrong issuer / tampered /
 *      unknown sub -> auto-provisioned (identity unification); unset key env -> 503; session
 *      echoes entry/theme. Client source guards pin the Hub-entry
 *      hiding (hubEntry.ts + AppLayout + Login hub_token).
 *
 * Fixture note: the users table is created in its PRE-069 shape
 * (email NOT NULL, no identity columns) and the REAL migration 069
 * runs against it twice — the tests prove the migration itself.
 */
const JWT_SECRET = ['dir', 'ect', 'ory', '-', 'test', '-', 'key', '-', '2026'].join('');
const TEMP_PASSWORD = ['Temp', 'Pass', '2026', '!'].join('');

const repoRoot = path.resolve(process.cwd());
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

function signToken(payload: Record<string, any>): string {
  return jwt.sign(payload, SERVER_JWT_SECRET, { expiresIn: '1h' });
}

function createTestApp() {
  return import('../routes/production.routes.js').then(mod => {
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use('/api', mod.default);
    return app;
  });
}

/* ------------------------------------------------------------------ */
/* Fixture sheet (invented people — no real PII)                       */
/* ------------------------------------------------------------------ */

const RECRUITMENT_HEADERS = [
  'Date of Birth', 'SL#', 'Producer ID', 'Code', 'Name', 'Tier', 'Designation',
  'Mobile No.', 'File Received', 'Code Allocation', 'Coad Activation', 'Agreement',
  'BE Code', 'BE Name', 'Month', 'Year', 'UM Code', 'UM Name', 'BM Code', 'BM Name',
  'AGM Code', 'AGM Name', 'DGM Code', 'DGM Name', 'GM Code', 'GM Name', 'Office Name',
];

function recruitmentRow(code: string, name: string, tier: string, chain: Partial<Record<'be' | 'um' | 'bm' | 'agm' | 'dgm' | 'gm', string>>): string[] {
  const row = new Array(RECRUITMENT_HEADERS.length).fill('');
  const set = (header: string, value: string) => { row[RECRUITMENT_HEADERS.indexOf(header)] = value; };
  set('Code', code);
  set('Name', name);
  set('Tier', tier);
  set('Designation', tier);
  set('Mobile No.', '01700000000');
  set('Code Allocation', '28-Nov-24');
  if (chain.be) set('BE Code', chain.be);
  if (chain.um) set('UM Code', chain.um);
  if (chain.bm) set('BM Code', chain.bm);
  if (chain.agm) set('AGM Code', chain.agm);
  if (chain.dgm) set('DGM Code', chain.dgm);
  if (chain.gm) set('GM Code', chain.gm);
  set('Office Name', 'Head Office');
  return row;
}

const RECRUITMENT_ROWS: string[][] = [
  ['SLI Retail Sales Dashboard — Recruitment Database'],
  [''],
  [''],
  [''],
  RECRUITMENT_HEADERS,
  recruitmentRow('11', 'GM One', 'GM', { be: 'NZI', gm: '11' }),
  recruitmentRow('1101', 'UM One', 'UM', { be: 'NZI', gm: '11', um: '1101' }),
  recruitmentRow('110101', 'FA One', 'FA', { be: 'NZI', gm: '11', um: '1101' }),
  recruitmentRow('110102', 'FA Two', 'FA', { be: 'NZI', gm: '11', um: '1101' }),
];

const PAYROLL_MAP_ROWS: string[][] = [
  ['Code', 'Payroll Employee Code', 'Official Email'],
  ['110101', '2025001', 'fa.one@shantalife.com'],
  ['NZI', '2024023', 'rbm.one@shantalife.com'],
];

const RBM_ROWS: string[][] = [
  ['RBM Code', 'RBM Name', 'Payroll Employee Code', 'Official Email', 'Mobile Number'],
  ['NZI', 'RBM One', '2024023', 'rbm.one@shantalife.com', '01711111111'],
];

const OTHER_ROWS: string[][] = [
  ['Payroll Employee Code', 'Name', 'Designation', 'Department', 'Official Email', 'Mobile No.', 'Joining Date', 'Supervisor (Payroll Code)', 'LeadFlow Role', 'Agent Hub Role', 'LH Learner', 'LH Supervisor', 'LH Trainer', 'LH TD Admin', 'LH Admin'],
  ['2026001', 'Office One', 'Chief Officer', 'Finance', 'office.one@shantalife.com', '01722222222', '1-Jan-26', '', 'c_level', 'c_level', 'TRUE', 'FALSE', 'FALSE', 'FALSE', 'FALSE'],
  ['2026002', 'Office Two', 'Officer', 'Finance', 'office.two@shantalife.com', '01733333333', '2-Jan-26', '2026001', '', 'employee', 'TRUE', 'FALSE', 'FALSE', 'FALSE', 'FALSE'],
];

function fixtureReader(range: string): Promise<string[][]> {
  if (range.includes('Recruitment Database')) return Promise.resolve(RECRUITMENT_ROWS);
  if (range.includes('Payroll Code Map')) return Promise.resolve(PAYROLL_MAP_ROWS);
  if (range.includes('RBM Directory')) return Promise.resolve(RBM_ROWS);
  if (range.includes('Other Departments')) return Promise.resolve(OTHER_ROWS);
  throw new Error(`unexpected range ${range}`);
}

async function setupSchema(pool: any) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS departments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      department_code VARCHAR(100) UNIQUE,
      department_name VARCHAR(255) NOT NULL,
      is_active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS roles (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      role_code VARCHAR(100) UNIQUE,
      role_name VARCHAR(255),
      hierarchy_level INT DEFAULT 0,
      data_visibility VARCHAR(30) DEFAULT 'Own',
      is_active BOOLEAN DEFAULT TRUE,
      menu_access JSONB,
      actions JSONB,
      feature_permissions JSONB,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS teams (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      team_code VARCHAR(30) UNIQUE,
      team_name VARCHAR(150),
      department_id UUID,
      is_active BOOLEAN DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );`);
  // PRE-069 shape on purpose — migration 069 runs against this below.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id VARCHAR(30) UNIQUE NOT NULL,
      full_name VARCHAR(150) NOT NULL,
      email VARCHAR(150) UNIQUE NOT NULL,
      phone VARCHAR(30),
      password VARCHAR(255) NOT NULL DEFAULT '',
      role_id UUID,
      department_id UUID,
      team_id UUID,
      manager_id UUID,
      designation VARCHAR(100),
      joining_date DATE,
      profile_photo TEXT,
      last_login TIMESTAMP,
      is_active BOOLEAN DEFAULT TRUE,
      account_status VARCHAR(30) DEFAULT 'ACTIVE',
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      locked_until TIMESTAMP,
      password_changed_at TIMESTAMP,
      must_change_password BOOLEAN DEFAULT FALSE,
      reporting_chain JSONB DEFAULT '[]'::jsonb,
      subordinates JSONB DEFAULT '[]'::jsonb,
      idra_fa_code VARCHAR(30),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_idra_fa_code ON users (idra_fa_code)`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS hierarchies (
      user_id UUID PRIMARY KEY,
      manager_id UUID,
      level INT,
      path JSONB,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS permissions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      permission_code VARCHAR(100) UNIQUE NOT NULL,
      module_name VARCHAR(100),
      action_name VARCHAR(100),
      description TEXT
    );`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS role_permissions (
      role_id UUID NOT NULL,
      permission_id UUID NOT NULL,
      is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
      PRIMARY KEY (role_id, permission_id)
    );`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_permissions (
      user_id UUID NOT NULL,
      permission_id UUID NOT NULL,
      is_allowed BOOLEAN NOT NULL DEFAULT TRUE,
      reason TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, permission_id)
    );`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_user_id UUID,
      target_user_id UUID,
      action_code VARCHAR(100) NOT NULL,
      entity_type VARCHAR(100) NOT NULL,
      entity_id UUID,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      ip_address INET,
      user_agent TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW()
    );`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS metadata_types (
      key VARCHAR(100) PRIMARY KEY,
      label VARCHAR(255) NOT NULL,
      description TEXT,
      is_system BOOLEAN NOT NULL DEFAULT FALSE,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW()
    );`);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS options (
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
    );`);
}

describe('Directory identity (migration 069 + Phase 4)', () => {
  let pool: any;
  let app: express.Express;
  let adminUserId: string;
  let managerRoleId: string;
  let existingManagerId: string;
  let hubPrivateKey: crypto.KeyObject;
  let hubPublicPem: string;

  const adminToken = () => signToken({ id: adminUserId, employeeId: 'ADMIN', role: 'ADMIN', email: 'admin@test.com' });

  async function userByEmployeeId(employeeId: string): Promise<any | null> {
    const r: any = await pool.query(
      `SELECT u.*, r.role_code FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.employee_id = $1`,
      [employeeId],
    );
    return r.rows[0] || null;
  }

  before(async () => {
    process.env.DATABASE_URL = ['postgres', '://', 'test', ':test', '@localhost', '/test'].join('');
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.NODE_ENV = 'test';
    process.env.DIRECTORY_TEMP_PASSWORD = TEMP_PASSWORD;

    const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    hubPrivateKey = pair.privateKey;
    hubPublicPem = pair.publicKey.export({ type: 'spki', format: 'pem' }) as string;
    process.env.HUB_PUBLIC_KEY_PEM = hubPublicPem;

    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);
    await setupSchema(pool);

    // An existing database already has roles when 069 runs (069's
    // C_LEVEL insert is deliberately skipped on an empty roles
    // table so the fresh-install seed is never suppressed).
    await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility, is_active)
       VALUES ('ADMIN', 'Administrator', 1, 'Organization', TRUE)`,
    );

    // The REAL migration 069 — twice, to pin idempotency.
    await migrate069();
    await migrate069();
    _resetIdentityColumnsCacheForTest();

    const mkRole = async (code: string, name: string, level: number, vis: string) => {
      const r: any = await pool.query(
        `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility, is_active)
         VALUES ($1, $2, $3, $4, TRUE)
         ON CONFLICT (role_code) DO UPDATE SET data_visibility = EXCLUDED.data_visibility
         RETURNING id`,
        [code, name, level, vis],
      );
      return r.rows[0].id;
    };
    const adminRoleId = await mkRole('ADMIN', 'Administrator', 1, 'Organization');
    managerRoleId = await mkRole('MANAGER', 'Manager', 2, 'FullTeam');
    await mkRole('TEAM_LEAD', 'Team Lead', 3, 'DownTeam');
    await mkRole('EMPLOYEE', 'Employee', 4, 'Own');

    const dept: any = await pool.query(
      `INSERT INTO departments (department_code, department_name) VALUES ('SALES', 'Sales') RETURNING id`,
    );
    const salesDeptId = dept.rows[0].id;

    const pwHash = await bcrypt.hash('TestPass123!', 8);
    const admin: any = await pool.query(
      `INSERT INTO users (employee_id, full_name, email, password, role_id, department_id, is_active, must_change_password)
       VALUES ('ADMIN', 'Master Admin', 'admin@test.com', 'hashed', $1, $2, TRUE, FALSE) RETURNING id`,
      [adminRoleId, salesDeptId],
    );
    adminUserId = admin.rows[0].id;

    // Pre-existing user the sync must ENRICH, never duplicate/demote:
    // payroll 2025001 (= FA One's payroll id), admin-granted MANAGER.
    const existing: any = await pool.query(
      `INSERT INTO users (employee_id, full_name, email, password, role_id, department_id, is_active, must_change_password)
       VALUES ('2025001', 'FA One', 'fa.one@shantalife.com', $1, $2, $3, TRUE, FALSE) RETURNING id`,
      [pwHash, managerRoleId, salesDeptId],
    );
    existingManagerId = existing.rows[0].id;

    app = await createTestApp();
  });

  after(async () => {
    await closePool();
    _resetPoolsForTest();
    resetPGlite();
    delete process.env.DATABASE_URL;
    delete process.env.DIRECTORY_TEMP_PASSWORD;
    delete process.env.HUB_PUBLIC_KEY_PEM;
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM users WHERE employee_id NOT IN ('ADMIN', '2025001')`);
    await pool.query(`DELETE FROM directory_sync_runs`);
    await pool.query(`DELETE FROM audit_logs`);
    await pool.query(`UPDATE users SET failed_login_attempts = 0, locked_until = NULL, last_login = NULL`);
    process.env.DIRECTORY_TEMP_PASSWORD = TEMP_PASSWORD;
    process.env.HUB_PUBLIC_KEY_PEM = hubPublicPem;
    _resetIdentityColumnsCacheForTest();
  });

  /* ================================================================ */
  /* 1. Migration 069                                                 */
  /* ================================================================ */

  it('069 is registered (070 is now the tail) and excluded from legacy adoption', async () => {
    const { MIGRATION_IDS } = await import('../database/runMigrations.js');
    assert.ok(MIGRATION_IDS.includes('069_directory_identity'));
    assert.ok(MIGRATION_IDS.indexOf('069_directory_identity') > MIGRATION_IDS.indexOf('068_lead_targets'));
    assert.equal(MIGRATION_IDS[MIGRATION_IDS.length - 1], '072_identity_unification');
    const runner = read('server/database/runMigrations.ts');
    assert.ok(runner.includes('id !== "069_directory_identity"'), '069 excluded from adoption ids');
  });

  it('up() added the identity columns + unique indexes and relaxed email NOT NULL', async () => {
    const cols: any = await pool.query(
      `SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_name = 'users' AND column_name IN ('field_code','payroll_id','official_email','password_is_temp','directory_source','synced_at','email')`,
    );
    const byName = Object.fromEntries(cols.rows.map((r: any) => [r.column_name, r.is_nullable]));
    assert.equal(byName.field_code, 'YES');
    assert.equal(byName.payroll_id, 'YES');
    assert.equal(byName.official_email, 'YES');
    assert.equal(byName.password_is_temp, 'NO');
    assert.equal(byName.email, 'YES', 'email NOT NULL dropped (field rows may have none)');
    const idx: any = await pool.query(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'users' AND indexname IN ('idx_users_field_code','idx_users_payroll_id','idx_users_official_email')`,
    );
    assert.equal(idx.rows.length, 3);
  });

  it('up() created the C_LEVEL role (Organization), the sync permission and the runs table', async () => {
    const role: any = await pool.query(`SELECT role_name, hierarchy_level, data_visibility FROM roles WHERE role_code = 'C_LEVEL'`);
    assert.equal(role.rows.length, 1);
    assert.equal(role.rows[0].data_visibility, 'Organization');
    const perm: any = await pool.query(`SELECT 1 FROM permissions WHERE permission_code = 'users.directory_sync'`);
    assert.equal(perm.rows.length, 1);
    const runs: any = await pool.query(`SELECT to_regclass('directory_sync_runs') AS t`);
    assert.ok(runs.rows[0].t);
  });

  /* ================================================================ */
  /* 2. Parsers + derivation (pure)                                   */
  /* ================================================================ */

  it('parsers read the four tabs by header name (recruitment headers on row 5)', () => {
    const recruitment = parseRecruitment(RECRUITMENT_ROWS);
    assert.equal(recruitment.length, 4);
    assert.equal(recruitment[2].fieldCode, '110101');
    assert.deepEqual(recruitment[2].chainCodes, ['1101', '11', 'NZI']);
    const map = parsePayrollMap(PAYROLL_MAP_ROWS);
    assert.equal(map.get('110101')?.payrollId, '2025001');
    assert.equal(map.get('NZI')?.officialEmail, 'rbm.one@shantalife.com');
    const rbm = parseRbmDirectory(RBM_ROWS);
    assert.equal(rbm[0].rbmCode, 'NZI');
    const other = parseOtherDepartments(OTHER_ROWS);
    assert.equal(other[0].sheetRole, 'C_LEVEL');
    assert.equal(other[1].sheetRole, null);
    assert.equal(other[1].supervisorPayrollId, '2026001');
  });

  it('buildDirectoryPeople merges, links supervisors and derives roles', () => {
    const people = buildDirectoryPeople({
      recruitment: parseRecruitment(RECRUITMENT_ROWS),
      payrollMap: parsePayrollMap(PAYROLL_MAP_ROWS),
      rbm: parseRbmDirectory(RBM_ROWS),
      other: parseOtherDepartments(OTHER_ROWS),
    });
    assert.equal(people.length, 7, '4 retail + 1 RBM + 2 other-dept');
    const byName = Object.fromEntries(people.map(p => [p.fullName, p]));
    assert.equal(byName['FA One'].payrollId, '2025001', 'identity map enriches the field row');
    assert.equal(byName['FA One'].supervisorKey, '1101', 'FA reports to its UM');
    assert.equal(byName['UM One'].supervisorKey, '11', 'UM reports to its GM (own code skipped)');
    assert.equal(byName['GM One'].supervisorKey, 'NZI', 'GM reports to the RBM');
    assert.equal(byName['RBM One'].supervisorKey, null);
    assert.equal(byName['Office Two'].supervisorKey, '2026001');

    const roles = deriveDirectoryRoles(people);
    assert.equal(roles.get(byName['FA One']), 'EMPLOYEE');
    assert.equal(roles.get(byName['FA Two']), 'EMPLOYEE');
    assert.equal(roles.get(byName['UM One']), 'TEAM_LEAD');
    assert.equal(roles.get(byName['GM One']), 'TEAM_LEAD');
    assert.equal(roles.get(byName['RBM One']), 'TEAM_LEAD');
    assert.equal(roles.get(byName['Office One']), 'C_LEVEL', 'explicit sheet role wins');
    assert.equal(roles.get(byName['Office Two']), 'EMPLOYEE');
  });

  it('derivation never invents MANAGER/ADMIN/C_LEVEL', () => {
    const people = buildDirectoryPeople({
      recruitment: parseRecruitment(RECRUITMENT_ROWS),
      payrollMap: parsePayrollMap(PAYROLL_MAP_ROWS),
      rbm: parseRbmDirectory(RBM_ROWS),
      other: [],
    });
    for (const role of deriveDirectoryRoles(people).values()) {
      assert.ok(['EMPLOYEE', 'TEAM_LEAD'].includes(role), `derived role ${role} is in the derived set`);
    }
  });

  /* ================================================================ */
  /* 3. Sync (PGlite)                                                 */
  /* ================================================================ */

  it('sync creates users with temp password + forced change and links the tree', async () => {
    const report = await syncDirectory({ readRange: fixtureReader });
    assert.equal(report.status, 'completed', report.error || '');
    assert.equal(report.created, 6, 'everyone except the pre-existing 2025001');
    assert.equal(report.updated, 1);

    const fa = await userByEmployeeId('2025001');
    assert.equal(fa.field_code, '110101', 'existing user enriched with the field code');
    assert.equal(fa.role_code, 'MANAGER', 'admin-granted MANAGER is never demoted by derivation');
    assert.equal(fa.password_is_temp, false);

    const fa2 = await userByEmployeeId('110102');
    assert.ok(fa2, 'FA Two created under its field code');
    assert.equal(fa2.role_code, 'EMPLOYEE');
    assert.equal(fa2.must_change_password, true);
    assert.equal(fa2.password_is_temp, true);
    assert.equal(fa2.directory_source, 'sheet-sync');
    assert.ok(await bcrypt.compare(TEMP_PASSWORD, fa2.password), 'temp password from env, hashed');

    const um = await userByEmployeeId('1101');
    assert.equal(um.role_code, 'TEAM_LEAD');
    assert.equal(fa2.manager_id, um.id, 'FA Two reports to UM One');
    const gm = await userByEmployeeId('11');
    assert.equal(um.manager_id, gm.id);
    const rbm = await userByEmployeeId('2024023');
    assert.ok(rbm, 'RBM created under payroll id');
    assert.equal(gm.manager_id, rbm.id, 'GM reports to the RBM');
    assert.equal(rbm.role_code, 'TEAM_LEAD');

    const office1 = await userByEmployeeId('2026001');
    assert.equal(office1.role_code, 'C_LEVEL', 'sheet role applied');
    const office2 = await userByEmployeeId('2026002');
    assert.equal(office2.manager_id, office1.id);
    assert.equal(office2.role_code, 'EMPLOYEE');

    const runs: any = await pool.query(`SELECT status, created_count FROM directory_sync_runs ORDER BY started_at DESC LIMIT 1`);
    assert.equal(runs.rows[0].status, 'completed');
    assert.equal(runs.rows[0].created_count, 6);
  });

  it('re-sync is idempotent and never resets a changed credential', async () => {
    await syncDirectory({ readRange: fixtureReader });
    // FA Two signs in and sets a real password (forced-change flow).
    const ownHash = await bcrypt.hash('MyOwnPass123!', 8);
    await pool.query(
      `UPDATE users SET password = $1, must_change_password = FALSE, password_is_temp = FALSE, last_login = NOW() WHERE employee_id = '110102'`,
      [ownHash],
    );
    const second = await syncDirectory({ readRange: fixtureReader });
    assert.equal(second.created, 0, 'no duplicates on re-sync');
    const fa2 = await userByEmployeeId('110102');
    assert.equal(fa2.password, ownHash, 'credential untouched by re-sync');
    assert.equal(fa2.must_change_password, false);
    const count: any = await pool.query(`SELECT COUNT(*)::int AS c FROM users WHERE employee_id = '110102'`);
    assert.equal(count.rows[0].c, 1);
  });

  it('sync without DIRECTORY_TEMP_PASSWORD locks new accounts, then re-issues once set', async () => {
    delete process.env.DIRECTORY_TEMP_PASSWORD;
    const first = await syncDirectory({ readRange: fixtureReader });
    assert.equal(first.tempPasswordConfigured, false);
    assert.ok(first.warnings.some(w => w.includes('DIRECTORY_TEMP_PASSWORD')));
    const fa2 = await userByEmployeeId('110102');
    assert.equal(fa2.password_is_temp, true);
    assert.equal(await bcrypt.compare(TEMP_PASSWORD, fa2.password), false, 'random locked password');

    process.env.DIRECTORY_TEMP_PASSWORD = TEMP_PASSWORD;
    await syncDirectory({ readRange: fixtureReader });
    const after = await userByEmployeeId('110102');
    assert.equal(await bcrypt.compare(TEMP_PASSWORD, after.password), true, 'temp issued to never-logged-in temp account');
  });

  it('a person removed from the sheet is deactivated; ADMIN is never touched', async () => {
    await syncDirectory({ readRange: fixtureReader });
    const smaller = (range: string) => {
      if (range.includes('Recruitment Database')) {
        return Promise.resolve(RECRUITMENT_ROWS.filter(r => r[3] !== '110102'));
      }
      return fixtureReader(range);
    };
    const report = await syncDirectory({ readRange: smaller });
    assert.equal(report.deactivated, 1);
    const fa2 = await userByEmployeeId('110102');
    assert.equal(fa2.is_active, false);
    const admin = await userByEmployeeId('ADMIN');
    assert.equal(admin.is_active, true);
    assert.equal(admin.role_code, 'ADMIN');
  });

  it('POST /users/directory-sync is permission-gated and reports the run', async () => {
    const denied = await request(app)
      .post('/api/users/directory-sync')
      .set('Authorization', `Bearer ${signToken({ id: existingManagerId, employeeId: '2025001', role: 'MANAGER', email: 'fa.one@shantalife.com' })}`)
      .send({});
    assert.equal(denied.status, 403, 'MANAGER without the grant cannot sync');

    const ok = await request(app)
      .post('/api/users/directory-sync')
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({});
    // The endpoint reads the LIVE sheet via the service account —
    // unconfigured in tests, so it answers the honest 503 from the
    // sheet layer instead of pretending to sync.
    assert.ok([200, 502, 503].includes(ok.status), `sync endpoint answered ${ok.status}`);
    if (ok.status !== 200) {
      // The honest failure carries its reason (report.error on the
      // 502 path, message on the 503 path) — never a silent empty body.
      const reason = ok.body?.data?.error || ok.body?.message || '';
      assert.ok(String(reason).length > 0, JSON.stringify({ status: ok.status, body: ok.body }));
    }

    const status = await request(app)
      .get('/api/users/directory-sync/status')
      .set('Authorization', `Bearer ${adminToken()}`);
    assert.equal(status.status, 200);
    assert.ok('data' in status.body);
  });

  /* ================================================================ */
  /* 4. Any-identifier login                                          */
  /* ================================================================ */

  it('every identifier signs the same person in; unknown stays generic', async () => {
    await syncDirectory({ readRange: fixtureReader });
    // FA One (2025001) has the seeded real password TestPass123!.
    for (const identifier of ['2025001', '110101', 'fa.one@shantalife.com']) {
      const res = await request(app).post('/api/auth/login').send({ employeeId: identifier, password: 'TestPass123!' });
      assert.equal(res.status, 200, `login by ${identifier}`);
      assert.equal(res.body.user.employeeId, '2025001');
    }
    // FA Two signs in with the temp password by field code.
    const temp = await request(app).post('/api/auth/login').send({ employeeId: '110102', password: TEMP_PASSWORD });
    assert.equal(temp.status, 200);
    assert.equal(temp.body.user.mustChangePassword, true, 'forced change at first login');

    const unknown = await request(app).post('/api/auth/login').send({ employeeId: 'NOPE999', password: 'whatever1' });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.message, 'Invalid credentials');
  });

  /* ================================================================ */
  /* 5. C_LEVEL scope                                                 */
  /* ================================================================ */

  it('C_LEVEL resolves to Organization visibility with read-only default grants', async () => {
    assert.equal(await resolveDataVisibility('C_LEVEL'), 'Organization');
    const office1 = await (async () => {
      await syncDirectory({ readRange: fixtureReader });
      return userByEmployeeId('2026001');
    })();
    const visibility = await resolveVisibility(office1.id, 'C_LEVEL', office1.department_id);
    assert.equal(visibility.all, true, 'org-wide read');

    const grants = DEFAULT_GRANTS.C_LEVEL;
    assert.ok(grants.includes('leads.view') && grants.includes('reports.view'));
    for (const write of ['leads.create', 'leads.edit', 'leads.assign', 'leads.transfer', 'leads.export', 'users.create', 'users.edit', 'users.delete']) {
      assert.ok(!grants.includes(write), `C_LEVEL default grants must not widen writes (${write})`);
    }
    assert.equal(DEFAULT_VISIBILITY.C_LEVEL, 'Organization');
  });

  /* ================================================================ */
  /* 6. Hub exchange                                                  */
  /* ================================================================ */

  function hubToken(claims: Record<string, any>, issuer = 'shanta-life-agent-hub'): string {
    return jwt.sign(claims, hubPrivateKey, { algorithm: 'RS256', issuer, expiresIn: '1h' });
  }

  it('a valid Hub token exchanges into a LeadFlow hub-entry session', async () => {
    await syncDirectory({ readRange: fixtureReader });
    const res = await request(app)
      .post('/api/auth/hub-exchange')
      .send({ hubToken: hubToken({ sub: '2025001', name: 'FA One', role: 'team_lead' }), theme: 'light' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.entry, 'hub');
    assert.equal(res.body.theme, 'light');
    const claims: any = jwt.verify(res.body.token, SERVER_JWT_SECRET);
    assert.equal(claims.entry, 'hub');
    assert.equal(claims.theme, 'light');
    assert.equal(claims.employeeId, '2025001');

    // Session validation echoes entry + theme (cold-start survival).
    const session = await request(app)
      .get('/api/auth/session')
      .set('Authorization', `Bearer ${res.body.token}`);
    assert.equal(session.status, 200);
    assert.equal(session.body.data.entry, 'hub');
    assert.equal(session.body.data.theme, 'light');
  });

  it('Hub exchange fails closed: wrong issuer, tampered, unset key; unknown sub auto-provisions', async () => {
    await syncDirectory({ readRange: fixtureReader });

    const wrongIssuer = await request(app)
      .post('/api/auth/hub-exchange')
      .send({ hubToken: hubToken({ sub: '2025001' }, 'someone-else') });
    assert.equal(wrongIssuer.status, 401);

    const good = hubToken({ sub: '2025001' });
    const tampered = `${good.slice(0, -4)}AAAA`;
    const bad = await request(app).post('/api/auth/hub-exchange').send({ hubToken: tampered });
    assert.equal(bad.status, 401);

    // Identity unification (Mahadi 2026-12-09): a Hub person with
    // no LeadFlow row is auto-provisioned, not refused.
    const unknown = await request(app)
      .post('/api/auth/hub-exchange')
      .send({ hubToken: hubToken({ sub: 'GHOST001' }) });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.body.entry, 'hub');

    delete process.env.HUB_PUBLIC_KEY_PEM;
    const unconfigured = await request(app)
      .post('/api/auth/hub-exchange')
      .send({ hubToken: hubToken({ sub: '2025001' }) });
    assert.equal(unconfigured.status, 503);
    process.env.HUB_PUBLIC_KEY_PEM = hubPublicPem;
  });

  it('client Hub-entry wiring is in place (source guards)', () => {
    const hubEntry = read('src/modules/auth/services/hubEntry.ts');
    assert.ok(hubEntry.includes("entry: payload?.entry === 'hub' ? 'hub' : 'standalone'"));
    assert.ok(hubEntry.includes('isHubOwnedPath'));
    assert.ok(hubEntry.includes('dataset.theme'));

    const layout = read('src/layouts/AppLayout.tsx');
    assert.ok(layout.includes('readHubEntryClaims(token)'), 'shell reads entry claims off the session token');
    assert.ok(layout.includes('visibleNavItems(group.items, hubEntry)'), 'sidebar hides Hub-owned destinations');
    assert.ok(layout.includes('!hubEntry && ('), 'profile chip / gear hidden in Hub mode');

    const login = read('src/modules/auth/pages/Login.tsx');
    assert.ok(login.includes("const HUB_TOKEN_PARAM = 'hub_token'"), 'login page accepts the Hub hand-off');
    assert.ok(login.includes("const HUB_FRAGMENT_TOKEN_PARAM = 'hubToken'"), 'login accepts the fragment hand-off (Hub entry, Mahadi 2026-12-06)');
    assert.ok(login.includes('window.location.hash'), 'login reads the token from the URL fragment');
    assert.ok(login.includes('params.get(HUB_TOKEN_PARAM)'), 'login reads the Hub token param');
    assert.ok(login.includes('exchangeHubToken'), 'login exchanges via the server endpoint');
    assert.ok(login.includes('params.delete(HUB_TOKEN_PARAM)'), 'token stripped from the URL');
    // Hub entry goes STRAIGHT to the dashboard (Mahadi 2026-12-06):
    // the token is read synchronously on first render, the exchange
    // runs once behind a "Signing you in…" screen (never the
    // credential form), and success activates the session (which
    // navigates to '/'). Failure shows a brief notice and returns
    // to Agent Hub home (Mahadi 2026-12-10) — never a stranded form.
    assert.ok(login.includes('hubSigningIn'), 'hub arrival shows the signing-in state, not the form');
    assert.ok(login.includes('Signing you in…'), 'signing-in screen copy');
    assert.ok(login.includes('hubExchangeStarted'), 'exchange fires once (no double-mount re-exchange)');
    assert.ok(login.includes('hubError'), 'exchange failure brief notice before returning to Hub (Mahadi 2026-12-10)');

    const flow = read('src/modules/auth/services/authFlow.ts');
    assert.ok(flow.includes("'/api/auth/hub-exchange'"), 'exchange endpoint constant');
  });
});
