import { query } from "../connection.js";

/**
 * 069 — Directory identity (Mahadi, 2026-12-06)
 * ------------------------------------------------------------------
 * LeadFlow follows the Employee Directory sheet (SLI_Retail Sales
 * Dashboard) for user creation, standalone and via Agent Hub alike
 * (unified-identity-design.md, Addendum 4). One person may carry up
 * to three identifiers — field Code, Payroll Employee ID, official
 * email — and ANY of them must work at login.
 *
 * Additive only, idempotent (IF NOT EXISTS / ON CONFLICT), safe to
 * run on the production database from a preview boot:
 *
 *   - users.field_code      VARCHAR(30) UNIQUE (nullable)
 *     Recruitment Database `Code` (the field-force code; the same
 *     value LH and Agent Hub key on).
 *   - users.payroll_id      VARCHAR(30) UNIQUE (nullable)
 *     Payroll Employee Code (Payroll Code Map / RBM Directory /
 *     Other Departments).
 *   - users.official_email  VARCHAR(150) + unique index on LOWER()
 *     Official email from the Identity Map. Kept SEPARATE from the
 *     legacy `email` column so an admin-edited contact email can
 *     never silently change a login identity (and vice versa).
 *   - users.email DROP NOT NULL — field-force rows often have no
 *     official email; auto-create must not invent one. Existing
 *     rows keep their values; UNIQUE still allows many NULLs.
 *   - users.password_is_temp BOOLEAN NOT NULL DEFAULT FALSE —
 *     TRUE while the account still holds the directory temporary
 *     password (set from the DIRECTORY_TEMP_PASSWORD env var at
 *     sync time, never stored in code). A later sync may re-issue
 *     the temp password ONLY while this is TRUE and the user has
 *     never logged in; an existing credential is never reset.
 *   - users.directory_source VARCHAR(40) + users.synced_at —
 *     'sheet-sync' marks directory-managed rows (the only rows a
 *     sync may deactivate when they vanish from the sheet).
 *   - roles: C_LEVEL ('C Level', level 1, data_visibility
 *     'Organization') — CEO-type designations needing a
 *     full-organisation data VIEW (Mahadi's role model, Addendum
 *     2). Read scope only: the role's default grants are the
 *     EXECUTIVE read set (roleGrantDefaults), no write widening.
 *     Visibility is only moved while it still holds 'Own', like
 *     every other default (migration 045 rule).
 *   - permissions: 'users.directory_sync' definition (063 pattern;
 *     NO default grants — ADMIN bypasses, others need a grant).
 *   - directory_sync_runs — one row per sync run (counts + status),
 *     the audit trail the admin panel reads back.
 *
 * Registration note: 069 has no legacy-adoption sentinel, so
 * runMigrations.ts excludes it from the adoption id list — an
 * adopted legacy database still runs it once afterwards (like
 * 061/062/064-068).
 *
 * A standalone SQL twin lives at
 * supabase/migrations/069_directory_identity.sql for Mahadi to run
 * in the Supabase SQL editor; whichever runs first, the other is a
 * no-op.
 */
