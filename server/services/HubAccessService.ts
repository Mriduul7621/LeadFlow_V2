/**
 * HubAccessService — the Hub-default FLOOR layer + identity
 * session bookkeeping (Mahadi, 2026-12-09).
 * ------------------------------------------------------------------
 * Agent Hub is the MASTER User Management: app-wise default
 * access comes from the Hub; LeadFlow adds extra access
 * role-wise / employee-wise on top. Mahadi's policy (tap
 * 2026-12-09 10:03): **Hub default = floor — LeadFlow cannot
 * deny below it, only add extra.**
 *
 * Effective permission = Hub floor
 *                     OR per-user override (when a row exists)
 *                     OR role grant
 *                     OR deny (fail closed).
 * Existing deny-overrides below the floor keep their data; the
 * floor wins and the effective-access screen surfaces the
 * deciding layer as `hub-default`.
 *
 * The floor lives in `hub_access_defaults` (migration 072),
 * written ONLY here (hub-exchange refresh, unified-login sync,
 * provisioning) — never by the LeadFlow admin UI. ADMIN /
 * SUPERADMIN rows are protected: sync never overwrites or
 * deactivates them (directory-sync parity).
 *
 * Everything here is probe-gated: on a database that has not run
 * migration 072 yet (minimal test fixtures, pre-deploy preview),
 * reads answer "no floor / no token_version" and behaviour is
 * exactly the pre-072 behaviour instead of 500ing.
 */
import { getPool } from '../database/connection.js';
import { DEFAULT_GRANTS } from '../../src/modules/shared/access/roleGrantDefaults.js';
import type { HubIdentity } from './HubCredentialService.js';

type PoolLike = { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> };

/* ------------------------------------------------------------------ */
/* Schema probes (once per process; test seam resets)                  */
/* ------------------------------------------------------------------ */

let identitySchemaCache: { tokenVersion: boolean; hubDefaults: boolean } | null = null;

export async function identitySchema(pool: PoolLike): Promise<{ tokenVersion: boolean; hubDefaults: boolean }> {
  if (identitySchemaCache) return identitySchemaCache;
  try {
    const cols = await pool.query(
      `SELECT COUNT(*)::int AS count FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'users'
          AND column_name IN ('token_version', 'credential_source', 'credential_updated_at')`
    );
    const tbl = await pool.query(
      `SELECT COUNT(*)::int AS count FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'hub_access_defaults'`
    );
    identitySchemaCache = {
      tokenVersion: (cols.rows[0]?.count ?? 0) >= 3,
      hubDefaults: (tbl.rows[0]?.count ?? 0) >= 1,
    };
  } catch {
    identitySchemaCache = { tokenVersion: false, hubDefaults: false };
  }
  return identitySchemaCache;
}

/** Test seam: forget the cached 072-schema probe. */
export function _resetIdentitySchemaCacheForTest(): void {
  identitySchemaCache = null;
}

/* ------------------------------------------------------------------ */
/* Hub default derivation (identity / claim -> LeadFlow floor)         */
/* ------------------------------------------------------------------ */

const DESIGNATION_ROLE: Record<string, string> = {
  RO: 'EMPLOYEE', FA: 'EMPLOYEE', SBE: 'EMPLOYEE',
  UM: 'TEAM_LEAD', RM: 'TEAM_LEAD', ASM: 'TEAM_LEAD', BM: 'TEAM_LEAD', BDM: 'TEAM_LEAD',
  AGM: 'MANAGER', DGM: 'MANAGER', GM: 'MANAGER', SM: 'MANAGER',
  BE: 'BE', BH: 'BH', CEO: 'C_LEVEL',
};

const CLAIM_ROLE: Record<string, string> = {
  employee: 'EMPLOYEE', learner: 'EMPLOYEE', agent: 'EMPLOYEE',
  team_lead: 'TEAM_LEAD', supervisor: 'TEAM_LEAD', trainer: 'TEAM_LEAD',
  manager: 'MANAGER', td_admin: 'MANAGER',
  // Hub admin confers a strong floor, never the local ADMIN
  // bypass itself — the LeadFlow ADMIN row stays the break-glass
  // master until Mahadi retires it (access audit Q6).
  admin: 'MANAGER', super_admin: 'MANAGER',
};

/**
 * The LeadFlow role_code whose default grant bundle is this
 * person's Hub floor. Explicit stored leadflow_role wins, then
 * designation, then subordinate shape, then the Hub claim role.
 */
export function deriveHubLeadflowRole(input: {
  leadflowRole?: string | null;
  designation?: string | null;
  hasSubordinates?: boolean;
  hubRole?: string | null;
  roles?: string[];
}): string {
  const explicit = String(input.leadflowRole || '').trim().toUpperCase();
  if (explicit && DEFAULT_GRANTS[explicit]) return explicit;
  const designation = String(input.designation || '').trim().toUpperCase();
  if (designation && DESIGNATION_ROLE[designation]) return DESIGNATION_ROLE[designation];
  const hubRole = String(input.hubRole || '').trim().toLowerCase();
  if (hubRole && CLAIM_ROLE[hubRole]) return CLAIM_ROLE[hubRole];
  const roles = (input.roles || []).map(r => String(r).toLowerCase());
  if (roles.includes('super_admin') || roles.includes('td_admin')) return 'MANAGER';
  if (roles.includes('trainer') || roles.includes('supervisor')) return 'TEAM_LEAD';
  return input.hasSubordinates ? 'TEAM_LEAD' : 'EMPLOYEE';
}

