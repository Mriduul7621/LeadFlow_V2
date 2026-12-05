-- 070 — RLS advisory fix (Mahadi, 2026-12-06)
-- Enables Row Level Security on the 15 public tables the Supabase
-- security advisor flagged as RLS-disabled. No policies are added:
-- with RLS on and no policy, the anon/authenticated roles (i.e.
-- anyone using the public anon key through PostgREST) get
-- deny-all, which is exactly the posture the other 32 public
-- tables already run.
--
-- This cannot break the app:
--   * The LeadFlow server connects directly to Postgres as the
--     `postgres` role (BYPASSRLS) — RLS does not apply to it.
--   * Agent Hub's LeadFlow proxy uses the service-role key,
--     which also bypasses RLS.
--   * The browser never talks to Supabase directly.
--
-- Idempotent: safe to run more than once, and a no-op if the app's
-- own migration 070 (server/database/migrations) already ran.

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

-- Verification (run after the block above — expect ZERO rows):
--   SELECT tablename FROM pg_tables
--    WHERE schemaname = 'public' AND rowsecurity = false;
--
-- Rollback (only if something unexpected breaks — reopens the
-- advisory hole, so treat as emergency-only):
--   ALTER TABLE public.<table> DISABLE ROW LEVEL SECURITY;
