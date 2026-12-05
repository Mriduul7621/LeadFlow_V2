import { query } from "../connection.js";

/**
 * 070 — RLS advisory fix (Mahadi, 2026-12-06: "RLS advisory jeta
 * korle best oita korba" — do what's best)
 * ------------------------------------------------------------------
 * The Supabase security advisor flagged public tables with Row
 * Level Security DISABLED (13 when first reported; 15 by the time
 * of this fix — lead_targets (068) and directory_sync_runs (069)
 * joined the list). With RLS off, anyone holding the project's
 * anon key (public by design) can read and write those tables
 * directly through PostgREST, bypassing every LeadFlow permission
 * and visibility rule.
 *
 * Why enabling RLS with NO policies is the correct, zero-breakage
 * fix for this app:
 *
 *   - The LeadFlow server never uses PostgREST or Supabase Auth.
 *     It connects with a direct Postgres connection
 *     (server/database/connection.ts, DATABASE_URL / POSTGRES_URL)
 *     as the `postgres` role, which carries BYPASSRLS — RLS does
 *     not apply to it, with or without policies.
 *   - Agent Hub's LeadFlow proxy reads through PostgREST with the
 *     SERVICE ROLE key (LEADFLOW_SERVICE_ROLE_KEY), which also
 *     bypasses RLS.
 *   - The browser client never talks to Supabase directly (no
 *     supabase-js, no anon key in client code) — all data flows
 *     through the LeadFlow server API, where the app's own
 *     permission/visibility engine (authz) is the gate.
 *   - The other 32 public tables already run exactly this posture
 *     (RLS enabled, no policies = deny-all for anon/authenticated)
 *     and production works. This migration brings the remaining
 *     15 in line; it deliberately does NOT add permissive policies
 *     for `authenticated`, because LeadFlow has no Supabase Auth
 *     users — such a policy could only ever be a hole.
 *
 * Idempotent and fixture-safe: each table is enabled only if it
 * exists, and ENABLE ROW LEVEL SECURITY on an already-enabled
 * table is a no-op. Safe to run from a preview boot against the
 * production database, and safe on minimal test fixtures that
 * create only a subset of the schema.
 *
 * A standalone SQL twin lives at
 * supabase/migrations/070_rls_advisory.sql for Mahadi to run in
 * the Supabase SQL editor; whichever runs first, the other is a
 * no-op. The twin also carries a verification query (expect zero
 * rows back) and the rollback statement.
 *
 * Registration note: 070 has no legacy-adoption sentinel, so
 * runMigrations.ts excludes it from the adoption id list — an
 * adopted legacy database still runs it once afterwards (like
 * 061/062/064-069).
 *
 * Standing rule from here on: every NEW public table must ship
 * with RLS enabled in its creating migration.
 */
export const RLS_ADVISORY_TABLES = [
    "roadshows",
    "roadshow_assignees",
    "roadshow_code_counters",
    "schema_migrations",
    "department_members",
    "role_templates",
    "push_subscriptions",
    "processed_followup_mutations",
    "scheduled_activity_attendees",
    "calendar_holidays",
    "danger_zone_unlocks",
    "lead_stage_rules",
    "lead_delete_requests",
    "lead_targets",
    "directory_sync_runs",
] as const;

export async function up(): Promise<void> {
    await query(`
        DO $$
        DECLARE
            t text;
        BEGIN
            FOREACH t IN ARRAY ARRAY[
                'roadshows',
                'roadshow_assignees',
                'roadshow_code_counters',
                'schema_migrations',
                'department_members',
                'role_templates',
                'push_subscriptions',
                'processed_followup_mutations',
                'scheduled_activity_attendees',
                'calendar_holidays',
                'danger_zone_unlocks',
                'lead_stage_rules',
                'lead_delete_requests',
                'lead_targets',
                'directory_sync_runs'
            ] LOOP
                IF EXISTS (
                    SELECT 1 FROM pg_tables
                     WHERE schemaname = 'public' AND tablename = t
                ) THEN
                    EXECUTE format(
                        'ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t
                    );
                END IF;
            END LOOP;
        END $$;
    `);
}
