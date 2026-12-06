/**
 * production/auth.routes.ts — AUTH domain of the production API.
 * ------------------------------------------------------------------
 * Phase 1 extraction (no behaviour change): the seven auth handlers
 * that used to live inline in production.routes.ts — first-admin
 * bootstrap, login, session validation, profile update and both
 * password-change flows — moved verbatim. Shared helpers are imported
 * from ./shared.js (one definition, shared with the monolith).
 *
 * production.routes.ts mounts this router at the exact position the
 * handlers originally occupied, so route registration order (and
 * therefore matching behaviour) is unchanged.
 */
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getPool } from '../../database/connection.js';
import { revokeDangerZoneUnlocks } from '../../services/DangerZoneService.js';
import {
  checkAccountLockout,
  clearFailedLoginAttempts,
  getLockoutConfig,
  getPasswordMinLength,
  getTokenLifetimeDays,
  recordFailedLoginAttempt,
} from '../../services/SecurityPolicyService.js';
import { fallbackStore, createId } from '../../fallbackStore.js';
import { createPerf } from '../../utils/perf.js';
import {
  logAuthForcedPasswordChangeCompleted,
  logAuthLoginFailed,
  logAuthLoginSuccess,
} from '../../observability/events.js';
import {
  EMPLOYEE_ID_RE,
  USER_SELECT,
  adminExistsInDb,
  callerIsAdmin,
  clean,
  dbErrorStatus,
  demoModeAllowed,
  isSelfRef,
  mapUserRow,
  normalizeRole,
  requireAuth,
  resolveRoleId,
  sendDbUnavailable,
  sendJson,
  signToken,
  useDb,
  withMembershipDepartments,
} from './shared.js';

const router = Router();

/* ====================================================================
   DIRECTORY IDENTITY (069) — any-identifier login
==================================================================== */

/**
 * The 069 identity columns (field_code / payroll_id /
 * official_email) exist on every migrated database, but minimal
 * test schemas predate them. Detect once per process (the
 * roleAccessDefaults hasTouchColumn pattern) so login keeps
 * working on a pre-069 schema instead of 500ing on a missing
 * column.
 */
let identityColumnsCache: boolean | null = null;
async function hasIdentityColumns(pool: { query: Function }): Promise<boolean> {
  if (identityColumnsCache !== null) return identityColumnsCache;
  try {
    const result = await pool.query(
      `SELECT COUNT(*)::int AS count FROM information_schema.columns
        WHERE table_name = 'users'
          AND column_name IN ('field_code', 'payroll_id', 'official_email')`
    );
    identityColumnsCache = (result.rows[0]?.count ?? 0) === 3;
  } catch {
    identityColumnsCache = false;
  }
  return identityColumnsCache;
}

/** Test seam: forget the cached 069-column probe. */
export function _resetIdentityColumnsCacheForTest(): void {
  identityColumnsCache = null;
}

/** The login identifier WHERE clause (one bind param, $1). */
function loginIdentifierWhere(withIdentityColumns: boolean): string {
  const base = `UPPER(u.employee_id) = UPPER($1) OR UPPER(u.email) = UPPER($1) OR UPPER(u.idra_fa_code) = UPPER($1)`;
  return withIdentityColumns
    ? `${base} OR UPPER(u.field_code) = UPPER($1) OR UPPER(u.payroll_id) = UPPER($1) OR LOWER(u.official_email) = LOWER($1)`
    : base;
}

/* ====================================================================
   AGENT HUB TOKEN EXCHANGE (Phase 4, Mahadi 2026-12-06)
==================================================================== */

/**
 * The Hub's RS256 issuer identity (api/_lib/signJwt.js in the
 * Agent Hub repo): iss 'shanta-life-agent-hub', claims
 * sub/name/role/iat/exp. LeadFlow verifies with the Hub PUBLIC key
 * from the HUB_PUBLIC_KEY_PEM env var (PEM text; \n-escaped values
 * are unescaped). HUB_KID, when set, must match the token header.
 * NO key material lives in code — unset env = 503, fail closed.
 */
const HUB_ISSUER = 'shanta-life-agent-hub';

function hubPublicKeyPem(): string | null {
  const raw = (process.env.HUB_PUBLIC_KEY_PEM || '').trim();
  if (!raw) return null;
  const pem = raw.replace(/\\n/g, '\n').trim();
  return pem.includes('-----BEGIN PUBLIC KEY-----') ? pem : null;
}

function hubTokenKid(token: string): string | null {
  try {
    const header = JSON.parse(Buffer.from(String(token).split('.')[0] || '', 'base64url').toString('utf8'));
    return typeof header?.kid === 'string' ? header.kid : null;
  } catch {
    return null;
  }
}

/* ====================================================================
   FIRST-ADMIN BOOTSTRAP (secure, unauthenticated, guarded)
==================================================================== */

router.get('/auth/bootstrap-status', async (_req, res) => {
  // In production without a database this must report 503 (honest
  // "unavailable") instead of consulting the empty in-memory store and
  // misleading the login screen into first-run setup.
  if (sendDbUnavailable(res)) return;
  try {
    const required = !(await adminExistsInDb());
    return sendJson(res, 200, { required, exists: !required });
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Admin check failed' });
  }
});

