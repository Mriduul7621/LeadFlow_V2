import { query } from "../connection.js";

/**
 * 072 — Identity unification (Mahadi, 2026-12-09).
 * ------------------------------------------------------------------
 * One password everywhere (LH credential store is the one store;
 * LeadFlow delegates verify/change/forgot/provision to the guarded
 * LH RPCs of migration 0127) + Agent Hub as MASTER User Management
 * (Hub app-wise default access is a FLOOR LeadFlow cannot deny
 * below; LeadFlow role/employee extra access adds on top).
 *
 * Additive only, idempotent:
 *   - users.token_version: bumped on every credential change /
 *     forgot / admin reset; JWTs carry it (`tv`) and requireAuth
 *     rejects a stale version, so a password change in ANY app
 *     revokes older LeadFlow sessions.
 *   - users.credential_source: 'unified' once the person's
 *     credential is verified/changed through the LH store, 'local'
 *     for flagged break-glass accounts (ADMIN master, legacy
 *     manual users, admin-reset temp). NULL = not yet classified;
 *     login classifies on first successful unified verify.
 *   - users.credential_updated_at: last LH credential_updated_at
 *     seen at verify; a different value at a later verify means
 *     the credential changed in another app → token_version bump.
 *   - hub_access_defaults: the Hub-default FLOOR layer, written
 *     ONLY by hub-exchange refresh / identity sync (never by the
 *     LeadFlow admin UI). grant_codes is the LeadFlow permission
 *     code set the Hub default allows; is_active=false is a Hub
 *     deactivation that reaches LeadFlow sign-in. ADMIN/SUPERADMIN
 *     rows are protected in code (never overwritten/deactivated
 *     by sync), same as directory sync.
 *
 * Preview boot runs this against the production database: two
 * nullable/defaulted columns + one empty table, no existing row
 * or behaviour changes until code paths write them. RLS enabled
 * on the new table (070 standing rule).
 *
 * Registration note: no legacy-adoption sentinel (like 061-071),
 * so runMigrations.ts excludes it from the adoption id list.
 */
export async function up(): Promise<void> {
  await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0`);
  await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS credential_source VARCHAR(20)`);
  await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS credential_updated_at TIMESTAMPTZ`);
  await query(`
    CREATE TABLE IF NOT EXISTS hub_access_defaults (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      employee_id VARCHAR(100) NOT NULL,
      hub_role VARCHAR(50),
      leadflow_role_code VARCHAR(50),
      grant_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      source VARCHAR(30) NOT NULL DEFAULT 'hub-exchange',
      synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hub_access_defaults_employee
      ON hub_access_defaults (UPPER(employee_id))
  `);
  await query(`ALTER TABLE hub_access_defaults ENABLE ROW LEVEL SECURITY`);
  console.log("✅ 072_identity_unification migrated");
}
