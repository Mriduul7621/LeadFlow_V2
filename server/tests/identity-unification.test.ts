import { describe, it, before, after } from 'node:test';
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
import { up as migrate072 } from '../database/migrations/072_identity_unification.js';
import { _setHubCredentialFetchForTest, normalizeHubIdentifier } from '../services/HubCredentialService.js';
import { _resetIdentitySchemaCacheForTest, deriveHubLeadflowRole } from '../services/HubAccessService.js';
import { _resetIdentityColumnsCacheForTest } from '../routes/production/auth.routes.js';
import { JWT_SECRET as SERVER_JWT_SECRET, hasPermissionCode } from '../routes/production/shared.js';
import { resolveEffectivePermissions } from '../utils/effectiveAccess.js';
import { buildPermissionSheet } from '../../src/modules/shared/utils/permissionSheet.js';

/**
 * Identity unification (072, Mahadi 2026-12-09): one password
 * everywhere via the LH credential RPCs (mocked at the fetch
 * seam), Hub default FLOOR access, token_version session
 * revocation, forgot inside LeadFlow, provisioning both ways,
 * email case-insensitive. SQL 0127 is mocked — these tests pin
 * LeadFlow's side of the contract.
 */
const repoRoot = path.resolve(process.cwd());
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const identity = (over: Record<string, any> = {}) => ({
  employee_id: '110101',
  payroll_employee_id: '2025001',
  official_email: 'fa.one@shantalife.com',
  name: 'FA One',
  mobile: '01700000000',
  designation: 'FA',
  org_rank: 9,
  tier_rank: 6,
  supervisor_id: '1101',
  is_active: true,
  is_stub: false,
  leadflow_role: null,
  agent_hub_role: null,
  has_subordinates: false,
  roles: ['learner'],
  credential_updated_at: '2026-12-09T00:00:00.000Z',
  ...over,
});