router.post('/auth/bootstrap-admin', async (req, res) => {
  const payload = req.body || {};
  const fullName = clean(payload.fullName || payload.name);
  const employeeId = clean(payload.employeeId || payload.employee_id).toUpperCase();
  const email = clean(payload.email).toLowerCase();
  const password = String(payload.password || '');

  // A1 (DZ-4): the minimum password length is the Danger Zone
  // security policy's (default 8, code floor 5) — one value for
  // bootstrap, self change, forced change and admin reset.
  const minLength = await getPasswordMinLength();
  if (fullName.length < 3 || employeeId.length < 3 || !EMPLOYEE_ID_RE.test(employeeId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < minLength) {
    return sendJson(res, 400, {
      success: false,
      message: `Valid full name, employee ID, email and a password of at least ${minLength} characters are required.`,
    });
  }

  if (!useDb()) {
    if (!demoModeAllowed()) {
      return sendJson(res, 503, {
        success: false,
        message: 'Database is not configured. Cannot create the first admin in production.',
      });
    }
    // Development demo mode: only allowed while no ADMIN exists.
    const adminExists = fallbackStore.users.some(
      u => normalizeRole(u.role) === 'ADMIN' || normalizeRole(u.roleCode) === 'ADMIN'
    );
    if (adminExists) {
      return sendJson(res, 409, { success: false, message: 'An admin already exists.' });
    }
    const hash = await bcrypt.hash(password, 10);
    const adminUser = {
      id: createId('user'),
      employeeId,
      fullName,
      name: fullName,
      email,
      role: 'ADMIN',
      roleCode: 'ADMIN',
      status: 'Active' as const,
      accountStatus: 'ACTIVE',
      isActive: true,
      designation: 'Administrator',
      departmentId: '',
      teamId: '',
      managerId: '',
      reportingManagerId: '',
      avatarUrl: '',
      createdDate: new Date().toISOString(),
      password: hash,
      mustChangePassword: false,
    };
    fallbackStore.users.push(adminUser);
    // A5 (DZ-4): newly issued tokens carry the policy lifetime.
    const token = signToken({ id: adminUser.id, employeeId, role: 'ADMIN', email, name: fullName }, { expiresInDays: await getTokenLifetimeDays() });
    const { password: _pw, ...safeUser } = adminUser;
    return sendJson(res, 201, { success: true, token, user: { ...safeUser, entry: 'standalone', theme: 'dark' } });
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Advisory lock scoped to the transaction prevents two serverless
    // instances from both bootstrapping an admin concurrently.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['leadflow_first_admin_bootstrap']);
    const adminResult = await client.query(
      `SELECT 1 FROM users u
       JOIN roles r ON r.id = u.role_id
       WHERE UPPER(r.role_code) IN ('ADMIN', 'SUPERADMIN')
       LIMIT 1`
    );
    if (adminResult.rows.length > 0) {
      await client.query('ROLLBACK');
      return sendJson(res, 409, { success: false, message: 'An admin account already exists. Please log in.' });
    }
    const dup = await client.query(
      `SELECT employee_id, email FROM users
       WHERE UPPER(employee_id) = $1 OR UPPER(email) = $2
       LIMIT 1`,
      [employeeId, email]
    );
    if (dup.rows.length > 0) {
      await client.query('ROLLBACK');
      return sendJson(res, 409, {
        success: false,
        message: 'A user with that employee ID or email already exists.',
      });
    }
    const roleId = await resolveRoleId('ADMIN');
    if (!roleId) {
      await client.query('ROLLBACK');
      return sendJson(res, 500, { success: false, message: 'Default ADMIN role could not be prepared.' });
    }
    const hash = await bcrypt.hash(password, 10);
    const created = await client.query(
      `INSERT INTO users (employee_id, full_name, email, phone, password, role_id, designation,
                          is_active, account_status, must_change_password, created_at, updated_at)
       VALUES ($1, $2, $3, NULL, $4, $5, 'Administrator', TRUE, 'ACTIVE', FALSE, NOW(), NOW())
       RETURNING *`,
      [employeeId, fullName, email, hash, roleId]
    );
    await client.query('COMMIT');
    const row = created.rows[0];
    const mapped = mapUserRow({ ...row, role_code: 'ADMIN', role_name: 'Administrator' });
    const token = signToken({ id: row.id, employeeId, role: 'ADMIN', email, name: fullName }, { expiresInDays: await getTokenLifetimeDays() });
    return sendJson(res, 201, { success: true, token, user: mapped });
  } catch (error: any) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'First admin setup failed.' });
  } finally {
    client.release();
  }
});

/* ====================================================================
   AUTH
==================================================================== */

