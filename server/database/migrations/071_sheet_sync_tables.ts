import { query } from "../connection.js";

/**
 * 071 — Sheet sync tables (Mahadi, 2026-12-09: automated Google
 * Sheet → DB sync).
 * ------------------------------------------------------------------
 * The two sheet datasets LeadFlow consumes today — policy-lookup
 * rows ('Due and Lapse Policy List' + the New PR rows of
 * 'PR Database') and the 'Corporate Clients' master — are mirrored
 * into these tables by SheetSyncService, so reads are served from
 * LeadFlow's own Postgres (fast, realtime after a change check)
 * instead of a live Sheets API call on every lookup/search.
 *
 * These are SYNC-OWNED tables: the sync replaces their contents
 * wholesale inside one transaction and NOTHING else writes them.
 * User-edited data (leads incl. their corporate code/name
 * snapshots, users, targets, …) lives in other tables and is
 * never touched by sync.
 *
 * sheet_sync_policies mirrors exactly the fields the policy
 * lookup returns today (MatchedPolicy in PolicyLookupService) —
 * no extra sheet columns (e.g. policy-owner name) are stored.
 * `row_order` preserves sheet order so first-match semantics are
 * identical to the live read; `pr_date_raw` preserves the PR
 * Database's earliest-New-PR tie-break ordering.
 *
 * sheet_sync_state is one row per spreadsheet: the Drive
 * modifiedTime last synced, when the last successful sync ran,
 * row counts, whether the Corporate Clients tab was readable,
 * and the last sync error (reads keep serving last-good data).
 *
 * Additive only: three new tables + indexes, idempotent
 * (IF NOT EXISTS), no existing table or row is touched, so a
 * preview boot running this against the production database is
 * safe — the tables simply appear empty and the first read (or
 * the daily cron) performs the initial sync. Until a sync has
 * succeeded, read paths fall back to the live sheet read.
 *
 * RLS is enabled on all three tables in this creating migration
 * (the standing rule from 070: server connects as postgres /
 * service role, both BYPASSRLS; anon/authenticated get deny-all).
 *
 * Registration note: 071 has no legacy-adoption sentinel (like
 * 061-070), so runMigrations.ts excludes it from the adoption id
 * list — an adopted legacy database still runs it once afterwards.
 */
export async function up(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS sheet_sync_policies (
      id BIGSERIAL PRIMARY KEY,
      source VARCHAR(20) NOT NULL,
      row_order INTEGER NOT NULL,
      policy_no VARCHAR(100) NOT NULL DEFAULT '',
      policy_no_lower VARCHAR(100) NOT NULL DEFAULT '',
      proposal_no VARCHAR(100),
      proposal_no_lower VARCHAR(100),
      product_name TEXT NOT NULL DEFAULT '',
      sum_assured NUMERIC(14,2),
      collected_ncp NUMERIC(14,2),
      term VARCHAR(50),
      pay_mode VARCHAR(50),
      fa_code VARCHAR(50),
      comm_date VARCHAR(50),
      pr_date_raw VARCHAR(50),
      is_term_policy BOOLEAN NOT NULL DEFAULT FALSE,
      synced_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_sheet_sync_policies_policy_no
      ON sheet_sync_policies (policy_no_lower)
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_sheet_sync_policies_proposal_no
      ON sheet_sync_policies (proposal_no_lower)
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS sheet_sync_corporate_clients (
      id BIGSERIAL PRIMARY KEY,
      row_order INTEGER NOT NULL,
      code VARCHAR(50) NOT NULL,
      code_lower VARCHAR(50) NOT NULL,
      name VARCHAR(300) NOT NULL DEFAULT '',
      synced_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_sheet_sync_corporate_code
      ON sheet_sync_corporate_clients (code_lower)
  `);
  await query(`
    CREATE TABLE IF NOT EXISTS sheet_sync_state (
      sheet_id VARCHAR(200) PRIMARY KEY,
      -- TIMESTAMPTZ, not TIMESTAMP: these two are compared as
      -- instants (Drive version vs stored version; mirror age),
      -- and a TIMESTAMP written by NOW()/a Date param shifts by
      -- the DB session timezone, which would hide sheet changes
      -- for hours under a non-UTC session. TIMESTAMPTZ stores the
      -- true instant in every timezone.
      drive_modified_time TIMESTAMPTZ,
      last_synced_at TIMESTAMPTZ,
      last_checked_at TIMESTAMP,
      policy_row_count INTEGER NOT NULL DEFAULT 0,
      corporate_row_count INTEGER NOT NULL DEFAULT 0,
      corporate_available BOOLEAN NOT NULL DEFAULT FALSE,
      last_error TEXT,
      last_error_at TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  // 070 standing rule: every new public table ships with RLS on.
  await query(`ALTER TABLE sheet_sync_policies ENABLE ROW LEVEL SECURITY`);
  await query(`ALTER TABLE sheet_sync_corporate_clients ENABLE ROW LEVEL SECURITY`);
  await query(`ALTER TABLE sheet_sync_state ENABLE ROW LEVEL SECURITY`);

  console.log("✅ 071_sheet_sync_tables migrated");
}