export async function up(): Promise<void> {
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS field_code VARCHAR(30)`);
    await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_field_code ON users (field_code)`);

    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS payroll_id VARCHAR(30)`);
    await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_payroll_id ON users (payroll_id)`);

    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS official_email VARCHAR(150)`);
    await query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_official_email ON users (LOWER(official_email))`);

    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_is_temp BOOLEAN NOT NULL DEFAULT FALSE`);
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS directory_source VARCHAR(40)`);
    await query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS synced_at TIMESTAMP`);

    // Field-force directory rows often carry no official email; the
    // legacy NOT NULL would force the sync to invent addresses.
    // Dropping NOT NULL keeps every existing value and the UNIQUE
    // constraint (PostgreSQL unique allows any number of NULLs).
    const emailNullable = await query<{ is_nullable: string }>(
        `SELECT is_nullable FROM information_schema.columns
          WHERE table_name = 'users' AND column_name = 'email'`
    );
    if (emailNullable.rows[0]?.is_nullable === 'NO') {
        await query(`ALTER TABLE users ALTER COLUMN email DROP NOT NULL`);
    }

    // C_LEVEL role (org-wide read view). Created here so an existing
    // database gains it at migration time; fresh installs get it
    // from the roles seed instead. The insert is skipped while the
    // roles table is still empty: seedRoles() only seeds an empty
    // table, so inserting C_LEVEL here on a fresh install would
    // suppress the seed and leave the database with no ADMIN role.
    // Visibility moves only from 'Own'. `description` exists on the
    // live roles table but is guarded so the migration also runs
    // against older/minimal shapes.
    const rolesCount = await query<{ count: number }>(
        `SELECT COUNT(*)::int AS count FROM roles`
    );
    if ((rolesCount.rows[0]?.count ?? 0) > 0) {
        const hasDescriptionColumn = await query<{ exists: boolean }>(
            `SELECT EXISTS (
                 SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'roles' AND column_name = 'description'
             ) AS exists`
        );
        if (hasDescriptionColumn.rows[0]?.exists) {
            await query(
                `INSERT INTO roles (role_code, role_name, hierarchy_level, description, is_active, created_at, updated_at)
                 VALUES ('C_LEVEL', 'C Level', 1, 'Executive oversight — full-organisation data view', TRUE, NOW(), NOW())
                 ON CONFLICT (role_code) DO NOTHING`
            );
        } else {
            await query(
                `INSERT INTO roles (role_code, role_name, hierarchy_level, is_active, created_at, updated_at)
                 VALUES ('C_LEVEL', 'C Level', 1, TRUE, NOW(), NOW())
                 ON CONFLICT (role_code) DO NOTHING`
            );
        }
    }
    const hasVisibilityColumn = await query<{ exists: boolean }>(
        `SELECT EXISTS (
             SELECT 1 FROM information_schema.columns
              WHERE table_name = 'roles' AND column_name = 'data_visibility'
         ) AS exists`
    );
    if (hasVisibilityColumn.rows[0]?.exists) {
        await query(
            `UPDATE roles
                SET data_visibility = 'Organization', updated_at = NOW()
              WHERE UPPER(role_code) = 'C_LEVEL'
                AND COALESCE(data_visibility, 'Own') = 'Own'`
        );
    }

    await query(
        `INSERT INTO permissions (permission_code, module_name, action_name, description)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (permission_code) DO NOTHING`,
        [
            "users.directory_sync",
            "Users",
            "DIRECTORY_SYNC",
            "Run the Employee Directory sheet sync (auto-create/update users from the directory).",
        ]
    );

    await query(`
        CREATE TABLE IF NOT EXISTS directory_sync_runs (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            source VARCHAR(40) NOT NULL DEFAULT 'sheet-sync',
            status VARCHAR(20) NOT NULL,
            created_count INTEGER NOT NULL DEFAULT 0,
            updated_count INTEGER NOT NULL DEFAULT 0,
            deactivated_count INTEGER NOT NULL DEFAULT 0,
            skipped_count INTEGER NOT NULL DEFAULT 0,
            warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
            error_message TEXT,
            started_at TIMESTAMP NOT NULL DEFAULT NOW(),
            finished_at TIMESTAMP
        )
    `);
    await query(`CREATE INDEX IF NOT EXISTS idx_directory_sync_runs_started ON directory_sync_runs (started_at DESC)`);

    console.log("✅ 069_directory_identity migrated");
}

export async function down(): Promise<void> {
    await query(`DROP TABLE IF EXISTS directory_sync_runs`);
    await query(`DELETE FROM permissions WHERE permission_code = 'users.directory_sync'`);
    await query(`DROP INDEX IF EXISTS idx_users_field_code`);
    await query(`DROP INDEX IF EXISTS idx_users_payroll_id`);
    await query(`DROP INDEX IF EXISTS idx_users_official_email`);
    await query(`ALTER TABLE users DROP COLUMN IF EXISTS field_code`);
    await query(`ALTER TABLE users DROP COLUMN IF EXISTS payroll_id`);
    await query(`ALTER TABLE users DROP COLUMN IF EXISTS official_email`);
    await query(`ALTER TABLE users DROP COLUMN IF EXISTS password_is_temp`);
    await query(`ALTER TABLE users DROP COLUMN IF EXISTS directory_source`);
    await query(`ALTER TABLE users DROP COLUMN IF EXISTS synced_at`);
    // email NOT NULL and the C_LEVEL role row are deliberately NOT
    // reverted: rows created while email was nullable would violate
    // a restored NOT NULL, and a role row may already be assigned.
}
