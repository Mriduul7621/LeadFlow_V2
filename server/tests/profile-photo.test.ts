import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';
import { JWT_SECRET as SERVER_JWT_SECRET } from '../routes/production/shared.js';
import { _setProfilePhotoFetchForTest, lhAvatarPublicUrl } from '../routes/production/auth.routes.js';

/**
 * Unified profile photo (Mahadi, 2026-12-06)
 * ------------------------------------------------------------------
 * ONE photo across all apps: LH Supabase Storage bucket `avatars`,
 * path `<employee_id>/avatar.jpg`.
 *
 *   1. POST /api/auth/profile-photo requires auth, validates type
 *      (jpeg/png/webp) and size (≤2MB), uploads server-side with
 *      the LH service key (env LEARNINGHUB_SUPABASE_URL +
 *      LEARNINGHUB_SERVICE_ROLE_KEY, x-upsert) and points
 *      users.profile_photo at the public URL.
 *   2. Unconfigured env → honest 503 `lh_storage_unconfigured`
 *      (the client then keeps the legacy local-only avatar).
 *   3. Storage refusal → 502, nothing written locally.
 *   4. DELETE removes the object (best-effort) and clears
 *      profile_photo.
 *   5. Client source guards: UserAvatar (resolveAvatarUrl + initials
 *      fallback) is wired into AppLayout, Settings and the boards.
 */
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
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      employee_id VARCHAR(30) UNIQUE NOT NULL,
      full_name VARCHAR(150) NOT NULL,
      email VARCHAR(150) UNIQUE,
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
      field_code VARCHAR(30),
      payroll_id VARCHAR(30),
      official_email VARCHAR(150),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );`);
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

const TINY_JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]).toString('base64');

describe('Unified profile photo (LH Storage <employee_id>/avatar.jpg)', () => {
  let pool: any;
  let app: express.Express;
  let userId: string;
  const calls: Array<{ url: string; init: any }> = [];

  const token = () => signToken({ id: userId, employeeId: '2025019', role: 'EMPLOYEE', email: 'photo@test.com' });

  before(async () => {
    process.env.DATABASE_URL = ['postgres', '://', 'test', ':test', '@localhost', '/test'].join('');
    process.env.NODE_ENV = 'test';

    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);
    await setupSchema(pool);

    const role: any = await pool.query(
      `INSERT INTO roles (role_code, role_name, hierarchy_level, data_visibility, is_active)
       VALUES ('EMPLOYEE', 'Employee', 4, 'Own', TRUE) RETURNING id`,
    );
    const user: any = await pool.query(
      `INSERT INTO users (employee_id, full_name, email, password, role_id, is_active, must_change_password)
       VALUES ('2025019', 'Photo User', 'photo@test.com', 'hashed', $1, TRUE, FALSE) RETURNING id`,
      [role.rows[0].id],
    );
    userId = user.rows[0].id;

    app = await createTestApp();
  });

  after(async () => {
    _setProfilePhotoFetchForTest(null);
    await closePool();
    _resetPoolsForTest();
    resetPGlite();
    delete process.env.DATABASE_URL;
    delete process.env.LEARNINGHUB_SUPABASE_URL;
    delete process.env.LEARNINGHUB_SERVICE_ROLE_KEY;
  });

  beforeEach(async () => {
    calls.length = 0;
    delete process.env.LEARNINGHUB_SUPABASE_URL;
    delete process.env.LEARNINGHUB_SERVICE_ROLE_KEY;
    _setProfilePhotoFetchForTest(null);
    await pool.query(`UPDATE users SET profile_photo = NULL WHERE id = $1`, [userId]);
  });

  function configureStorage(status = 200) {
    process.env.LEARNINGHUB_SUPABASE_URL = 'https://lh-test.supabase.co';
    process.env.LEARNINGHUB_SERVICE_ROLE_KEY = 'test-service-key';
    _setProfilePhotoFetchForTest((async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return new Response('{}', { status });
    }) as any);
  }

  it('requires auth', async () => {
    const res = await request(app)
      .post('/api/auth/profile-photo')
      .send({ imageBase64: TINY_JPEG_BASE64, contentType: 'image/jpeg' });
    assert.equal(res.status, 401);
  });

  it('validates image type and emptiness', async () => {
    const badType = await request(app)
      .post('/api/auth/profile-photo')
      .set('Authorization', `Bearer ${token()}`)
      .send({ imageBase64: TINY_JPEG_BASE64, contentType: 'image/gif' });
    assert.equal(badType.status, 400);

    const empty = await request(app)
      .post('/api/auth/profile-photo')
      .set('Authorization', `Bearer ${token()}`)
      .send({ imageBase64: '', contentType: 'image/jpeg' });
    assert.equal(empty.status, 400);
  });

  it('unconfigured LH env answers an honest 503 and writes nothing', async () => {
    const res = await request(app)
      .post('/api/auth/profile-photo')
      .set('Authorization', `Bearer ${token()}`)
      .send({ imageBase64: TINY_JPEG_BASE64, contentType: 'image/jpeg' });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'lh_storage_unconfigured');
    const row: any = await pool.query(`SELECT profile_photo FROM users WHERE id = $1`, [userId]);
    assert.equal(row.rows[0].profile_photo, null);
  });

  it('uploads to <employee_id>/avatar.jpg with upsert and points profile_photo at the public URL', async () => {
    configureStorage(200);
    const res = await request(app)
      .post('/api/auth/profile-photo')
      .set('Authorization', `Bearer ${token()}`)
      .send({ imageBase64: `data:image/jpeg;base64,${TINY_JPEG_BASE64}`, contentType: 'image/jpeg' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.avatarUrl, 'https://lh-test.supabase.co/storage/v1/object/public/avatars/2025019/avatar.jpg');
    assert.equal(res.body.data.avatarUrl, lhAvatarPublicUrl('2025019'));

    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://lh-test.supabase.co/storage/v1/object/avatars/2025019/avatar.jpg');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.headers['x-upsert'], 'true');
    assert.equal(calls[0].init.headers['Content-Type'], 'image/jpeg');
    assert.ok(String(calls[0].init.headers.Authorization).startsWith('Bearer '));

    const row: any = await pool.query(`SELECT profile_photo FROM users WHERE id = $1`, [userId]);
    assert.equal(row.rows[0].profile_photo, res.body.data.avatarUrl);
  });

  it('storage refusal answers 502 and writes nothing locally', async () => {
    configureStorage(500);
    const res = await request(app)
      .post('/api/auth/profile-photo')
      .set('Authorization', `Bearer ${token()}`)
      .send({ imageBase64: TINY_JPEG_BASE64, contentType: 'image/jpeg' });
    assert.equal(res.status, 502);
    const row: any = await pool.query(`SELECT profile_photo FROM users WHERE id = $1`, [userId]);
    assert.equal(row.rows[0].profile_photo, null);
  });

  it('DELETE removes the object and clears profile_photo', async () => {
    configureStorage(200);
    await pool.query(`UPDATE users SET profile_photo = 'https://lh-test.supabase.co/storage/v1/object/public/avatars/2025019/avatar.jpg' WHERE id = $1`, [userId]);
    const res = await request(app)
      .delete('/api/auth/profile-photo')
      .set('Authorization', `Bearer ${token()}`);
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.method, 'DELETE');
    assert.ok(calls[0].url.endsWith('/storage/v1/object/avatars/2025019/avatar.jpg'));
    const row: any = await pool.query(`SELECT profile_photo FROM users WHERE id = $1`, [userId]);
    assert.equal(row.rows[0].profile_photo, null);
  });

  it('client wiring: shared resolver + UserAvatar in shell, settings and boards (source guards)', () => {
    const avatar = read('src/modules/shared/avatar.ts');
    assert.ok(avatar.includes('VITE_LH_AVATAR_BASE_URL'), 'env-configured display base');
    assert.ok(avatar.includes('/avatars/${encodeURIComponent(id)}/avatar.jpg'), 'LH path convention');
    assert.ok(avatar.includes('resolveAvatarUrl'), 'stored URL wins, convention next, initials last');

    const component = read('src/modules/shared/components/UserAvatar.tsx');
    assert.ok(component.includes('onError'), 'image failure falls back to initials');

    const layout = read('src/layouts/AppLayout.tsx');
    assert.ok((layout.match(/<UserAvatar/g) || []).length >= 4, 'shell avatars use UserAvatar');

    const helper = read('src/modules/shared/profilePhoto.ts');
    assert.ok(helper.includes("'/api/auth/profile-photo'"), 'uploads go via the backend endpoint');
    assert.ok(helper.includes('err.status === 503'), 'unconfigured store falls back honestly');
    assert.ok(helper.includes('downscaleToJpegDataUrl'), 'photos are downscaled before upload');

    const profile = read('src/modules/settings/pages/ProfileSettings.tsx');
    assert.ok(profile.includes('uploadProfilePhoto'), 'profile screen uploads the unified photo');
    assert.ok(profile.includes('<UserAvatar'), 'profile screen previews via UserAvatar');

    const settings = read('src/modules/settings/pages/Settings.tsx');
    assert.ok(settings.includes('uploadProfilePhoto'), 'admin settings use the same upload path');

    for (const file of [
      'src/modules/dashboard/components/TeamPerformanceBoard.tsx',
      'src/modules/dashboard/pages/ExecutionIntelligence.tsx',
      'src/modules/hierarchy/pages/TeamHierarchy.tsx',
    ]) {
      assert.ok(read(file).includes('UserAvatar'), `${file} shows the unified photo`);
    }
  });
});