router.post('/auth/login', async (req, res) => {
  const loginId = clean(req.body?.employeeId || req.body?.email);
  const password = String(req.body?.password || '');

  if (!loginId || !password) {
    return sendJson(res, 400, { success: false, message: 'Employee ID or FA Code and password are required' });
  }

  if (!useDb()) {
    if (!demoModeAllowed()) {
      return sendJson(res, 503, { success: false, message: 'Database is not configured. Cannot authenticate in production.' });
    }
    const user = fallbackStore.users.find(
      item =>
        String(item.employeeId || '').toUpperCase() === loginId.toUpperCase() ||
        String(item.email || '').toLowerCase() === loginId.toLowerCase() ||
        // 064: the IDRA FA Code is a third login identifier.
        String((item as any).idraFaCode || '').toUpperCase() === loginId.toUpperCase() ||
        // 069: directory identifiers — field Code, Payroll ID, official email.
        String((item as any).fieldCode || '').toUpperCase() === loginId.toUpperCase() ||
        String((item as any).payrollId || '').toUpperCase() === loginId.toUpperCase() ||
        String((item as any).officialEmail || '').toLowerCase() === loginId.toLowerCase()
    );
    if (!user || !user.password) {
      logAuthLoginFailed({ reason: 'invalid_credentials' });
      return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
    }
    // A9 (DZ-4, demo-mode parity): a locked account answers 423
    // BEFORE the password is checked, so the lock cannot be
    // brute-forced further and a correct password does not shorten it.
    const demoLockout = await getLockoutConfig();
    const demoLockState = demoLockout.enabled ? checkAccountLockout(user) : { locked: false, lockedUntil: null };
    if (demoLockState.locked) {
      logAuthLoginFailed({ reason: 'account_locked' });
      return sendJson(res, 423, {
        success: false,
        error: 'account_locked',
        message: 'This account is temporarily locked after too many failed sign-in attempts. Please try again later.',
        lockedUntil: demoLockState.lockedUntil,
      });
    }
    const ok = user.password.startsWith('$2')
      ? await bcrypt.compare(password, user.password)
      : user.password === password;
    if (!ok) {
      logAuthLoginFailed({ reason: 'invalid_credentials' });
      if (demoLockout.enabled) {
        user.failedLoginAttempts = (user.failedLoginAttempts ?? 0) + 1;
        if (user.failedLoginAttempts >= demoLockout.threshold) {
          user.lockedUntil = new Date(Date.now() + demoLockout.minutes * 60000).toISOString();
          return sendJson(res, 423, {
            success: false,
            error: 'account_locked',
            message: 'This account is temporarily locked after too many failed sign-in attempts. Please try again later.',
            lockedUntil: user.lockedUntil,
          });
        }
      }
      return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
    }
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    const token = signToken({ id: user.id, employeeId: user.employeeId, role: normalizeRole(user.role), email: user.email, name: user.fullName || user.name }, { expiresInDays: await getTokenLifetimeDays() });
    logAuthLoginSuccess({ userId: user.id, role: normalizeRole(user.role) });
    const { password: _pw, ...safeUser } = user;
    return res.status(200).json({ token, user: { ...safeUser, name: user.fullName || user.name, entry: 'standalone', theme: 'dark' } });
  }

  const perf = createPerf('auth.login');
  try {
    const pool = getPool();
    // Same projection as GET /auth/session below: the profile the client
    // caches at login is then byte-identical to the one startup validation
    // compares it against, so a cold reload of an unchanged account needs no
    // state rewrite (and therefore no re-run of the [user] effects that
    // re-fetch roles/notifications/dashboard data).
    // 064: the login identifier is the Employee ID, the email, or
    // the IDRA FA Code — one account, three ways to name it.
    // 069: the directory identifiers (field Code, Payroll ID,
    // official email) name the same account too — any identifier
    // the person has works (unified identity, Mahadi 2026-12-06).
    const withIdentity = await hasIdentityColumns(pool);
    const result = await pool.query(
      `${USER_SELECT}
       WHERE ${loginIdentifierWhere(withIdentity)}
       LIMIT 1`,
      [loginId]
    );
    perf.span('db.userLookup');
    const user = result.rows[0];
    if (!user) {
      logAuthLoginFailed({ reason: 'invalid_credentials' });
      perf.finish(res);
      return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
    }
    // A9 (DZ-4): per-account lockout, using the migration-022 columns
    // and the live policy (default ON, 10 failures → 30 min). Checked
    // BEFORE the password, so a locked account cannot be brute-forced
    // further and a correct password does not shorten the lock. The
    // answer is 423 — not 401 — so the legitimate owner learns the
    // account is locked and when it opens; the per-IP limiter (A8)
    // stays as the other layer. When lockout is disabled this whole
    // check is skipped and the columns are left untouched.
    const lockout = await getLockoutConfig();
    if (lockout.enabled) {
      const state = checkAccountLockout(user);
      if (state.locked) {
        logAuthLoginFailed({ reason: 'account_locked' });
        perf.finish(res);
        return sendJson(res, 423, {
          success: false,
          error: 'account_locked',
          message: 'This account is temporarily locked after too many failed sign-in attempts. Please try again later.',
          lockedUntil: state.lockedUntil,
        });
      }
    }
    const valid = user.password && String(user.password).startsWith('$2')
      ? await bcrypt.compare(password, user.password)
      : user.password === password;
    perf.span('auth.bcryptVerify');
    if (!valid) {
      logAuthLoginFailed({ reason: 'invalid_credentials' });
      // The failure is counted (one atomic UPDATE); the attempt that
      // reaches the threshold locks the account and answers 423 at
      // once instead of a misleading 401.
      let lockedNow: string | null = null;
      if (lockout.enabled) {
        const recorded = await recordFailedLoginAttempt(user.id, lockout);
        lockedNow = recorded?.justLocked ? recorded.lockedUntil : null;
      }
      perf.finish(res);
      if (lockedNow) {
        return sendJson(res, 423, {
          success: false,
          error: 'account_locked',
          message: 'This account is temporarily locked after too many failed sign-in attempts. Please try again later.',
          lockedUntil: lockedNow,
        });
      }
      return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
    }
    // A successful login clears the counter (and any expired lock) —
    // best-effort, like the last_login bookkeeping below.
    void clearFailedLoginAttempts(user.id);
    // last_login is bookkeeping: its semantics are preserved (the update is
    // still issued for every successful login) but it no longer delays the
    // authenticated response — authentication is already confirmed.
    void pool.query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id])
      .catch(() => undefined);
    const role = user.role_code || 'EMPLOYEE';
    // A5 (DZ-4): newly issued tokens carry the policy lifetime.
    const token = signToken({ id: user.id, employeeId: user.employee_id, role, email: user.email, name: user.full_name }, { expiresInDays: await getTokenLifetimeDays() });
    logAuthLoginSuccess({ userId: user.id, role });
    perf.finish(res);
    // The session profile carries the caller's own memberships: the client
    // mirrors the server's FullTeam scope from this payload.
    const sessionRow = await withMembershipDepartments(pool, user);
    return sendJson(res, 200, { token, user: mapUserRow(sessionRow, sessionRow.manager_employee_id) });
  } catch (error: any) {
    perf.finish(res);
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Login failed' });
  }
});

