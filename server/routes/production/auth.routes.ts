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
  checkPasswordAgainstPolicy,
  getPasswordPolicy,
  passwordPolicyErrorMessage,
  validateNewPassword,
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
  hubCredentialChange,
  hubCredentialForgot,
  hubCredentialVerify,
  isHubCredentialConfigured,
  normalizeHubIdentifier,
  provisionIdentityBestEffort,
  type HubIdentity,
} from '../../services/HubCredentialService.js';
import {
  bumpTokenVersion,
  deriveHubLeadflowRole,
  identitySchema,
  isHubDeactivated,
  syncHubAccessFromIdentity,
  upsertHubAccessDefault,
} from '../../services/HubAccessService.js';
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
   IDENTITY UNIFICATION (072, Mahadi 2026-12-09)
   One password everywhere: verify/change/forgot delegate to the
   LH credential RPCs; local bcrypt is a flagged fallback only
   (ADMIN master, legacy/local accounts, RPC unavailable — never
   a bypass of an authoritative LH invalid/locked/inactive answer
   for a unified user).
==================================================================== */

function isAdminRoleCode(role: unknown): boolean {
  const code = normalizeRole(String(role || ''));
  return code === 'ADMIN' || code === 'SUPERADMIN';
}

/** The identifier LeadFlow presents to the LH RPCs for a known row. */
function hubIdentifierForUser(user: any, fallback: string): string {
  return String(user?.field_code || user?.payroll_id || user?.official_email || user?.employee_id || fallback || '').trim();
}

/**
 * After a successful unified verify/change: classify the account
 * unified, sync must-change, refresh the Hub floor, and revoke
 * older sessions when the credential changed in another app
 * (credential_updated_at moved). Returns the token_version the
 * new session must carry.
 */
async function syncUnifiedIdentity(
  pool: { query: Function },
  user: any,
  identity: HubIdentity,
  mustChange: boolean,
  source: string
): Promise<number> {
  let tv = Number(user?.token_version) || 0;
  try {
    const schema = await identitySchema(pool as any);
    if (schema.tokenVersion) {
      const stored = user?.credential_updated_at
        ? new Date(user.credential_updated_at).toISOString()
        : null;
      const incoming = identity.credential_updated_at
        ? new Date(identity.credential_updated_at).toISOString()
        : null;
      if (stored && incoming && stored !== incoming) {
        // Changed in LH / Agent Hub since this device last
        // verified: every older LeadFlow session dies.
        const bumped = await bumpTokenVersion(user.id, {
          credentialSource: 'unified',
          credentialUpdatedAt: incoming,
        });
        if (bumped !== null) tv = bumped;
      } else {
        await pool.query(
          `UPDATE users SET credential_source = 'unified',
                  credential_updated_at = COALESCE($2::timestamptz, credential_updated_at),
                  updated_at = NOW()
            WHERE id = $1`,
          [user.id, incoming]
        );
      }
    }
    await pool.query(
      `UPDATE users SET must_change_password = $2, updated_at = NOW() WHERE id = $1`,
      [user.id, mustChange]
    ).catch(() => undefined);
    if (!mustChange) {
      await pool.query(`UPDATE users SET password_is_temp = FALSE WHERE id = $1`, [user.id])
        .catch(() => undefined);
    }
  } catch (error: any) {
    console.warn('[identity] unified sync bookkeeping failed:', error?.message || error);
  }
  await syncHubAccessFromIdentity(user.id, user.employee_id, identity, source, user.role_code);
  return tv;
}

/**
 * Auto-provision a LeadFlow row for a person who exists in the
 * shared store / Hub but not yet in LeadFlow (created in another
 * app). Role derives from the Hub default; the local password is
 * a random locked hash — the credential lives in LH. Returns the
 * fresh USER_SELECT row or null.
 */
