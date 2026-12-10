import { query } from "../connection.js";

/**
 * 074 — Password policy, no PIN box (Mahadi, 2026-12-10).
 * ------------------------------------------------------------------
 * Regular password everywhere; the 6-digit PIN track is removed
 * from the UI and from new-password acceptance (an existing
 * 6-digit credential still signs in as a password — verification
 * is untouched). New passwords follow an admin-editable policy:
 * minimum length (default 6) + capital / small / number toggles
 * (on = must include, off = optional; all three on by default).
 *
 * Storage: one singleton row in `password_policy` — the shared
 * shape Agent Hub / Learning Hub implement identically so the
 * policy can sync across apps later:
 *   { min_length, require_uppercase, require_lowercase,
 *     require_number, version, updated_by, updated_at }
 * The Danger Zone security-policy editor writes it (and mirrors
 * into the SecurityPolicy options row for the other DZ fields);
 * enforcement reads this table first.
 *
 * Seed preserves an admin-set minimum already stored in the
 * SecurityPolicy options row (never silently weakens it to 6);
 * toggles seed ON per Mahadi's default. Additive + idempotent,
 * RLS enabled (070 standing rule). Preview boot runs this against
 * production: one new table + one seed row, no existing row or
 * credential changes; existing passwords are NOT invalidated —
 * the policy applies to the next password set only.
 *
 * Registration note: no legacy-adoption sentinel (like 061-073),
 * so runMigrations.ts excludes it from the adoption id list.
 */
export async function up(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS password_policy (
      id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
      min_length INTEGER NOT NULL DEFAULT 6,
      require_uppercase BOOLEAN NOT NULL DEFAULT TRUE,
      require_lowercase BOOLEAN NOT NULL DEFAULT TRUE,
      require_number BOOLEAN NOT NULL DEFAULT TRUE,
      version INTEGER NOT NULL DEFAULT 1,
      updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`ALTER TABLE password_policy ENABLE ROW LEVEL SECURITY`);
  // Seed once: keep an admin-set minimum from the DZ options row
  // when present (clamped to the code bounds 5-32), else 6.
  await query(`
    DO $$
    DECLARE seed_min INTEGER := 6;
    BEGIN
      IF to_regclass('public.options') IS NOT NULL THEN
        SELECT LEAST(32, GREATEST(5, COALESCE(NULLIF(meta->>'passwordMinLength', '')::integer, 6)))
          INTO seed_min
          FROM options
         WHERE field_key = 'SecurityPolicy' AND option_value = 'config'
         LIMIT 1;
        seed_min := COALESCE(seed_min, 6);
      END IF;
      INSERT INTO password_policy (id, min_length, require_uppercase, require_lowercase, require_number, version)
      VALUES (1, seed_min, TRUE, TRUE, TRUE, 1)
      ON CONFLICT (id) DO NOTHING;
    END $$
  `);
}