/**
 * POST /auth/hub-exchange — Agent Hub single sign-in (Phase 4).
 * ------------------------------------------------------------------
 * The Hub mints an RS256 token at Hub login (iss
 * 'shanta-life-agent-hub', sub = the person's Employee ID). When a
 * user opens LeadFlow FROM the Hub, the client posts that token
 * here; LeadFlow verifies it against HUB_PUBLIC_KEY_PEM, resolves
 * the person by ANY identifier (069), and mints its own session
 * token carrying `entry: 'hub'` + the Hub's current `theme`
 * (Addendum 3 — one theme across apps). In Hub-entry mode the
 * client hides LeadFlow's own profile/settings/user-management
 * (Addendum — Hub controls them); standalone login is unchanged.
 *
 * Fail closed everywhere: unset key env -> 503; bad signature /
 * wrong issuer / kid mismatch / unknown or inactive person -> one
 * generic 401 (no enumeration). The Hub token is never logged.
 * No account is created here — the directory sync provisions.
 */
router.post('/auth/hub-exchange', async (req, res) => {
  const hubToken = clean(req.body?.hubToken || req.body?.token);
  const theme = clean(req.body?.theme).toLowerCase() === 'light' ? 'light' : 'dark';
  if (!hubToken) {
    return sendJson(res, 400, { success: false, message: 'Hub token is required' });
  }
  const publicKey = hubPublicKeyPem();
  if (!publicKey) {
    return sendJson(res, 503, { success: false, message: 'Hub sign-in is not configured on this server.' });
  }
  const expectedKid = clean(process.env.HUB_KID);
  if (expectedKid && hubTokenKid(hubToken) !== expectedKid) {
    // Distinct internal log reason (response stays generic): a kid
    // mismatch means HUB_KID and the Hub's signing kid disagree.
    logAuthLoginFailed({ reason: 'hub_kid_mismatch' });
    return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
  }
  let claims: any;
  try {
    claims = jwt.verify(hubToken, publicKey, { algorithms: ['RS256'], issuer: HUB_ISSUER });
  } catch {
    // Distinct internal log reason (response stays generic): the
    // signature/issuer/expiry check failed — HUB_PUBLIC_KEY_PEM
    // likely does not match the Hub's signing key.
    logAuthLoginFailed({ reason: 'hub_verify_failed' });
    return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
  }
  const sub = clean(claims?.sub);
  if (!sub) {
    logAuthLoginFailed({ reason: 'hub_no_subject' });
    return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
  }

  if (!useDb()) {
    if (!demoModeAllowed()) {
      return sendJson(res, 503, { success: false, message: 'Database is not configured. Cannot authenticate in production.' });
    }
    const user = fallbackStore.users.find(
      item =>
        String(item.employeeId || '').toUpperCase() === sub.toUpperCase() ||
        String(item.email || '').toLowerCase() === sub.toLowerCase() ||
        String((item as any).idraFaCode || '').toUpperCase() === sub.toUpperCase() ||
        String((item as any).fieldCode || '').toUpperCase() === sub.toUpperCase() ||
        String((item as any).payrollId || '').toUpperCase() === sub.toUpperCase() ||
        String((item as any).officialEmail || '').toLowerCase() === sub.toLowerCase()
    );
    if (!user || user.status === 'Inactive' || user.isActive === false) {
      logAuthLoginFailed({ reason: 'hub_unknown_user' });
      return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
    }
    const token = signToken(
      { id: user.id, employeeId: user.employeeId, role: normalizeRole(user.role), email: user.email, name: user.fullName || user.name, entry: 'hub', theme },
      { expiresInDays: await getTokenLifetimeDays() }
    );
    logAuthLoginSuccess({ userId: user.id, role: normalizeRole(user.role) });
    const { password: _pw, ...safeUser } = user;
    return sendJson(res, 200, { token, user: { ...safeUser, name: user.fullName || user.name, entry: 'hub', theme }, entry: 'hub', theme });
  }

  try {
    const pool = getPool();
    const withIdentity = await hasIdentityColumns(pool);
    const result = await pool.query(
      `${USER_SELECT}
       WHERE ${loginIdentifierWhere(withIdentity)}
       LIMIT 1`,
      [sub]
    );
    const user = result.rows[0];
    if (!user || user.is_active === false || String(user.account_status || '').toUpperCase() === 'INACTIVE') {
      logAuthLoginFailed({ reason: 'hub_unknown_user' });
      return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
    }
    const role = user.role_code || 'EMPLOYEE';
    const token = signToken(
      { id: user.id, employeeId: user.employee_id, role, email: user.email, name: user.full_name, entry: 'hub', theme },
      { expiresInDays: await getTokenLifetimeDays() }
    );
    logAuthLoginSuccess({ userId: user.id, role });
    void pool.query('UPDATE users SET last_login = NOW() WHERE id = $1', [user.id]).catch(() => undefined);
    const sessionRow = await withMembershipDepartments(pool, user);
    return sendJson(res, 200, { token, user: { ...mapUserRow(sessionRow, sessionRow.manager_employee_id), entry: 'hub', theme }, entry: 'hub', theme });
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Hub sign-in failed' });
  }
});

