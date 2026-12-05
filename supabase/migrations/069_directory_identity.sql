-- 069 — Directory identity (Mahadi, 2026-12-06)
-- LeadFlow follows the Employee Directory sheet for user creation.
-- Idempotent: safe to run more than once, and a no-op if the app's
-- own migration 069 (server/database/migrations) already ran.
-- NO password values live in this file. The directory temporary
-- password is set by Mahadi in the LeadFlow Vercel env as
-- DIRECTORY_TEMP_PASSWORD (never in chat/files).

ALTER TABLE users ADD COLUMN IF NOT EXISTS field_code VARCHAR(30);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_field_code ON users (field_code);

ALTER TABLE users ADD COLUMN IF NOT EXISTS payroll_id VARCHAR(30);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_payroll_id ON users (payroll_id);

ALTER TABLE users ADD COLUMN IF NOT EXISTS official_email VARCHAR(150);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_official_email ON users (LOWER(official_email));

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_is_temp BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS directory_source VARCHAR(40);
ALTER TABLE users ADD COLUMN IF NOT EXISTS synced_at TIMESTAMP;

-- Field-force rows often have no official email; auto-create must
-- not invent one. Existing values and the UNIQUE constraint stay.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'users' AND column_name = 'email' AND is_nullable = 'NO'
    ) THEN
        ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
    END IF;
END $$;

-- C_LEVEL role: full-organisation data VIEW (read scope only).
-- Guarded on a non-empty roles table: on a fresh install the roles
-- seed creates every default role (incl. C_LEVEL) and only runs
-- while the table is empty — inserting here first would suppress it.
INSERT INTO roles (role_code, role_name, hierarchy_level, description, is_active, created_at, updated_at)
SELECT 'C_LEVEL', 'C Level', 1, 'Executive oversight — full-organisation data view', TRUE, NOW(), NOW()
 WHERE EXISTS (SELECT 1 FROM roles)
ON CONFLICT (role_code) DO NOTHING;

UPDATE roles
   SET data_visibility = 'Organization', updated_at = NOW()
 WHERE UPPER(role_code) = 'C_LEVEL'
   AND COALESCE(data_visibility, 'Own') = 'Own';

INSERT INTO permissions (permission_code, module_name, action_name, description)
VALUES ('users.directory_sync', 'Users', 'DIRECTORY_SYNC',
        'Run the Employee Directory sheet sync (auto-create/update users from the directory).')
ON CONFLICT (permission_code) DO NOTHING;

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
);
CREATE INDEX IF NOT EXISTS idx_directory_sync_runs_started ON directory_sync_runs (started_at DESC);
