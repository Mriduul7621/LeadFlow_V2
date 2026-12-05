import { query } from "../connection.js";

/**
 * 068 — Lead Targets (Phase 3 Targets, Mahadi 2026-11-21 +
 * 2026-12-05 delegation; build ordered 2026-12-06).
 * ------------------------------------------------------------------
 * Monthly, per-person ৳ premium targets, set by Manager and Admin
 * only (server-enforced in targets.routes.ts — Team Leads and
 * Employees cannot set). One row per (person, month): `period` is
 * the Asia/Dhaka calendar month as 'YYYY-MM', `target_amount` the
 * ৳ premium the person is expected to collect that month.
 *
 * Progress is never stored: achieved premium is computed live from
 * the person's converted leads (conversion date via the shared
 * fallback chain, premium from the lead's collectedNCP — the same
 * basis the Corporate summary reports on), so a target row is the
 * ONLY new state this feature needs.
 *
 * `set_by` records who set the target (Manager/Admin); it is
 * SET NULL on user deletion so the target history survives an
 * account removal. `user_id` cascades: a deleted person's targets
 * go with them (they can never be achieved or reported on again).
 *
 * Additive only: one new table + indexes, idempotent
 * (IF NOT EXISTS), no existing table or row is touched, so a
 * preview boot running this against the production database is
 * safe — the table simply appears empty.
 *
 * Registration note: 068 has no legacy-adoption sentinel (like
 * 061, 062, 064, 065, 066 and 067), so runMigrations.ts excludes
 * it from the adoption id list — an adopted legacy database still
 * runs it once afterwards.
 */
export async function up(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS lead_targets (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      period VARCHAR(7) NOT NULL,
      target_amount NUMERIC(14,2) NOT NULL,
      set_by UUID REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, period)
    )
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_lead_targets_period
      ON lead_targets (period)
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_lead_targets_user
      ON lead_targets (user_id)
  `);

  console.log("✅ 068_lead_targets migrated");
}