/**
 * GET /auth/session — authoritative session validation for app startup.
 * ------------------------------------------------------------------
 * The browser must never treat its cached auth state (Zustand persist /
 * localStorage) as proof that a session is still valid. On every cold load
 * the client asks this endpoint before it renders a protected route.
 *
 * Validation is server-side and deliberately cheap:
 *   1. `requireAuth` verifies the bearer token signature and expiry.
 *   2. The account is then re-read (PostgreSQL when configured, the
 *      development in-memory store otherwise) so a deleted or deactivated
 *      employee's cached token stops working immediately instead of
 *      surviving until the JWT expires.
 *
 * The reply uses the same `{ success, data }` envelope as the rest of the
 * production API, so the centralized client helper unwraps it, and `data`
 * is exactly the user object `/auth/login` returns - never the password
 * column.
 *
 * Status contract the client relies on:
 *   401 -> this session was REJECTED (clear it and re-login)
 *   503 -> validation is UNAVAILABLE (database down/unconfigured) - the
 *          client keeps the session rather than logging people out during
 *          an infrastructure outage.
 */
router.get('/auth/session', requireAuth, async (req: any, res) => {
  const perf = createPerf('auth.session');
  const claim = req.currentUser as { id?: string; employeeId?: string; email?: string } | undefined;
  const claimId = String(claim?.id || '').trim();
  const claimEmployeeId = String(claim?.employeeId || '').trim();
  const claimEmail = String(claim?.email || '').trim();

  if (!claimId && !claimEmployeeId && !claimEmail) {
    perf.finish(res);
    return sendJson(res, 401, { success: false, message: 'Your session is not valid. Please log in again.' });
  }

  if (useDb()) {
    try {
      const pool = getPool();
      const result = await pool.query(
        `${USER_SELECT}
         WHERE u.id::text = $1 OR UPPER(u.employee_id) = UPPER($2) OR UPPER(u.email) = UPPER($3)
         LIMIT 1`,
        [claimId || claimEmployeeId || claimEmail, claimEmployeeId || claimId, claimEmail || claimId]
      );
      perf.span('db.userLookup');
      const row = result.rows[0];
      if (!row) {
        perf.finish(res);
        return sendJson(res, 401, { success: false, message: 'Your account no longer exists. Please log in again.' });
      }
      if (row.is_active === false || String(row.account_status || '').toUpperCase() === 'INACTIVE') {
        perf.finish(res);
        return sendJson(res, 401, { success: false, message: 'Your account is inactive. Please contact an administrator.' });
      }
      perf.finish(res);
      const sessionRow = await withMembershipDepartments(getPool(), row);
      // Hub-entry mode survives cold starts: the entry + theme
      // claims minted at exchange time ride along (Phase 4).
      const entry = (claim as any)?.entry === 'hub' ? 'hub' : 'standalone';
      const theme = (claim as any)?.theme === 'light' ? 'light' : 'dark';
      return sendJson(res, 200, { success: true, data: { ...mapUserRow(sessionRow, sessionRow.manager_employee_id), entry, theme } });
    } catch (error: any) {
      perf.finish(res);
      return sendJson(res, dbErrorStatus(error), {
        success: false,
        message: error?.message || 'Session validation is temporarily unavailable.',
      });
    }
  }

  // No database configured: production stays honest (503 - not a rejected
  // session), development uses the in-memory demo store it logged into.
  if (!demoModeAllowed()) {
    return sendJson(res, 503, {
      success: false,
      message: 'Database is not configured. Session validation is unavailable.',
      mode: 'db-unconfigured',
    });
  }

  const demoUser = fallbackStore.users.find(item =>
    (claimId && item.id === claimId) ||
    (claimEmployeeId && String(item.employeeId).toUpperCase() === claimEmployeeId.toUpperCase()) ||
    (claimEmail && String(item.email).toLowerCase() === claimEmail.toLowerCase())
  );
  if (!demoUser) {
    return sendJson(res, 401, { success: false, message: 'Your account no longer exists. Please log in again.' });
  }
  if (
    demoUser.status === 'Inactive' ||
    demoUser.isActive === false ||
    String(demoUser.accountStatus || '').toUpperCase() === 'INACTIVE'
  ) {
    return sendJson(res, 401, { success: false, message: 'Your account is inactive. Please contact an administrator.' });
  }
  const { password: _pw, ...safeSessionUser } = demoUser;
  const entry = (claim as any)?.entry === 'hub' ? 'hub' : 'standalone';
  const theme = (claim as any)?.theme === 'light' ? 'light' : 'dark';
  return sendJson(res, 200, { success: true, data: { ...safeSessionUser, entry, theme } });
});

