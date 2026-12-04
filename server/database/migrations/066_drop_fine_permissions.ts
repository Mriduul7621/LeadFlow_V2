import { query } from "../connection.js";

/**
 * 066 — Drop the unenforced fine_permissions store
 * (audit Batch 5, Mahadi-approved 2026-12-04).
 * ------------------------------------------------------------------
 * Migration 036 created `fine_permissions`, a per-role
 * module/action matrix that the client's Feature-Access toggles
 * wrote through GET/POST/DELETE /api/permissions. No server gate
 * ever read it — every real authorization decision runs through the
 * canonical `permissions` × `role_permissions` matrix (edited via
 * GET/PUT /roles/:roleId/permissions, which stays untouched). The
 * store was write-only dead weight, and its endpoints are removed
 * in the same batch as this migration.
 *
 * This drops the table. It is the one deliberate exception to the
 * additive-only migration rule, explicitly approved by Mahadi
 * ("Recommendation onujayi shob koro", 2026-12-04): the table
 * carries no data anything reads, so dropping it cannot change
 * behaviour. The statement is idempotent (IF EXISTS), so a preview
 * boot running this against the production database is safe — and
 * the table simply disappears there too.
 *
 * Registration note: 066 has no legacy-adoption sentinel (like 061,
 * 062, 064 and 065), so runMigrations.ts excludes it from the
 * adoption id list — an adopted legacy database still runs it once
 * afterwards.
 */
export async function up(): Promise<void> {
    await query(`DROP TABLE IF EXISTS fine_permissions`);
}