export function hubFloorGrantCodes(leadflowRoleCode: string): string[] {
  return [...(DEFAULT_GRANTS[leadflowRoleCode] || DEFAULT_GRANTS.EMPLOYEE)];
}

/* ------------------------------------------------------------------ */
/* Floor storage                                                       */
/* ------------------------------------------------------------------ */

/**
 * Upsert one person's Hub floor. No-op (returns false) when the
 * 072 table is absent or the person is ADMIN/SUPERADMIN
 * (protected — sync never overwrites the master rows).
 */
export async function upsertHubAccessDefault(input: {
  userId: string;
  employeeId: string;
  hubRole?: string | null;
  leadflowRoleCode: string;
  isActive: boolean;
  source: string;
  targetRoleCode?: string | null;
}): Promise<boolean> {
  const targetRole = String(input.targetRoleCode || '').toUpperCase();
  if (targetRole === 'ADMIN' || targetRole === 'SUPERADMIN') return false;
  try {
    const pool = getPool();
    const schema = await identitySchema(pool);
    if (!schema.hubDefaults) return false;
    await pool.query(
      `INSERT INTO hub_access_defaults
         (user_id, employee_id, hub_role, leadflow_role_code, grant_codes, is_active, source, synced_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, NOW(), NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         employee_id = EXCLUDED.employee_id,
         hub_role = EXCLUDED.hub_role,
         leadflow_role_code = EXCLUDED.leadflow_role_code,
         grant_codes = EXCLUDED.grant_codes,
         is_active = EXCLUDED.is_active,
         source = EXCLUDED.source,
         synced_at = NOW(),
         updated_at = NOW()`,
      [
        input.userId,
        input.employeeId,
        input.hubRole || null,
        input.leadflowRoleCode,
        JSON.stringify(hubFloorGrantCodes(input.leadflowRoleCode)),
        input.isActive,
        input.source,
      ]
    );
    return true;
  } catch (error: any) {
    console.warn('[identity] hub access default upsert failed:', error?.message || error);
    return false;
  }
}

/** Refresh the floor from an LH identity payload (verify/provision). */
export async function syncHubAccessFromIdentity(
  userId: string,
  employeeId: string,
  identity: HubIdentity,
  source: string,
  targetRoleCode?: string | null
): Promise<boolean> {
  return upsertHubAccessDefault({
    userId,
    employeeId,
    hubRole: (identity.roles || []).join(',') || null,
    leadflowRoleCode: deriveHubLeadflowRole({
      leadflowRole: identity.leadflow_role,
      designation: identity.designation,
      hasSubordinates: identity.has_subordinates,
      roles: identity.roles,
    }),
    isActive: identity.is_active !== false,
    source,
    targetRoleCode,
  });
}

/**
 * Hub deactivation state for sign-in: true only when a floor row
 * exists AND says inactive. No row / no table = not deactivated
 * (local account state decides, pre-072 behaviour).
 */
export async function isHubDeactivated(userId: string): Promise<boolean> {
  try {
    const pool = getPool();
    const schema = await identitySchema(pool);
    if (!schema.hubDefaults) return false;
    const result = await pool.query(
      `SELECT is_active FROM hub_access_defaults WHERE user_id = $1 LIMIT 1`,
      [userId]
    );
    return result.rows[0]?.is_active === false;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* token_version / credential bookkeeping                              */
/* ------------------------------------------------------------------ */

/**
 * Bump token_version (revokes every older LeadFlow JWT for the
 * person) and optionally stamp credential state. Returns the new
 * version, or null when the 072 columns are absent.
 */
export async function bumpTokenVersion(
  userId: string,
  stamp?: { credentialSource?: 'unified' | 'local'; credentialUpdatedAt?: string | null; clearMustChange?: boolean }
): Promise<number | null> {
  try {
    const pool = getPool();
    const schema = await identitySchema(pool);
    if (!schema.tokenVersion) return null;
    const result = await pool.query(
      `UPDATE users SET
         token_version = COALESCE(token_version, 0) + 1,
         credential_source = COALESCE($2, credential_source),
         credential_updated_at = COALESCE($3::timestamptz, credential_updated_at),
         must_change_password = CASE WHEN $4 THEN FALSE ELSE must_change_password END,
         updated_at = NOW()
       WHERE id = $1
       RETURNING token_version`,
      [userId, stamp?.credentialSource || null, stamp?.credentialUpdatedAt || null, stamp?.clearMustChange === true]
    );
    if (stamp?.clearMustChange) {
      // password_is_temp (069) is cleared too — the audit found it
      // was never cleared anywhere. Best-effort: a pre-069 fixture
      // without the column must not fail the revocation.
      await pool.query(`UPDATE users SET password_is_temp = FALSE WHERE id = $1`, [userId]).catch(() => undefined);
    }
    return result.rows[0] ? Number(result.rows[0].token_version) : null;
  } catch (error: any) {
    console.warn('[identity] token_version bump failed:', error?.message || error);
    return null;
  }
}