router.put('/auth/profile', requireAuth, async (req, res) => {
  const body = req.body || {};
  const allowedFields = new Set(['name', 'email', 'phone']);
  if (Object.keys(body).some(key => !allowedFields.has(key))) {
    return sendJson(res, 400, { success: false, message: 'Only name, email, and phone can be changed here.' });
  }

  const name = String(body.name ?? '').trim();
  const email = String(body.email ?? '').trim().toLowerCase();
  const phone = String(body.phone ?? '').trim();
  if (!name || name.length > 120) {
    return sendJson(res, 400, { success: false, message: 'Name is required and must be 120 characters or fewer.' });
  }
  if (email.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return sendJson(res, 400, { success: false, message: 'Enter a valid email address.' });
  }
  if (phone.length > 20) {
    return sendJson(res, 400, { success: false, message: 'Mobile number must be 20 characters or fewer.' });
  }

  const claim = req.currentUser as { id?: string; employeeId?: string; email?: string } | undefined;
  const claimId = String(claim?.id || '').trim();
  const claimEmployeeId = String(claim?.employeeId || '').trim();
  const claimEmail = String(claim?.email || '').trim();
  if (!claimId && !claimEmployeeId && !claimEmail) {
    return sendJson(res, 401, { success: false, message: 'Your session does not identify a user.' });
  }

  if (!useDb()) {
    if (!demoModeAllowed()) {
      return sendJson(res, 503, { success: false, message: 'Database is not configured.' });
    }
    const user = fallbackStore.users.find(item =>
      (claimId && String(item.id) === claimId) ||
      (claimEmployeeId && String(item.employeeId).toUpperCase() === claimEmployeeId.toUpperCase()) ||
      (claimEmail && String(item.email).toLowerCase() === claimEmail.toLowerCase())
    );
    if (!user) return sendJson(res, 404, { success: false, message: 'User not found.' });
    const duplicate = fallbackStore.users.some(item =>
      item.id !== user.id && String(item.email).toLowerCase() === email
    );
    if (duplicate) return sendJson(res, 409, { success: false, message: 'That email address is already in use.' });
    user.name = name;
    user.fullName = name;
    user.email = email;
    user.phone = phone;
    const { password: _password, ...safeUser } = user;
    return sendJson(res, 200, { success: true, data: safeUser });
  }

  try {
    const pool = getPool();
    const existingResult = await pool.query(
      `${USER_SELECT}
       WHERE u.id::text = $1 OR UPPER(u.employee_id) = UPPER($2) OR LOWER(u.email) = LOWER($3)
       LIMIT 1`,
      [claimId || claimEmployeeId || claimEmail, claimEmployeeId || claimId, claimEmail || claimId]
    );
    const existing = existingResult.rows[0];
    if (!existing) return sendJson(res, 404, { success: false, message: 'User not found.' });

    const updated = await pool.query(
      `UPDATE users
       SET full_name = $1, email = $2, phone = $3, updated_at = NOW()
       WHERE id = $4
       RETURNING id`,
      [name, email, phone, existing.id]
    );
    const saved = await pool.query(`${USER_SELECT} WHERE u.id = $1 LIMIT 1`, [updated.rows[0].id]);
    return sendJson(res, 200, { success: true, data: mapUserRow(saved.rows[0]) });
  } catch (error: any) {
    if (error?.code === '23505') {
      return sendJson(res, 409, { success: false, message: 'That email address is already in use.' });
    }
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Profile update failed.' });
  }
});

/* ------------------------------------------------------------------ */
/* Unified profile photo (Mahadi, 2026-12-06)                          */
/*                                                                     */
/* ONE photo across all apps: the central store is the Learning Hub    */
/* Supabase Storage bucket `avatars`, key `<employee_id>/avatar.jpg`   */
/* (LH 0033 system; public URL …/object/public/avatars/<id>/avatar.jpg). */
/* Uploads go server-side with the LH service key (env                  */
/* LEARNINGHUB_SUPABASE_URL + LEARNINGHUB_SERVICE_ROLE_KEY — set by     */
/* Mahadi on the LeadFlow project; never hardcoded). When the env is   */
/* not set the endpoint answers an honest 503 and the client keeps     */
/* the legacy local-only avatar. On success the LeadFlow               */
/* `profile_photo` column is pointed at the LH public URL so every     */
/* existing display path shows the same photo.                         */
/* ------------------------------------------------------------------ */
const LH_AVATAR_BUCKET = 'avatars';
const PROFILE_PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PROFILE_PHOTO_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

let profilePhotoFetch: typeof fetch = (...args: Parameters<typeof fetch>) => fetch(...args);
/** Test seam: stub the LH Storage HTTP call. Pass null to restore. */
export function _setProfilePhotoFetchForTest(fn: typeof fetch | null): void {
  profilePhotoFetch = fn || ((...args: Parameters<typeof fetch>) => fetch(...args));
}

