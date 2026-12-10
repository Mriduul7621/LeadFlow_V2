import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { execSync } from 'node:child_process';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';
import { up as migrate057 } from '../database/migrations/057_danger_zone_unlocks.js';
import { up as migrate069 } from '../database/migrations/069_directory_identity.js';
import { up as migrate072 } from '../database/migrations/072_identity_unification.js';
import { up as migrate074 } from '../database/migrations/074_password_policy.js';
import { _setHubCredentialFetchForTest } from '../services/HubCredentialService.js';
import { _resetIdentityColumnsCacheForTest } from '../routes/production/auth.routes.js';
import { JWT_SECRET as SERVER_JWT_SECRET } from '../routes/production/shared.js';

/**
 * Password policy + PIN-box removal (Mahadi, 2026-12-10):
 * regular password everywhere, default min 6 + capital + small +
 * number, admin toggles (on = must, off = optional), existing
 * 6-digit credential still signs in, policy stored in the 074
 * table, admins notified, LH rejection surfaced clearly.
 */

const repoRoot = path.resolve(process.cwd());
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const ADMIN_PW = 'AdminPass123';

describe('Password policy, no PIN (074)', () => {
  let pool: any;
  let app: express.Express;
  let adminId = '';
  let empId = '';
  let empRoleId = '';
  let rpcHandler: (fn: string, params: any) => any = () => ({ ok: false, code: 'invalid_credential' });

  const sign = (payload: Record<string, any>) => jwt.sign(payload, SERVER_JWT_SECRET, { expiresIn: '1h' });
  const adminT = () => sign({ id: adminId, employeeId: 'ADMIN', role: 'ADMIN', email: 'admin@test.com', name: 'Admin', tv: 0 });
  const empT = async () => {
    const row = await pool.query(`SELECT token_version FROM users WHERE id=$1`, [empId]);
    return sign({ id: empId, employeeId: '2025001', role: 'EMPLOYEE', email: 'fa@test.com', name: 'FA', tv: Number(row.rows[0]?.token_version) || 0 });
  };

  before(async () => {
    process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
    process.env.NODE_ENV = 'test';
    process.env.LEARNINGHUB_SUPABASE_URL = 'https://lh.example.test';
    process.env.LEARNINGHUB_SERVICE_ROLE_KEY = 'test-service-key';
    await resetPGlite();
    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);

    await pool.query(`CREATE TABLE departments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), department_code VARCHAR(100) UNIQUE, department_name VARCHAR(255) NOT NULL, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`);
    await pool.query(`CREATE TABLE roles (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), role_code VARCHAR(100) UNIQUE, role_name VARCHAR(255), hierarchy_level INT DEFAULT 0, data_visibility VARCHAR(30) DEFAULT 'Own', is_active BOOLEAN DEFAULT TRUE, menu_access JSONB, actions JSONB, feature_permissions JSONB, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`);
    await pool.query(`CREATE TABLE teams (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), team_code VARCHAR(30) UNIQUE, team_name VARCHAR(150), department_id UUID, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`);
    await pool.query(`CREATE TABLE users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id VARCHAR(30) UNIQUE NOT NULL, full_name VARCHAR(150) NOT NULL,
      email VARCHAR(150) UNIQUE, phone VARCHAR(30), password VARCHAR(255) NOT NULL DEFAULT '',
      role_id UUID, department_id UUID, team_id UUID, manager_id UUID,
      designation VARCHAR(100), joining_date DATE, profile_photo TEXT, last_login TIMESTAMP,
      is_active BOOLEAN DEFAULT TRUE, account_status VARCHAR(30) DEFAULT 'ACTIVE',
      failed_login_attempts INTEGER NOT NULL DEFAULT 0, locked_until TIMESTAMP,
      must_change_password BOOLEAN DEFAULT FALSE,
      reporting_chain JSONB DEFAULT '[]'::jsonb, subordinates JSONB DEFAULT '[]'::jsonb,
      idra_fa_code VARCHAR(30), created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`);
    await pool.query(`CREATE TABLE hierarchies (user_id UUID PRIMARY KEY, manager_id UUID, level INT, path JSONB, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`);
    await pool.query(`CREATE TABLE permissions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), permission_code VARCHAR(100) UNIQUE NOT NULL, module_name VARCHAR(100), action_name VARCHAR(100), description TEXT)`);
    await pool.query(`CREATE TABLE role_permissions (role_id UUID NOT NULL, permission_id UUID NOT NULL, is_allowed BOOLEAN NOT NULL DEFAULT TRUE, PRIMARY KEY (role_id, permission_id))`);
    await pool.query(`CREATE TABLE user_permissions (user_id UUID NOT NULL, permission_id UUID NOT NULL, is_allowed BOOLEAN NOT NULL DEFAULT TRUE, reason TEXT, created_at TIMESTAMP NOT NULL DEFAULT NOW(), updated_at TIMESTAMP NOT NULL DEFAULT NOW(), PRIMARY KEY (user_id, permission_id))`);
    await pool.query(`CREATE TABLE audit_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), actor_user_id UUID, target_user_id UUID, action_code VARCHAR(100) NOT NULL, entity_type VARCHAR(100) NOT NULL, entity_id UUID, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, ip_address INET, user_agent TEXT, created_at TIMESTAMP NOT NULL DEFAULT NOW())`);
    await pool.query(`CREATE TABLE metadata_types (key VARCHAR(100) PRIMARY KEY, label VARCHAR(255) NOT NULL, description TEXT, is_system BOOLEAN NOT NULL DEFAULT FALSE, sort_order INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMP DEFAULT NOW())`);
    await pool.query(`CREATE TABLE options (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), field_key VARCHAR(100) NOT NULL, option_value VARCHAR(255) NOT NULL, option_label VARCHAR(255), sort_order INT DEFAULT 0, is_default BOOLEAN DEFAULT FALSE, is_active BOOLEAN DEFAULT TRUE, meta JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW(), UNIQUE(field_key, option_value))`);
    await pool.query(`CREATE TABLE notifications (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID, recipient_key VARCHAR(100),
      title VARCHAR(255), message TEXT, lead_code VARCHAR(50), reference_id UUID, reference_type VARCHAR(100),
      event_type VARCHAR(100), idempotency_key VARCHAR(255), is_read BOOLEAN DEFAULT FALSE,
      type VARCHAR(50) DEFAULT 'info', created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW())`);
    await pool.query(`CREATE UNIQUE INDEX notifications_idem_idx ON notifications (idempotency_key) WHERE idempotency_key IS NOT NULL`);

    await migrate057();
    await migrate069();
    await migrate072();
    await migrate074();
    await migrate074(); // idempotent
    _resetIdentityColumnsCacheForTest();

    const adminRole = await pool.query(`INSERT INTO roles (role_code, role_name, hierarchy_level) VALUES ('ADMIN','Administrator',1) RETURNING id`);
    const empRole = await pool.query(`INSERT INTO roles (role_code, role_name, hierarchy_level) VALUES ('EMPLOYEE','Employee',4) RETURNING id`);
    empRoleId = empRole.rows[0].id;
    const admin = await pool.query(
      `INSERT INTO users (employee_id, full_name, email, password, role_id) VALUES ('ADMIN','Admin','admin@test.com',$1,$2) RETURNING id`,
      [await bcrypt.hash(ADMIN_PW, 10), adminRole.rows[0].id]
    );
    adminId = admin.rows[0].id;
    // Existing user whose credential is a legacy 6-digit PIN.
    const emp = await pool.query(
      `INSERT INTO users (employee_id, full_name, email, phone, password, role_id, designation)
       VALUES ('2025001','FA One','fa@test.com','01700000000',$1,$2,'FA') RETURNING id`,
      [await bcrypt.hash('123456', 10), empRoleId]
    );
    empId = emp.rows[0].id;

    _setHubCredentialFetchForTest((async (url: string, init: any) => {
      const fn = String(url).split('/rpc/')[1];
      const body = rpcHandler(fn, JSON.parse(init.body));
      if (body === 'TRANSPORT_FAIL') throw new Error('network down');
      return { ok: true, status: 200, json: async () => body };
    }) as any);

    const appMod = await import('../routes/production.routes.js');
    app = express();
    app.use(express.json());
    app.use('/api', appMod.default);
  });

  after(async () => {
    _setHubCredentialFetchForTest(null);
    delete process.env.LEARNINGHUB_SUPABASE_URL;
    delete process.env.LEARNINGHUB_SERVICE_ROLE_KEY;
    _resetPoolsForTest();
    await closePool();
  });

  it('migration 074: singleton seed = min 6 + all toggles on, RLS enabled', async () => {
    const row = await pool.query(`SELECT * FROM password_policy WHERE id=1`);
    assert.equal(row.rows.length, 1);
    assert.equal(row.rows[0].min_length, 6);
    assert.equal(row.rows[0].require_uppercase, true);
    assert.equal(row.rows[0].require_lowercase, true);
    assert.equal(row.rows[0].require_number, true);
    const rls = await pool.query(`SELECT relrowsecurity FROM pg_class WHERE relname='password_policy'`);
    assert.equal(rls.rows[0].relrowsecurity, true);
  });

  it('public policy endpoint serves the live rules', async () => {
    const res = await request(app).get('/api/auth/password-policy');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.data, { minLength: 6, requireUppercase: true, requireLowercase: true, requireNumber: true });
  });

  it('existing 6-digit credential still signs in as a password (no lockout)', async () => {
    rpcHandler = () => ({ ok: false, code: 'invalid_credential' });
    const res = await request(app).post('/api/auth/login').send({ employeeId: '2025001', password: '123456' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.token);
  });

  it('default policy: each unmet rule named EN+BN on change-password', async () => {
    const cases: Array<[string, RegExp, string]> = [
      ['Ab1', /at least 6 characters/, 'minLength'],
      ['abcdef1', /capital letter/, 'uppercase'],
      ['ABCDEF1', /small letter/, 'lowercase'],
      ['Abcdef', /one number/, 'number'],
      ['654321', /capital letter/, 'uppercase'], // a new 6-digit-only password is refused
    ];
    for (const [pw, pattern, failure] of cases) {
      const res = await request(app).post('/api/auth/change-password')
        .set('Authorization', `Bearer ${await empT()}`)
        .send({ userId: empId, currentPassword: '123456', newPassword: pw });
      assert.equal(res.status, 400, `${pw}: ${JSON.stringify(res.body)}`);
      assert.match(res.body.message, pattern);
      assert.match(res.body.message, /পাসওয়ার্ডে থাকতে হবে/);
      assert.ok(res.body.failures.includes(failure), `${pw} failures ${res.body.failures}`);
      assert.doesNotMatch(res.body.message, /PIN/);
    }
  });

  it('compliant change works; sign-in with the new password works', async () => {
    rpcHandler = () => 'TRANSPORT_FAIL'; // LH unavailable -> flagged local fallback
    const res = await request(app).post('/api/auth/change-password')
      .set('Authorization', `Bearer ${await empT()}`)
      .send({ userId: empId, currentPassword: '123456', newPassword: 'Abcde1' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const login = await request(app).post('/api/auth/login').send({ employeeId: '2025001', password: 'Abcde1' });
    assert.equal(login.status, 200, JSON.stringify(login.body));
  });

  it('forced change + forgot enforce the policy', async () => {
    await pool.query(`UPDATE users SET must_change_password=TRUE WHERE id=$1`, [empId]);
    const forced = await request(app).post('/api/auth/change-required-password')
      .set('Authorization', `Bearer ${await empT()}`)
      .send({ currentPassword: 'Abcde1', newPassword: 'onlylower1' });
    assert.equal(forced.status, 400, JSON.stringify(forced.body));
    assert.match(forced.body.message, /capital letter/);
    const forcedOk = await request(app).post('/api/auth/change-required-password')
      .set('Authorization', `Bearer ${await empT()}`)
      .send({ currentPassword: 'Abcde1', newPassword: 'NewPass1' });
    assert.equal(forcedOk.status, 200, JSON.stringify(forcedOk.body));

    const forgotWeak = await request(app).post('/api/auth/forgot-password')
      .send({ identifier: '2025001', dob: '01/01/1990', newPassword: '123456' });
    assert.equal(forgotWeak.status, 400, JSON.stringify(forgotWeak.body));
    assert.match(forgotWeak.body.message, /capital letter/);
    assert.doesNotMatch(forgotWeak.body.message, /PIN/);
  });

  it('LH policy rejection is surfaced clearly, never bypassed', async () => {
    rpcHandler = (fn) => fn === 'hub_service_credential_forgot'
      ? { ok: false, code: 'weak_password' }
      : { ok: false, code: 'invalid_credential' };
    const res = await request(app).post('/api/auth/forgot-password')
      .send({ identifier: '2025001', dob: '01/01/1990', newPassword: 'Abcde1' });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.match(res.body.message, /shared sign-in service rejected/);
    assert.match(res.body.message, /শেয়ার্ড সাইন-ইন/);
    assert.doesNotMatch(res.body.message, /PIN/);
  });

  it('admin reset temp must satisfy policy and is flagged must-change', async () => {
    const weak = await request(app).post(`/api/users/${empId}/reset-password`)
      .set('Authorization', `Bearer ${adminT()}`).send({ password: '123456' });
    assert.equal(weak.status, 400, JSON.stringify(weak.body));
    assert.match(weak.body.message, /capital letter/);
    const ok = await request(app).post(`/api/users/${empId}/reset-password`)
      .set('Authorization', `Bearer ${adminT()}`).send({ password: 'TempPass1' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const row = await pool.query(`SELECT must_change_password FROM users WHERE id=$1`, [empId]);
    assert.equal(row.rows[0].must_change_password, true);
  });

  it('non-admin cannot read/write the admin policy editor (403)', async () => {
    const get = await request(app).get('/api/danger-zone/security-policy')
      .set('Authorization', `Bearer ${await empT()}`);
    assert.equal(get.status, 403, JSON.stringify(get.body));
    const put = await request(app).put('/api/danger-zone/security-policy')
      .set('Authorization', `Bearer ${await empT()}`)
      .send({ passwordMinLength: 6, lockoutEnabled: true, lockoutThreshold: 10, lockoutMinutes: 30, tokenLifetimeDays: 7, authRateLimitAttempts: 20 });
    assert.equal(put.status, 403, JSON.stringify(put.body));
  });

  it('admin toggle off makes the rule optional, stored in 074 table, admins notified, audit logged', async () => {
    const unlock = await request(app).post('/api/danger-zone/unlock')
      .set('Authorization', `Bearer ${adminT()}`).send({ password: ADMIN_PW });
    assert.equal(unlock.status, 200, JSON.stringify(unlock.body));
    const put = await request(app).put('/api/danger-zone/security-policy')
      .set('Authorization', `Bearer ${adminT()}`)
      .send({
        passwordMinLength: 8,
        passwordRequireUppercase: false,
        passwordRequireLowercase: true,
        passwordRequireNumber: false,
        lockoutEnabled: true, lockoutThreshold: 10, lockoutMinutes: 30,
        tokenLifetimeDays: 7, authRateLimitAttempts: 20,
      });
    assert.equal(put.status, 200, JSON.stringify(put.body));

    const table = await pool.query(`SELECT * FROM password_policy WHERE id=1`);
    assert.equal(table.rows[0].min_length, 8);
    assert.equal(table.rows[0].require_uppercase, false);
    assert.equal(table.rows[0].require_number, false);

    const pub = await request(app).get('/api/auth/password-policy');
    assert.deepEqual(pub.body.data, { minLength: 8, requireUppercase: false, requireLowercase: true, requireNumber: false });

    // Enforcement follows immediately: 8 small letters now pass,
    // 7 fail on length alone.
    rpcHandler = () => 'TRANSPORT_FAIL';
    const short = await request(app).post('/api/auth/change-password')
      .set('Authorization', `Bearer ${await empT()}`)
      .send({ userId: empId, currentPassword: 'TempPass1', newPassword: 'abcdefg' });
    assert.equal(short.status, 400, JSON.stringify(short.body));
    assert.deepEqual(short.body.failures, ['minLength']);
    const ok = await request(app).post('/api/auth/change-password')
      .set('Authorization', `Bearer ${await empT()}`)
      .send({ userId: empId, currentPassword: 'TempPass1', newPassword: 'abcdefgh' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));

    const notes = await pool.query(
      `SELECT * FROM notifications WHERE event_type='password-policy-updated' AND recipient_key='ADMIN'`);
    assert.equal(notes.rows.length, 1);
    assert.match(notes.rows[0].message, /Minimum 8 characters/);
    const audit = await pool.query(
      `SELECT metadata FROM audit_logs WHERE action_code='danger_zone.security_policy.update' ORDER BY created_at DESC LIMIT 1`);
    assert.equal(audit.rows[0].metadata.newValue.passwordRequireUppercase, false);
    assert.equal(audit.rows[0].metadata.oldValue.passwordRequireUppercase, true);

    // Restore defaults for any later suite sharing this process state.
    const restore = await request(app).put('/api/danger-zone/security-policy')
      .set('Authorization', `Bearer ${adminT()}`)
      .send({
        passwordMinLength: 6, passwordRequireUppercase: true,
        passwordRequireLowercase: true, passwordRequireNumber: true,
        lockoutEnabled: true, lockoutThreshold: 10, lockoutMinutes: 30,
        tokenLifetimeDays: 7, authRateLimitAttempts: 20,
      });
    assert.equal(restore.status, 200, JSON.stringify(restore.body));
  });

  it('generated temporary passwords always satisfy the policy', async () => {
    const { generateTempPassword, validatePasswordPolicy } = await import('../routes/userBulkImport.js');
    for (let i = 0; i < 50; i++) {
      const pw = generateTempPassword(10, { minLength: 12, requireUppercase: true, requireLowercase: true, requireNumber: true });
      assert.equal(pw.length, 12);
      assert.equal(validatePasswordPolicy(pw, { minLength: 12, requireUppercase: true, requireLowercase: true, requireNumber: true }), null);
    }
    assert.match(validatePasswordPolicy('123456', { minLength: 6, requireUppercase: true, requireLowercase: true, requireNumber: true }) || '', /capital/);
  });

  it('source scan: no PIN box / PIN wording in credential UI, eye field everywhere', () => {
    const uiFiles = [
      'src/modules/auth/pages/Login.tsx',
      'src/modules/auth/pages/ForgotPassword.tsx',
      'src/layouts/AppLayout.tsx',
      'src/modules/settings/pages/ProfileSettings.tsx',
      'src/modules/settings/pages/Settings.tsx',
      'src/modules/settings/components/DangerZoneSecurityPolicy.tsx',
      'src/modules/sage/sageEngine.ts',
      'src/modules/sage/knowledge/leadflow-kb.md',
    ];
    for (const f of uiFiles) {
      const src = read(f);
      assert.doesNotMatch(src, /6-digit PIN|PIN box|password\/PIN|Forgot PIN/, f);
      assert.doesNotMatch(src, /\\d\{6\}/, `${f} must not special-case a 6-digit credential`);
    }
    for (const f of uiFiles.slice(0, 5)) {
      assert.match(read(f), /PasswordField/, `${f} uses the eye password field`);
    }
    // No raw password inputs left outside the shared component.
    const hits = execSync(`grep -rn 'type="password"' src --include='*.tsx' || true`, { cwd: repoRoot, encoding: 'utf8' })
      .split('\n').filter(Boolean)
      .filter(line => !line.includes('PasswordField.tsx'));
    assert.deepEqual(hits, []);
    // Admin policy UI: toggles + embedded hiding (Settings is Hub-owned).
    const dz = read('src/modules/settings/components/DangerZoneSecurityPolicy.tsx');
    assert.match(dz, /Must include a capital letter/);
    assert.match(dz, /Must include a small letter/);
    assert.match(dz, /Must include a number/);
    const hubEntry = read('src/modules/auth/services/hubEntry.ts');
    assert.match(hubEntry, /p === '\/settings'/);
    // Login never policy-blocks sign-in (the setup form does).
    const loginSrc = read('src/modules/auth/pages/Login.tsx');
    const onSubmit = loginSrc.slice(loginSrc.indexOf('const onSubmit'));
    assert.doesNotMatch(onSubmit, /checkPasswordAgainstPolicy/);
  });
});
