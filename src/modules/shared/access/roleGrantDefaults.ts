/**
 * roleGrantDefaults.ts
 * ------------------------------------------------------------------
 * ONE table for "what does a standard role hold by default".
 *
 * Why it lives here (and not in server/database): two layers need the
 * SAME answer, and before this file they each had their own copy —
 *
 *   1. the database bootstrap (migration 045 + the fresh-install seed)
 *      writes these grants into `role_permissions`, and
 *   2. the client's static route fallback (src/layouts/featureRouteAccess.ts)
 *      decides which pages a role may open before any matrix loads.
 *
 * The copies drifted: the database granted MANAGER and TEAM_LEAD
 * `reports.view`, while the client's report-page list (ADMIN/RO/RM/CEO)
 * hid those very pages from them — the same user, two answers. F16 §3.3.
 * Deriving the client fallback from this table (via
 * `rolesWithDefaultGrant`) makes the two layers structurally unable to
 * disagree: an admin who wants a different default edits Roles & Access,
 * which writes `menuAccess` and overrides this fallback per role.
 *
 * This module is deliberately dependency-free so it is safe to import
 * from both the browser bundle and the server runtime graph.
 */

/**
 * Field executive — a frontline seller works their own pipeline.
 *
 * Enterprise Preview (2026-11-19): `reports.view` is now part of the
 * field default. The sample's Agent nav carries MY PERFORMANCE →
 * Performance (/execution-intelligence) and NCP Progress
 * (/ncp-progress), and both pages are gated on the canonical
 * `reports.view` grant (the server permission sheet maps their
 * feature codes onto it, and the client route fallback derives its
 * insight list from this table). Without the grant the agent's own
 * performance pages would be closed to them. The grant is READ-only
 * and own-scope: the endpoints still return only the caller's own
 * leads, and an admin can revoke it per role from Roles & Access.
 */
const FIELD_EXEC = [
  'dashboard.view',
  'leads.view', 'leads.create', 'leads.edit',
  'campaigns.view', 'products.view',
  'roadshows.view', 'notifications.view',
  'reports.view',
];

/** Team lead — runs a downline: assignment + team reads. (`reports.view` comes via FIELD_EXEC since 2026-11-19.) */
const TEAM_LEAD = [
  ...FIELD_EXEC,
  'leads.assign',
  'roadshows.create', 'roadshows.edit',
  'teams.view',
];

/** Manager — oversees full teams, transfers and exports. */
const MANAGER = [
  ...TEAM_LEAD,
  'leads.transfer', 'leads.export',
  'users.view', 'departments.view',
  'roadshows.report', 'audit.view',
];

/** Executive — organization-wide read view. */
const EXECUTIVE = [
  'dashboard.view', 'leads.view',
  'reports.view', 'users.view', 'roles.view',
  'teams.view', 'departments.view', 'audit.view',
  'campaigns.view', 'products.view',
  'roadshows.view', 'roadshows.report',
  'notifications.view',
];

/**
 * role_code -> permission codes. Legacy codes (RO/RM/ASM/BDM/BE/BH) map to
 * the closest modern equivalent so pre-rename databases behave the same.
 * Codes absent from this table (custom roles) are intentionally skipped —
 * a custom role starts with zero grants and the admin configures it.
 */
export const DEFAULT_GRANTS: Record<string, string[]> = {
  CEO: EXECUTIVE,
  // C_LEVEL (Mahadi 2026-12-06): CEO-type designations needing a
  // full-organisation data VIEW. The EXECUTIVE set is read-only —
  // org-wide visibility with no write widening.
  C_LEVEL: EXECUTIVE,
  BH: EXECUTIVE,
  MANAGER: MANAGER,
  SM: MANAGER,
  // RM is a first-line supervisor (DownTeam), not a department manager.
  // Keep its actions aligned with TEAM_LEAD; do not grant transfer/export/audit.
  // (Migration 061 narrows existing RM matrices that still hold the old
  // Manager defaults; manually curated matrices are left untouched.)
  RM: TEAM_LEAD,
  TEAM_LEAD: TEAM_LEAD,
  BDM: TEAM_LEAD,
  ASM: TEAM_LEAD,
  EMPLOYEE: FIELD_EXEC,
  SBE: FIELD_EXEC,
  BE: FIELD_EXEC,
  RO: FIELD_EXEC,
};

/**
 * role_code -> data visibility. Only applied while the value is still 'Own'.
 *
 * Organogram fix (2026-11): RM (Relationship Manager) is the FIRST-LINE
 * supervisor — it manages its own downline of ROs, not the whole
 * department — so its default is 'DownTeam', not 'FullTeam'. RO
 * (Relationship Officer) is the base field agent and, like EMPLOYEE /
 * SBE / BE, has NO entry here: its default stays 'Own'. MANAGER / SM
 * remain the department-wide roles ('FullTeam'); CEO / BH stay
 * 'Organization'. Existing databases whose RM/RO rows already hold the
 * old written defaults are narrowed by migration 052, which only moves
 * rows still holding the exact old default value.
 */
export const DEFAULT_VISIBILITY: Record<string, string> = {
  CEO: 'Organization',
  C_LEVEL: 'Organization',
  BH: 'Organization',
  MANAGER: 'FullTeam',
  SM: 'FullTeam',
  RM: 'DownTeam',
  TEAM_LEAD: 'DownTeam',
  BDM: 'DownTeam',
  ASM: 'DownTeam',
};

/**
 * Every standard role code that the DEFAULT table grants `permissionCode`.
 * ADMIN/SUPERADMIN are deliberately excluded: they bypass every check and
 * are never described by this table.
 */
export function rolesWithDefaultGrant(permissionCode: string): string[] {
  return Object.entries(DEFAULT_GRANTS)
    .filter(([, codes]) => codes.includes(permissionCode))
    .map(([roleCode]) => roleCode);
}