function lhStorageConfig(): { url: string; key: string } | null {
  const url = String(process.env.LEARNINGHUB_SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(process.env.LEARNINGHUB_SERVICE_ROLE_KEY || '');
  return url && key ? { url, key } : null;
}

export function lhAvatarPublicUrl(employeeId: string): string {
  const cfg = lhStorageConfig();
  if (!cfg || !employeeId) return '';
  return `${cfg.url}/storage/v1/object/public/${LH_AVATAR_BUCKET}/${encodeURIComponent(employeeId)}/avatar.jpg`;
}

function profilePhotoClaim(req: any): { id: string; employeeId: string } | null {
  const claim = req.currentUser as { id?: string; employeeId?: string } | undefined;
  const id = String(claim?.id || '').trim();
  const employeeId = String(claim?.employeeId || '').trim();
  return employeeId ? { id, employeeId } : null;
}

router.post('/auth/profile-photo', requireAuth, async (req, res) => {
  const claim = profilePhotoClaim(req);
  if (!claim) {
    return sendJson(res, 401, { success: false, message: 'Your session does not identify a user.' });
  }
  const body = req.body || {};
  const contentType = String(body.contentType || '').toLowerCase();
  if (!PROFILE_PHOTO_TYPES.has(contentType)) {
    return sendJson(res, 400, { success: false, message: 'Profile photo must be a JPEG, PNG or WebP image.' });
  }
  const rawBase64 = String(body.imageBase64 || '').replace(/^data:[^;]+;base64,/, '');
  let bytes: Buffer;
  try {
    bytes = Buffer.from(rawBase64, 'base64');
  } catch {
    return sendJson(res, 400, { success: false, message: 'Profile photo data is not valid base64.' });
  }
  if (!bytes.length) {
    return sendJson(res, 400, { success: false, message: 'Profile photo data is empty.' });
  }
  if (bytes.length > PROFILE_PHOTO_MAX_BYTES) {
    return sendJson(res, 400, { success: false, message: 'Profile photo must be 2MB or smaller.' });
  }

  const cfg = lhStorageConfig();
  if (!cfg) {
    return sendJson(res, 503, {
      success: false,
      code: 'lh_storage_unconfigured',
      message: 'The shared photo store is not configured yet (LEARNINGHUB_SUPABASE_URL / LEARNINGHUB_SERVICE_ROLE_KEY). The photo can still be saved on this device.',
    });
  }

  const objectPath = `${LH_AVATAR_BUCKET}/${encodeURIComponent(claim.employeeId)}/avatar.jpg`;
  let upload: Response;
  try {
    upload = await profilePhotoFetch(`${cfg.url}/storage/v1/object/${objectPath}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.key}`,
        apikey: cfg.key,
        'Content-Type': contentType,
        'x-upsert': 'true',
      },
      body: bytes as any,
    });
  } catch {
    return sendJson(res, 502, { success: false, message: 'Could not reach the shared photo store. Try again.' });
  }
  if (!upload.ok) {
    return sendJson(res, 502, { success: false, message: `Shared photo store refused the upload (${upload.status}).` });
  }

  const avatarUrl = lhAvatarPublicUrl(claim.employeeId);
  if (useDb() && claim.id) {
    try {
      const pool = getPool();
      await pool.query(`UPDATE users SET profile_photo = $1, updated_at = NOW() WHERE id = $2`, [avatarUrl, claim.id]);
    } catch {
      // The photo is stored centrally; the local pointer is a
      // convenience for existing display paths — never fail the
      // upload over it.
    }
  }
  return sendJson(res, 200, { success: true, data: { avatarUrl } });
});

router.delete('/auth/profile-photo', requireAuth, async (req, res) => {
  const claim = profilePhotoClaim(req);
  if (!claim) {
    return sendJson(res, 401, { success: false, message: 'Your session does not identify a user.' });
  }
  const cfg = lhStorageConfig();
  if (cfg) {
    try {
      await profilePhotoFetch(
        `${cfg.url}/storage/v1/object/${LH_AVATAR_BUCKET}/${encodeURIComponent(claim.employeeId)}/avatar.jpg`,
        { method: 'DELETE', headers: { Authorization: `Bearer ${cfg.key}`, apikey: cfg.key } },
      );
    } catch {
      // Best-effort: clearing the local pointer below still applies.
    }
  }
  if (useDb() && claim.id) {
    try {
      const pool = getPool();
      await pool.query(`UPDATE users SET profile_photo = NULL, updated_at = NOW() WHERE id = $1`, [claim.id]);
    } catch {
      return sendJson(res, 500, { success: false, message: 'Could not clear the profile photo.' });
    }
  }
  return sendJson(res, 200, { success: true, data: { avatarUrl: '' } });
});

router.post('/auth/change-password', requireAuth, async (req, res) => {
  const { userId, currentPassword, newPassword } = req.body || {};
  if (!userId || !currentPassword || !newPassword) {
    return sendJson(res, 400, { success: false, message: 'All password fields are required' });
  }
  // A1 (DZ-4): the Danger Zone security policy's minimum (default 8,
  // code floor 5) — one value for every password set.
  const minLength = await getPasswordMinLength();
  if (String(newPassword).length < minLength) {
    return sendJson(res, 400, { success: false, message: `New password must be at least ${minLength} characters` });
  }
  // Self-service only: one authenticated user must not rotate another
  // user's password. Admins use POST /users/:id/reset-password.
  if (!(await callerIsAdmin(req)) && !isSelfRef(req, userId)) {
    return sendJson(res, 403, { success: false, message: 'You can only change your own password.' });
  }

  if (!useDb()) {
    if (!demoModeAllowed()) {
      return sendJson(res, 503, { success: false, message: 'Database is not configured.' });
    }
    const user = fallbackStore.users.find(item => item.id === userId || item.employeeId === userId);
    if (!user || !user.password) {
      return sendJson(res, 404, { success: false, message: 'User not found' });
    }
    const ok = user.password.startsWith('$2') ? await bcrypt.compare(currentPassword, user.password) : user.password === currentPassword;
    if (!ok) {
      return sendJson(res, 401, { success: false, message: 'Current password is incorrect' });
    }
    user.password = await bcrypt.hash(newPassword, 10);
    user.mustChangePassword = false;
    user.failedLoginAttempts = 0;
    user.lockedUntil = null;
    return sendJson(res, 200, { success: true, message: 'Password updated successfully' });
  }

  try {
    const pool = getPool();
    const result = await pool.query('SELECT * FROM users WHERE id::text = $1 OR employee_id = $1 LIMIT 1', [String(userId)]);
    const user = result.rows[0];
    if (!user) {
      return sendJson(res, 404, { success: false, message: 'User not found' });
    }
    const ok = user.password && String(user.password).startsWith('$2')
      ? await bcrypt.compare(currentPassword, user.password)
      : user.password === currentPassword;
    if (!ok) {
      return sendJson(res, 401, { success: false, message: 'Current password is incorrect' });
    }
    const hashed = await bcrypt.hash(newPassword, 10);
    await pool.query(
      `UPDATE users SET password = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2`,
      [hashed, user.id]
    );
    // A successful change proves the password, so any lockout counter
    // on the account is cleared with it (best-effort).
    void clearFailedLoginAttempts(user.id);
    // Danger Zone re-lock trigger (DZ-0): a password change ends any
    // Danger Zone unlock the user holds. Best-effort — it must never
    // fail the password change it rides along with.
    try { await revokeDangerZoneUnlocks(user.id); } catch { /* best-effort re-lock */ }
    return sendJson(res, 200, { success: true, message: 'Password updated successfully' });
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Password update failed' });
  }
});