async function provisionLeadFlowUserFromIdentity(
  pool: { query: Function },
  identity: HubIdentity,
  mustChange: boolean
): Promise<any | null> {
  const employeeId = String(identity.payroll_employee_id || identity.employee_id || '').trim().toUpperCase();
  if (!employeeId || !EMPLOYEE_ID_RE.test(employeeId)) return null;
  const roleCode = deriveHubLeadflowRole({
    leadflowRole: identity.leadflow_role,
    designation: identity.designation,
    hasSubordinates: identity.has_subordinates,
    roles: identity.roles,
  });
  const roleId = await resolveRoleId(roleCode);
  if (!roleId) return null;
  const lockedHash = await bcrypt.hash(`locked-${Date.now()}-${Math.random()}`, 10);
  const withIdentity = await hasIdentityColumns(pool as any);
  try {
    const inserted = withIdentity
      ? await pool.query(
          `INSERT INTO users (employee_id, full_name, email, phone, password, role_id, designation,
                              is_active, account_status, must_change_password, password_is_temp,
                              field_code, payroll_id, official_email, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,'ACTIVE',$8,$8,$9,$10,$3,NOW(),NOW())
           RETURNING id`,
          [
            employeeId,
            identity.name || employeeId,
            identity.official_email ? identity.official_email.toLowerCase() : null,
            identity.mobile || null,
            lockedHash,
            roleId,
            identity.designation || roleCode,
            mustChange,
            identity.employee_id ? String(identity.employee_id).toUpperCase() : null,
            identity.payroll_employee_id ? String(identity.payroll_employee_id).toUpperCase() : null,
          ]
        )
      : await pool.query(
          `INSERT INTO users (employee_id, full_name, email, phone, password, role_id, designation,
                              is_active, account_status, must_change_password, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE,'ACTIVE',$8,NOW(),NOW())
           RETURNING id`,
          [
            employeeId,
            identity.name || employeeId,
            identity.official_email ? identity.official_email.toLowerCase() : null,
            identity.mobile || null,
            lockedHash,
            roleId,
            identity.designation || roleCode,
            mustChange,
          ]
        );
    const fresh = await pool.query(`${USER_SELECT} WHERE u.id = $1 LIMIT 1`, [inserted.rows[0].id]);
    return fresh.rows[0] || null;
  } catch (error: any) {
    console.warn('[identity] LeadFlow auto-provision failed:', error?.message || error);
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

/**
 * GET /auth/password-policy — the live password rules, public so
 * login-adjacent screens (forgot, forced change, change password)
 * can validate instantly with the same rules the server enforces.
 * The policy itself is not secret; enforcement stays server-side.
 */
router.get('/auth/password-policy', async (_req, res) => {
  const policy = await getPasswordPolicy();
  return sendJson(res, 200, { success: true, data: policy });
});

router.post('/auth/bootstrap-admin', async (req, res) => {
  const payload = req.body || {};
  const fullName = clean(payload.fullName || payload.name);
  const employeeId = clean(payload.employeeId || payload.employee_id).toUpperCase();
  const email = clean(payload.email).toLowerCase();
  const password = String(payload.password || '');

  if (fullName.length < 3 || employeeId.length < 3 || !EMPLOYEE_ID_RE.test(employeeId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return sendJson(res, 400, {
      success: false,
      message: 'Valid full name, employee ID and email are required.',
    });
  }
  // Misconfiguration refuses before any policy answer: production
  // without a database must 503, never fall back to memory.
  if (!useDb() && !demoModeAllowed()) {
    return sendJson(res, 503, {
      success: false,
      message: 'Database is not configured. Cannot create the first admin in production.',
    });
  }
  // A1 password policy (Mahadi 2026-12-10): min length + capital/
  // small/number toggles, admin-editable — one policy for
  // bootstrap, self change, forced change, forgot and admin reset.
  const pwCheck = await validateNewPassword(password);
  if (!pwCheck.ok) {
    return sendJson(res, 400, {
      success: false,
      message: passwordPolicyErrorMessage(pwCheck),
      code: 'password_policy',
      failures: pwCheck.failures,
    });
  }

  if (!useDb()) {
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
    // compares it against. 064/069: Employee ID, email, IDRA FA Code,
    // field Code, Payroll ID and official email all name the account.
    // Email matching is case-insensitive (LOWER); codes stay exact
    // at the RPC layer (normalizeHubIdentifier).
    const withIdentity = await hasIdentityColumns(pool);
    const result = await pool.query(
      `${USER_SELECT}
       WHERE ${loginIdentifierWhere(withIdentity)}
       LIMIT 1`,
      [loginId]
    );
    perf.span('db.userLookup');
    let user = result.rows[0];

    const finishLogin = async (row: any, tv: number) => {
      void clearFailedLoginAttempts(row.id);
      void pool.query('UPDATE users SET last_login = NOW() WHERE id = $1', [row.id])
        .catch(() => undefined);
      const role = row.role_code || 'EMPLOYEE';
      const token = signToken(
        { id: row.id, employeeId: row.employee_id, role, email: row.email, name: row.full_name, tv },
        { expiresInDays: await getTokenLifetimeDays() }
      );
      logAuthLoginSuccess({ userId: row.id, role });
      perf.finish(res);
      const sessionRow = await withMembershipDepartments(pool, row);
      return sendJson(res, 200, { token, user: mapUserRow(sessionRow, sessionRow.manager_employee_id) });
    };

    // Flagged local path: ADMIN master, legacy/local accounts, and
    // the RPC-unavailable fallback. DZ-4 lockout (10 -> 30) applies
    // here; unified users inherit the shared LH 5 -> 15 lockout.
    const localLogin = async (): Promise<any> => {
      if (!user) {
        logAuthLoginFailed({ reason: 'invalid_credentials' });
        perf.finish(res);
        return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
      }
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
      return finishLogin(user, Number(user.token_version) || 0);
    };

    // ADMIN master stays on the flagged local credential until it
    // is provisioned into the shared store (break-glass).
    if (user && isAdminRoleCode(user.role_code)) {
      return localLogin();
    }

    if (isHubCredentialConfigured()) {
      const verified = await hubCredentialVerify(loginId, password);
      perf.span('auth.hubVerify');
      if (verified.available) {
        const body = verified.body;
        if (body.ok === true && body.identity) {
          const identity = body.identity as HubIdentity;
          if (!user) {
            // Created in another app: provision the LeadFlow row
            // from the shared identity instead of refusing.
            user = await provisionLeadFlowUserFromIdentity(
              pool, identity, body.must_change_credential === true
            );
            if (!user) {
              logAuthLoginFailed({ reason: 'invalid_credentials' });
              perf.finish(res);
              return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
            }
          }
          const tv = await syncUnifiedIdentity(
            pool, user, identity, body.must_change_credential === true, 'unified-login'
          );
          user.must_change_password = body.must_change_credential === true;
          return finishLogin(user, tv);
        }
        if (body.code === 'locked') {
          logAuthLoginFailed({ reason: 'account_locked' });
          perf.finish(res);
          return sendJson(res, 423, {
            success: false,
            error: 'account_locked',
            message: 'This account is temporarily locked after too many failed sign-in attempts. Please try again later.',
            lockedUntil: body.locked_until || null,
          });
        }
        if (body.code === 'inactive') {
          if (user) {
            await upsertHubAccessDefault({
              userId: user.id,
              employeeId: user.employee_id,
              leadflowRoleCode: deriveHubLeadflowRole({ designation: user.designation }),
              isActive: false,
              source: 'unified-login',
              targetRoleCode: user.role_code,
            });
          }
          logAuthLoginFailed({ reason: 'invalid_credentials' });
          perf.finish(res);
          return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
        }
        // invalid_credential: authoritative for unified users —
        // never bypass with the local hash. Legacy/local accounts
        // (not yet classified unified) still get their local check.
        if (!user || user.credential_source === 'unified') {
          logAuthLoginFailed({ reason: 'invalid_credentials' });
          perf.finish(res);
          return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
        }
        console.warn('[identity] LH verify invalid for unclassified account — flagged local fallback check');
        return localLogin();
      }
      // RPC unavailable (0127 not run / LH outage): flagged local
      // fallback so nobody is locked out by an infrastructure gap.
      console.warn(`[identity] LH credential RPC unavailable (${(verified as { reason?: string }).reason}) — flagged local fallback login`);
      return localLogin();
    }

    return localLogin();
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
 * Identity unification: an unknown Hub person is auto-provisioned
 * from the claims (role-derived Hub floor) instead of refused.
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
    let user = result.rows[0];
    if (!user) {
      // Identity unification: a Hub person with no LeadFlow row is
      // auto-provisioned from the Hub claims (role-derived floor)
      // instead of the old hub_unknown_user 401 — created in any
      // app means access in all apps. The shared-store provision
      // is best-effort (mobile may be unknown from claims alone).
      const claimName = clean(claims?.name) || sub;
      const claimRole = clean(claims?.role);
      const identity: HubIdentity = {
        employee_id: sub,
        payroll_employee_id: null,
        official_email: sub.includes('@') ? sub.toLowerCase() : null,
        name: claimName,
        mobile: '',
        designation: null,
        org_rank: null,
        tier_rank: null,
        supervisor_id: null,
        is_active: true,
        is_stub: false,
        leadflow_role: deriveHubLeadflowRole({ hubRole: claimRole }),
        agent_hub_role: claimRole || null,
        has_subordinates: false,
        roles: claimRole ? [claimRole] : [],
        credential_updated_at: null,
      };
      user = await provisionLeadFlowUserFromIdentity(pool, identity, false);
      if (user) {
        await provisionIdentityBestEffort(
          {
            employee_id: sub.includes('@') ? undefined : sub,
            full_name: claimName,
            mobile: clean(claims?.mobile || claims?.phone),
            official_email: identity.official_email || undefined,
            leadflow_role: identity.leadflow_role || undefined,
            agent_hub_role: claimRole || undefined,
          },
          'hub-exchange'
        );
        await syncHubAccessFromIdentity(user.id, user.employee_id, identity, 'hub-exchange', user.role_code);
      }
    }
    if (!user || user.is_active === false || String(user.account_status || '').toUpperCase() === 'INACTIVE') {
      logAuthLoginFailed({ reason: 'hub_unknown_user' });
      return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
    }
    if (await isHubDeactivated(user.id)) {
      logAuthLoginFailed({ reason: 'hub_deactivated' });
      return sendJson(res, 401, { success: false, message: 'Invalid credentials' });
    }
    // Refresh the Hub floor from the claim role on every entry so
    // a Hub-side role change converges without a separate sync.
    const claimRole = clean(claims?.role);
    if (claimRole) {
      await upsertHubAccessDefault({
        userId: user.id,
        employeeId: user.employee_id,
        hubRole: claimRole,
        leadflowRoleCode: deriveHubLeadflowRole({
          hubRole: claimRole,
          designation: user.designation,
        }),
        isActive: true,
        source: 'hub-exchange',
        targetRoleCode: user.role_code,
      });
    }
    const role = user.role_code || 'EMPLOYEE';
    const token = signToken(
      { id: user.id, employeeId: user.employee_id, role, email: user.email, name: user.full_name, entry: 'hub', theme, tv: Number(user.token_version) || 0 },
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


/* ------------------------------------------------------------------ */
/* Credential change delegation (identity unification)                 */
/* ------------------------------------------------------------------ */

const HUB_CHANGE_ERRORS: Record<string, { status: number; message: string }> = {
  invalid_credential: { status: 401, message: 'Current password is incorrect' },
  locked: { status: 423, message: 'This account is temporarily locked after too many failed attempts. Please try again later.' },
  inactive: { status: 401, message: 'Invalid credentials' },
  same_password: { status: 400, message: 'New password must be different from the current one.' },
  // LH-side format/policy refusals: message is built dynamically
  // in hubPolicyRejectionMessage (never PIN wording — Mahadi
  // 2026-12-10 removed the PIN track; a legacy 6-digit credential
  // still verifies, it just cannot be SET as a new password
  // unless it satisfies the live policy).
  invalid_format: { status: 400, message: 'This password does not meet the password policy.' },
  weak_password: { status: 400, message: 'This password does not meet the password policy.' },
  no_email: { status: 400, message: 'No official email is on file for this account. Please contact an administrator.' },
  email_taken: { status: 409, message: 'That official email is already in use by another account.' },
};

/**
 * Delegate a credential change to the LH store (write LH first —
 * one password everywhere). Returns a handled response payload,
 * or null when the RPC layer is unavailable and the caller must
 * apply the flagged local fallback. On success the local hash is
 * refreshed as the fallback cache, flags clear, and token_version
 * bumps so every older LeadFlow session is revoked.
 */
async function delegateCredentialChange(
  pool: { query: Function },
  user: any,
  current: string,
  newCredential: string
): Promise<{ status: number; body: Record<string, any> } | null> {
  if (!isHubCredentialConfigured() || isAdminRoleCode(user?.role_code)) return null;
  const result = await hubCredentialChange(hubIdentifierForUser(user, ''), current, newCredential);
  if (!result.available) {
    console.warn(`[identity] LH credential change unavailable (${(result as { reason?: string }).reason}) — flagged local fallback change`);
    return null;
  }
  const body = result.body;
  if (body.ok !== true) {
    const mapped = HUB_CHANGE_ERRORS[String(body.code || '')]
      || { status: 400, message: 'Password change failed. Please try again.' };
    // LH enforces its own copy of the shared policy; if it refuses
    // a password LeadFlow's policy allowed, say so plainly (EN+BN)
    // instead of a generic failure — and never bypass LH.
    const message = (body.code === 'weak_password' || body.code === 'invalid_format')
      ? await hubPolicyRejectionMessage(newCredential)
      : mapped.message;
    return { status: mapped.status, body: { success: false, message, code: body.code, lockedUntil: body.locked_until || undefined } };
  }
  const hashed = await bcrypt.hash(newCredential, 10);
  await pool.query(
    `UPDATE users SET password = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2`,
    [hashed, user.id]
  ).catch(() => undefined);
  const newTv = await bumpTokenVersion(user.id, {
    credentialSource: 'unified',
    credentialUpdatedAt: body.credential_updated_at || body.identity?.credential_updated_at || null,
    clearMustChange: true,
  });
  void clearFailedLoginAttempts(user.id);
  try { await revokeDangerZoneUnlocks(user.id); } catch { /* best-effort re-lock */ }
  if (body.identity) {
    await syncHubAccessFromIdentity(user.id, user.employee_id, body.identity, 'credential-change', user.role_code);
  }
  // Fresh token for THIS session; every older session is revoked
  // by the version bump above.
  const token = signToken(
    { id: user.id, employeeId: user.employee_id, role: user.role_code || 'EMPLOYEE', email: user.email, name: user.full_name, tv: newTv ?? (Number(user.token_version) || 0) },
    { expiresInDays: await getTokenLifetimeDays() }
  );
  return { status: 200, body: { success: true, message: 'Password updated successfully', token } };
}

/** Clear EN+BN message when the LH credential store refuses a new
 * password on policy grounds. Names LeadFlow's unmet rules when
 * there are any; when LeadFlow's policy passes but LH still
 * refuses (its copy may be stricter until sync), says exactly that. */
async function hubPolicyRejectionMessage(newCredential: string): Promise<string> {
  const check = checkPasswordAgainstPolicy(newCredential, await getPasswordPolicy());
  if (!check.ok) return passwordPolicyErrorMessage(check);
  return 'The shared sign-in service rejected this password under its password policy. Please choose a longer password with capital and small letters and a number. '
    + 'শেয়ার্ড সাইন-ইন সার্ভিস তার পাসওয়ার্ড নীতিমালায় এই পাসওয়ার্ডটি গ্রহণ করেনি। বড় ও ছোট হাতের অক্ষর ও সংখ্যাসহ আরও লম্বা পাসওয়ার্ড দিন।';
}

/**
 * POST /auth/forgot-password — identifier + DOB + new credential,
 * delegated to the LH forgot RPC (DOB checked LH-side only;
 * LeadFlow stores no DOB). Generic failure for unknown/wrong-DOB
 * (no enumeration); format refusals are named only after the DOB
 * match is proven LH-side. Success revokes LeadFlow sessions
 * (token_version bump) exactly like a change.
 */
router.post('/auth/forgot-password', async (req, res) => {
  const identifier = clean(req.body?.identifier || req.body?.employeeId || req.body?.email);
  const dobRaw = clean(req.body?.dob || req.body?.dateOfBirth);
  const newCredential = String(req.body?.newPassword || req.body?.newCredential || '');
  // Dates enter dd/mm/yyyy (Mahadi date rule); ISO also accepted.
  let dobIso = '';
  const dmy = dobRaw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  const iso = dobRaw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dmy) dobIso = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  else if (iso) dobIso = dobRaw;
  const dobDate = dobIso ? new Date(`${dobIso}T00:00:00Z`) : null;
  if (!identifier || !dobDate || Number.isNaN(dobDate.getTime()) || dobDate.toISOString().slice(0, 10) !== dobIso || !newCredential) {
    return sendJson(res, 400, { success: false, message: 'Employee ID or email, date of birth (dd/mm/yyyy) and a new password are required.' });
  }
  if (!useDb()) {
    if (!demoModeAllowed()) return sendJson(res, 503, { success: false, message: 'Database is not configured.' });
    return sendJson(res, 503, { success: false, message: 'Forgot password is not available in demo mode. Please contact an administrator.' });
  }
  if (!isHubCredentialConfigured()) {
    return sendJson(res, 503, { success: false, message: 'Forgot password is not configured yet. Please contact an administrator.' });
  }
  // Server-authoritative policy check before delegating (the
  // policy is public via GET /auth/password-policy, so naming the
  // unmet rule here leaks nothing about the account).
  const forgotCheck = await validateNewPassword(newCredential);
  if (!forgotCheck.ok) {
    return sendJson(res, 400, {
      success: false,
      message: passwordPolicyErrorMessage(forgotCheck),
      code: 'password_policy',
      failures: forgotCheck.failures,
    });
  }
  try {
    const result = await hubCredentialForgot(normalizeHubIdentifier(identifier), dobIso, newCredential);
    if (!result.available) {
      return sendJson(res, 503, { success: false, message: 'Forgot password is temporarily unavailable. Please try again later.' });
    }
    const body = result.body;
    if (body.ok !== true) {
      if (body.code === 'locked') {
        return sendJson(res, 423, {
          success: false,
          error: 'account_locked',
          message: 'Too many failed attempts. Please try again later.',
          lockedUntil: body.locked_until || null,
        });
      }
      const named = HUB_CHANGE_ERRORS[String(body.code || '')];
      if (named && body.code !== 'invalid_credential' && body.code !== 'inactive') {
        const message = (body.code === 'weak_password' || body.code === 'invalid_format')
          ? await hubPolicyRejectionMessage(newCredential)
          : named.message;
        return sendJson(res, named.status, { success: false, message, code: body.code });
      }
      // reset_failed / anything else: one generic answer.
      return sendJson(res, 400, {
        success: false,
        message: 'We could not reset the password. Please check your ID or email and date of birth, then try again.',
      });
    }
    // Success: revoke LeadFlow sessions + refresh the local
    // fallback hash; provision the row if this person only
    // existed in the shared store until now.
    const pool = getPool();
    const identity = body.identity as HubIdentity | undefined;
    let user: any = null;
    if (identity) {
      const withIdentity = await hasIdentityColumns(pool);
      const found = await pool.query(
        `${USER_SELECT} WHERE ${loginIdentifierWhere(withIdentity)} LIMIT 1`,
        [identity.employee_id || identifier]
      );
      user = found.rows[0] || await provisionLeadFlowUserFromIdentity(pool, identity, false);
    }
    if (user) {
      const hashed = await bcrypt.hash(newCredential, 10);
      await pool.query(
        `UPDATE users SET password = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2`,
        [hashed, user.id]
      ).catch(() => undefined);
      await bumpTokenVersion(user.id, {
        credentialSource: 'unified',
        credentialUpdatedAt: body.credential_updated_at || identity?.credential_updated_at || null,
        clearMustChange: true,
      });
      void clearFailedLoginAttempts(user.id);
      try { await revokeDangerZoneUnlocks(user.id); } catch { /* best-effort re-lock */ }
      if (identity) await syncHubAccessFromIdentity(user.id, user.employee_id, identity, 'forgot-password', user.role_code);
    }
    return sendJson(res, 200, { success: true, message: 'Password reset successfully. Please sign in with your new password.' });
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: 'Forgot password failed. Please try again.' });
  }
});

router.post('/auth/change-password', requireAuth, async (req, res) => {
  const { userId, currentPassword, newPassword } = req.body || {};
  if (!userId || !currentPassword || !newPassword) {
    return sendJson(res, 400, { success: false, message: 'All password fields are required' });
  }
  // A1 password policy (Mahadi 2026-12-10) — server authoritative.
  const changeCheck = await validateNewPassword(String(newPassword));
  if (!changeCheck.ok) {
    return sendJson(res, 400, { success: false, message: passwordPolicyErrorMessage(changeCheck), code: 'password_policy', failures: changeCheck.failures });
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
    const result = await pool.query(
      `SELECT u.*, r.role_code FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.id::text = $1 OR u.employee_id = $1 LIMIT 1`,
      [String(userId)]
    );
    const user = result.rows[0];
    if (!user) {
      return sendJson(res, 404, { success: false, message: 'User not found' });
    }
    // Identity unification: write through to the LH store first
    // (one password everywhere). Null = RPC unavailable / ADMIN
    // break-glass -> flagged local path below.
    const delegated = await delegateCredentialChange(pool, user, String(currentPassword), String(newPassword));
    if (delegated) return sendJson(res, delegated.status, delegated.body);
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
    const newTv = await bumpTokenVersion(user.id, { clearMustChange: true });
    // A successful change proves the password, so any lockout counter
    // on the account is cleared with it (best-effort).
    void clearFailedLoginAttempts(user.id);
    // Danger Zone re-lock trigger (DZ-0): a password change ends any
    // Danger Zone unlock the user holds. Best-effort — it must never
    // fail the password change it rides along with.
    try { await revokeDangerZoneUnlocks(user.id); } catch { /* best-effort re-lock */ }
    const token = signToken(
      { id: user.id, employeeId: user.employee_id, role: user.role_code || 'EMPLOYEE', email: user.email, name: user.full_name, tv: newTv ?? (Number(user.token_version) || 0) },
      { expiresInDays: await getTokenLifetimeDays() }
    );
    return sendJson(res, 200, { success: true, message: 'Password updated successfully', token });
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
 *   - password strength follows the admin password policy
 *     (default min 6 + capital/small/number), hashed with the existing
 *     bcrypt policy (10 rounds)
 *   - the hash update and the flag clear happen in ONE UPDATE (atomic)
 *   - no plaintext password is logged and the hash is never returned
 */
router.post('/auth/change-required-password', requireAuth, async (req: any, res) => {
  const newPassword = String(req.body?.newPassword ?? req.body?.password ?? '');
  // Identity unification: the forced change delegates to the LH
  // store, which verifies the CURRENT (temporary) credential.
  const currentPassword = String(req.body?.currentPassword ?? '');
  const forcedCheck = await validateNewPassword(newPassword);
  if (!forcedCheck.ok) {
    return sendJson(res, 400, { success: false, message: passwordPolicyErrorMessage(forcedCheck), code: 'password_policy', failures: forcedCheck.failures });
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
      `SELECT u.*, r.role_code FROM users u LEFT JOIN roles r ON r.id = u.role_id
       WHERE u.id::text = $1 OR UPPER(u.employee_id) = UPPER($2) OR UPPER(u.email) = UPPER($3)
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

    // Unified accounts change in the LH store (current = the temp
    // credential they just signed in with). A unified user without
    // a current credential cannot be delegated — ask for it.
    let delegatedToken: string | null = null;
    if (currentPassword) {
      const delegated = await delegateCredentialChange(pool, user, currentPassword, newPassword);
      if (delegated && delegated.status !== 200) {
        return sendJson(res, delegated.status, delegated.body);
      }
      delegatedToken = delegated?.body?.token || null;
    } else if (user.credential_source === 'unified' && isHubCredentialConfigured()) {
      return sendJson(res, 400, {
        success: false,
        message: 'Enter your current (temporary) password to set a new one.',
        code: 'current_password_required',
      });
    }
    if (!delegatedToken) {
      const hashed = await bcrypt.hash(newPassword, 10);
      await pool.query(
        `UPDATE users SET password = $1, must_change_password = FALSE, updated_at = NOW() WHERE id = $2`,
        [hashed, user.id]
      );
      await bumpTokenVersion(user.id, { clearMustChange: true });
    }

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
    const token = delegatedToken || signToken(
      { id: row.id, employeeId: row.employee_id, role: row.role_code || 'EMPLOYEE', email: row.email, name: row.full_name, tv: Number(row.token_version) || 0 },
      { expiresInDays: await getTokenLifetimeDays() }
    );
    return sendJson(res, 200, { success: true, data: { ...mapUserRow(row, row.manager_employee_id), token } });
  } catch (error: any) {
    return sendJson(res, dbErrorStatus(error), { success: false, message: error?.message || 'Password change failed' });
  }
});

export default router;