describe('Identity unification (072)', () => {
  let pool: any;
  let app: express.Express;
  let adminId = '';
  let faId = '';
  let employeeRoleId = '';
  let rpcCalls: Array<{ fn: string; params: any }> = [];
  let rpcHandler: (fn: string, params: any) => any = () => ({ ok: false, code: 'invalid_credential' });

  const sign = (payload: Record<string, any>) => jwt.sign(payload, SERVER_JWT_SECRET, { expiresIn: '1h' });
  const adminT = () => sign({ id: adminId, employeeId: 'ADMIN', role: 'ADMIN', email: 'admin@test.com', name: 'Admin', tv: 0 });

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

    await migrate069();
    await migrate072();
    await migrate072(); // idempotent
    _resetIdentityColumnsCacheForTest();
    _resetIdentitySchemaCacheForTest();

    const adminRole = await pool.query(`INSERT INTO roles (role_code, role_name, hierarchy_level) VALUES ('ADMIN','Administrator',1) RETURNING id`);
    const empRole = await pool.query(`INSERT INTO roles (role_code, role_name, hierarchy_level) VALUES ('EMPLOYEE','Employee',4) RETURNING id`);
    employeeRoleId = empRole.rows[0].id;
    const admin = await pool.query(
      `INSERT INTO users (employee_id, full_name, email, password, role_id) VALUES ('ADMIN','Admin','admin@test.com',$1,$2) RETURNING id`,
      [await bcrypt.hash('AdminPass123', 10), adminRole.rows[0].id]
    );
    adminId = admin.rows[0].id;
    const fa = await pool.query(
      `INSERT INTO users (employee_id, full_name, email, phone, password, role_id, designation, field_code, payroll_id, official_email)
       VALUES ('2025001','FA One','fa.one@shantalife.com','01700000000',$1,$2,'FA','110101','2025001','fa.one@shantalife.com') RETURNING id`,
      [await bcrypt.hash('LocalOnly123', 10), employeeRoleId]
    );
    faId = fa.rows[0].id;
    await pool.query(`INSERT INTO permissions (permission_code, module_name, action_name) VALUES ('leads.view','leads','view'),('users.create','users','create') ON CONFLICT DO NOTHING`);

    _setHubCredentialFetchForTest((async (url: string, init: any) => {
      const fn = String(url).split('/rpc/')[1];
      const params = JSON.parse(init.body);
      rpcCalls.push({ fn, params });
      const body = rpcHandler(fn, params);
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

  it('migration 072: columns + floor table + RLS', async () => {
    const cols = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name='users'
        AND column_name IN ('token_version','credential_source','credential_updated_at')`
    );
    assert.equal(cols.rows.length, 3);
    const rls = await pool.query(`SELECT relrowsecurity FROM pg_class WHERE relname='hub_access_defaults'`);
    assert.equal(rls.rows[0].relrowsecurity, true);
  });

  it('identifier normalization: email lower, code exact', () => {
    assert.equal(normalizeHubIdentifier('  Tarafder.Fahim@ShantaLife.com '), 'tarafder.fahim@shantalife.com');
    assert.equal(normalizeHubIdentifier(' NZI '), 'NZI');
    assert.equal(deriveHubLeadflowRole({ designation: 'GM' }), 'MANAGER');
    assert.equal(deriveHubLeadflowRole({ hubRole: 'team_lead' }), 'TEAM_LEAD');
    assert.equal(deriveHubLeadflowRole({ roles: ['learner'] }), 'EMPLOYEE');
  });

  it('unified login: LH credential opens LeadFlow, floor + classification stored', async () => {
    rpcHandler = (fn) => fn === 'hub_service_credential_verify'
      ? { ok: true, track: 'pin', must_change_credential: false, set_track: null, identity: identity() }
      : { ok: false, code: 'invalid_credential' };
    const res = await request(app).post('/api/auth/login')
      .send({ employeeId: 'FA.ONE@SHANTALIFE.COM', password: '123456' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const verifyCall = rpcCalls.find(c => c.fn === 'hub_service_credential_verify');
    assert.equal(verifyCall.params.p_identifier, 'fa.one@shantalife.com', 'email lowercased to RPC');
    const row = await pool.query(`SELECT credential_source FROM users WHERE id=$1`, [faId]);
    assert.equal(row.rows[0].credential_source, 'unified');
    const floor = await pool.query(`SELECT grant_codes, is_active FROM hub_access_defaults WHERE user_id=$1`, [faId]);
    assert.equal(floor.rows.length, 1);
    assert.ok(floor.rows[0].grant_codes.includes('leads.view'));
    const claims = jwt.decode(res.body.token) as any;
    assert.equal(claims.tv, 0);
  });

  it('unified invalid is authoritative: local password does NOT bypass', async () => {
    rpcHandler = () => ({ ok: false, code: 'invalid_credential' });
    const res = await request(app).post('/api/auth/login')
      .send({ employeeId: '110101', password: 'LocalOnly123' });
    assert.equal(res.status, 401);
  });

  it('shared lockout: LH locked answers 423', async () => {
    rpcHandler = () => ({ ok: false, code: 'locked', locked_until: new Date(Date.now() + 900000).toISOString() });
    const res = await request(app).post('/api/auth/login')
      .send({ employeeId: '110101', password: '123456' });
    assert.equal(res.status, 423);
    assert.equal(res.body.error, 'account_locked');
  });

  it('RPC unavailable: flagged local fallback, nobody locked out', async () => {
    // Local account (not yet unified) + transport failure.
    await pool.query(
      `INSERT INTO users (employee_id, full_name, email, password, role_id, designation)
       VALUES ('LOCAL1','Local One','local1@test.com',$1,$2,'FA') ON CONFLICT (employee_id) DO NOTHING`,
      [await bcrypt.hash('LocalPass123', 10), employeeRoleId]
    );
    rpcHandler = () => 'TRANSPORT_FAIL';
    const res = await request(app).post('/api/auth/login')
      .send({ employeeId: 'LOCAL1', password: 'LocalPass123' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  });

  it('created in another app: unknown local user auto-provisions on unified login', async () => {
    rpcHandler = (fn) => fn === 'hub_service_credential_verify'
      ? { ok: true, track: 'password', must_change_credential: false, set_track: null,
          identity: identity({ employee_id: '220202', payroll_employee_id: '2026002', official_email: 'new.one@shantalife.com', name: 'New One', designation: 'UM', has_subordinates: true, roles: ['learner', 'supervisor'] }) }
      : { ok: false, code: 'invalid_credential' };
    const res = await request(app).post('/api/auth/login')
      .send({ employeeId: '220202', password: 'Whatever123' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const row = await pool.query(`SELECT employee_id, credential_source FROM users WHERE employee_id='2026002'`);
    assert.equal(row.rows.length, 1);
    assert.equal(row.rows[0].credential_source, 'unified');
  });

  it('Hub floor cannot be denied below: override deny + floor allow = allow', async () => {
    const perm = await pool.query(`SELECT id FROM permissions WHERE permission_code='leads.view'`);
    await pool.query(
      `INSERT INTO user_permissions (user_id, permission_id, is_allowed, reason) VALUES ($1,$2,FALSE,'test deny')
       ON CONFLICT (user_id, permission_id) DO UPDATE SET is_allowed=FALSE`,
      [faId, perm.rows[0].id]
    );
    const caller = { id: faId, employee_id: '2025001', email: '', role_id: employeeRoleId, role_code: 'EMPLOYEE', department_id: null } as any;
    assert.equal(await hasPermissionCode(caller, 'leads.view'), true, 'floor wins over local deny');
    assert.equal(await hasPermissionCode(caller, 'users.create'), false, 'no floor, no grant = deny');

    const screen = await request(app).get(`/api/users/${faId}/effective-access`)
      .set('Authorization', `Bearer ${adminT()}`);
    assert.equal(screen.status, 200, JSON.stringify(screen.body));
    const row = screen.body.data.permissions.find((p: any) => p.code === 'leads.view');
    assert.equal(row.allowed, true);
    assert.equal(row.source, 'hub-default');
    assert.equal(row.denyBelowFloor, true);

    // Pure mirrors agree.
    const resolved = resolveEffectivePermissions([
      { permission_code: 'leads.view', is_allowed: false, has_role_grant: true, user_override: false, hub_allowed: true },
    ]);
    assert.equal(resolved.permissions[0].allowed, true);
    assert.equal(resolved.permissions[0].source, 'hub-default');
    assert.deepEqual(resolved.deniedBelowFloor, ['leads.view']);
    assert.equal(buildPermissionSheet([{ permission_code: 'leads.view', is_allowed: false, user_override: false, hub_allowed: true }])['leads.view'], true);
  });

  it('change-password delegates, bumps token_version, old session dies', async () => {
    rpcHandler = (fn) => fn === 'hub_service_credential_change'
      ? { ok: true, track: 'pin', sessions_revoked: true, credential_updated_at: '2026-12-09T01:00:00.000Z', identity: identity({ credential_updated_at: '2026-12-09T01:00:00.000Z' }) }
      : { ok: false, code: 'invalid_credential' };
    const before = await pool.query(`SELECT token_version FROM users WHERE id=$1`, [faId]);
    const oldToken = sign({ id: faId, employeeId: '2025001', role: 'EMPLOYEE', email: 'fa.one@shantalife.com', name: 'FA One', tv: before.rows[0].token_version });
    const res = await request(app).post('/api/auth/change-password')
      .set('Authorization', `Bearer ${oldToken}`)
      .send({ userId: faId, currentPassword: '123456', newPassword: 'NewPass1' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.token, 'fresh token returned for this session');
    const afterRow = await pool.query(`SELECT token_version FROM users WHERE id=$1`, [faId]);
    assert.equal(afterRow.rows[0].token_version, before.rows[0].token_version + 1);
    const stale = await request(app).get('/api/auth/session').set('Authorization', `Bearer ${oldToken}`);
    assert.equal(stale.status, 401, 'older session revoked');
    const fresh = await request(app).get('/api/auth/session').set('Authorization', `Bearer ${res.body.token}`);
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  });

  it('forgot: generic failure, dd/mm/yyyy success revokes sessions', async () => {
    rpcHandler = (fn, params) => {
      if (fn !== 'hub_service_credential_forgot') return { ok: false, code: 'invalid_credential' };
      assert.equal(params.p_dob, '1995-03-04', 'dd/mm/yyyy converted to ISO for RPC');
      return params.p_identifier === '110101'
        ? { ok: true, track: 'pin', sessions_revoked: true, credential_updated_at: '2026-12-09T02:00:00.000Z', identity: identity() }
        : { ok: false, code: 'reset_failed' };
    };
    const bad = await request(app).post('/api/auth/forgot-password')
      .send({ identifier: 'NOPE99', dob: '04/03/1995', newPassword: 'NewPass1' });
    assert.equal(bad.status, 400);
    assert.match(bad.body.message, /could not reset/);
    const before = await pool.query(`SELECT token_version FROM users WHERE id=$1`, [faId]);
    const ok = await request(app).post('/api/auth/forgot-password')
      .send({ identifier: '110101', dob: '04/03/1995', newPassword: 'NewPass1' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const afterRow = await pool.query(`SELECT token_version FROM users WHERE id=$1`, [faId]);
    assert.equal(afterRow.rows[0].token_version, before.rows[0].token_version + 1);
  });

  it('hub-exchange auto-provisions an unknown Hub person instead of 401', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    process.env.HUB_PUBLIC_KEY_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const hubToken = jwt.sign(
      { sub: '330303', name: 'Hub New', role: 'team_lead' },
      privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      { algorithm: 'RS256', issuer: 'shanta-life-agent-hub', expiresIn: '5m' }
    );
    rpcHandler = () => ({ ok: true, created: true, linked: false, temp_credential: 'exists', warnings: [], identity: identity({ employee_id: '330303' }) });
    const res = await request(app).post('/api/auth/hub-exchange').send({ hubToken, theme: 'light' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.entry, 'hub');
    const row = await pool.query(`SELECT id FROM users WHERE employee_id='330303'`);
    assert.equal(row.rows.length, 1);
    const floor = await pool.query(`SELECT grant_codes FROM hub_access_defaults WHERE user_id=$1`, [row.rows[0].id]);
    assert.ok(floor.rows[0].grant_codes.includes('leads.assign'), 'team_lead floor bundle');
    delete process.env.HUB_PUBLIC_KEY_PEM;
  });

  it('LeadFlow create provisions the shared identity', async () => {
    rpcCalls = [];
    rpcHandler = (fn) => fn === 'hub_service_provision_identity'
      ? { ok: true, created: true, linked: false, temp_credential: 'created', warnings: [], identity: identity() }
      : { ok: false, code: 'invalid_credential' };
    const res = await request(app).post('/api/users')
      .set('Authorization', `Bearer ${adminT()}`)
      .send({
        employeeId: 'EMP900', fullName: 'Created Here', email: 'created@test.com',
        phone: '01799999999', role: 'EMPLOYEE', designation: 'FA',
        password: 'TempPass123', mustChangePassword: true, managerId: 'ADMIN',
      });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const call = rpcCalls.find(c => c.fn === 'hub_service_provision_identity');
    assert.ok(call, 'provision RPC called on create');
    assert.equal(call.params.p_person.employee_id, 'EMP900');
    assert.equal(call.params.p_person.mobile, '01799999999');
  });

  it('client guards: forgot page/route/link, hub failure notice, email normalize', () => {
    const login = read('src/modules/auth/pages/Login.tsx');
    assert.ok(login.includes('Forgot password?'));
    assert.ok(login.includes('Hub sign-in failed.'));
    assert.ok(login.includes("rawId.includes('@') ? rawId.toLowerCase()"));
    const forgot = read('src/modules/auth/pages/ForgotPassword.tsx');
    assert.ok(forgot.includes('/api/auth/forgot-password'));
    assert.ok(forgot.includes('dd/mm/yyyy'));
    const appTsx = read('src/App.tsx');
    assert.ok(appTsx.includes("path: '/login/forgot'"));
    const middleware = read('server/middleware.ts');
    assert.ok(middleware.includes("'/api/auth/forgot-password'"), 'forgot is auth-rate-limited');
  });
});