/**
 * POST /auth/change-required-password — forced first-login password change.
 * -------------------------------------------------------------------------
 * The third, deliberately distinct password flow. A user provisioned (or
 * admin-reset) with a temporary password has `must_change_password = TRUE`
 * in PostgreSQL; the app blocks them behind the forced-change modal until
 * they set a real one. This endpoint is SEPARATE from the other two flows:
 *
 *   1. POST /users/:id/reset-password   — ADMIN-only reset of ANOTHER user
 *   2. POST /auth/change-password        — voluntary self-service, verifies
 *                                          the CURRENT password first
 *
 * Contract (fail closed everywhere):
 *   - authenticated session only; the target is ALWAYS the caller, derived
 *     from the verified bearer token — a client-supplied id is ignored, so
 *     no `users.edit` / admin capability / Settings Feature Access is ever
 *     required, and another user's password can never be changed here
 *   - the caller must exist AND currently have must_change_password = TRUE;
 *     otherwise 409 and this endpoint does NOT touch the password
 *   - password strength follows the Danger Zone security policy's
 *     minimum (default 8 characters), hashed with the existing
 *     bcrypt policy (10 rounds)
 *   - the hash update and the flag clear happen in ONE UPDATE (atomic)
 *   - no plaintext password is logged and the hash is never returned
 */
router.post('/auth/change-required-password', requireAuth, async (req: any, res) => {
  const newPassword = String(req.body?.newPassword ?? req.body?.password ?? '');
  // A1 (DZ-4): the forced change follows the same policy minimum as
  // every other password set (default 8, code floor 5) — the old
  // hardcoded 6 is gone, so one value governs all four flows.
  const minLength = await getPasswordMinLength();
  if (newPassword.length < minLength) {
    return sendJson(res, 400, { success: false, message: `Password must be at least ${minLength} characters` });
  }

  // The caller's identity comes from the verified bearer token, never from
  // the request body (which may not carry a target id at all).
  const claim = req.currentUser || {};
  const claimId = String(claim.id || '').trim();
  const claimEmployeeId = String(claim.employeeId || '').trim();
  const claimEmail = String(claim.email || '').trim();

  if (!useDb()) {
    if (!demoModeAllowed()) {
      return sendJson(res, 503, { success: false, message: 'Database is not configured.' });
    }
    const demoUser = fallbackStore.users.find(u =>
      (claimId && String(u.id) === claimId) ||
      (claimEmployeeId && String(u.employeeId).toUpperCase() === claimEmployeeId.toUpperCase()) ||
      (claimEmail && String(u.email).toLowerCase() === claimEmail.toLowerCase())
    );
    if (!demoUser) {
      return sendJson(res, 404, { success: false, message: 'User not found' });
    }
    if (demoUser.mustChangePassword !== true) {
      return sendJson(res, 409, { success: false, message: 'No forced password change is required.' });
    }
    demoUser.password = await bcrypt.hash(newPassword, 10);
    demoUser.mustChangePassword = false;
    demoUser.failedLoginAttempts = 0;
    demoUser.lockedUntil = null;
    logAuthForcedPasswordChangeCompleted({ userId: demoUser.id });
    const { password: _pw, ...safeUser } = demoUser;
    return sendJson(res, 200, { success: true, data: { ...safeUser, name: demoUser.fullName || demoUser.name } });
  }

  try {
    const pool = getPool();
    const result = await pool.query(
      `SELECT * FROM users
       WHERE id::text = $1 OR UPPER(employee_id) = UPPER($2) OR UPPER(email) = UPPER($3)
       LIMIT 1`,
      [claimId || claimEmployeeId || claimEmail, claimEmployeeId || claimId, claimEmail || claimId]
    );
    const user = result.rows[0];
    if (!user) {
      return sendJson(res, 404, { success: false, message: 'User not found' });
    }
    if (user.must_change_password !== true) {
      return sendJson(res, 409, { success: false, message: 'No forced password change is required.' });
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await pool.query(
      `UPDATE users SET password = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2`,
      [hashed, user.id]
    );

    // A successful forced change clears any lockout counter with it (best-effort).
    void clearFailedLoginAttempts(user.id);

    // Danger Zone re-lock trigger (DZ-0): see /auth/change-password.
    try { await revokeDangerZoneUnlocks(user.id); } catch { /* best-effort re-lock */ }

    logAuthForcedPasswordChangeCompleted({ userId: user.id });

    // Security-safe audit event (no password material). Best-effort: a
    // missing/readonly audit table must never fail the password change.
    try {
      await pool.query(
        `INSERT INTO audit_logs (actor_user_id, target_user_id, action_code, entity_type, entity_id, metadata)
         VALUES ($1, $1, 'required-password-change-completed', 'user', $1, '{}'::jsonb)`,
        [user.id]
      );
    } catch { /* best-effort audit */ }

    const fresh = await pool.query(`${USER_SELECT} WHERE u.id = $1`, [user.id]);
    const row = fresh.rows[0] || user;
    return sendJson(res, 200, { success: true, data: mapUserRow(row, row.manager_employee_id) });
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Password change failed' });
  }
});

export default router;
