import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';
import { up as migrate070, RLS_ADVISORY_TABLES } from '../database/migrations/070_rls_advisory.js';

/**
 * RLS advisory fix (migration 070, Mahadi 2026-12-06)
 * ------------------------------------------------------------------
 * The Supabase security advisor flagged 15 public tables with Row
 * Level Security disabled (13 when first reported; lead_targets
 * (068) and directory_sync_runs (069) joined later). With RLS off,
 * the public anon key can read/write them via PostgREST, bypassing
 * every LeadFlow permission rule.
 *
 * The fix enables RLS with NO policies (deny-all for
 * anon/authenticated) — the same posture the other 32 public
 * tables already run. It cannot break the app: the server connects
 * directly as `postgres` (BYPASSRLS), Agent Hub's proxy uses the
 * service-role key (BYPASSRLS), and the browser never talks to
 * Supabase directly.
 *
 * Pins:
 *   1. 070 is registered as the tail (after 069) and excluded from
 *      legacy adoption; the SQL twin exists and names every table.
 *   2. up() enables RLS on all 15 tables, creates NO policies, and
 *      is idempotent (runs twice cleanly).
 *   3. The server path is unaffected: the pool (superuser, like the
 *      production `postgres` role) still reads and writes freely.
 *   4. A non-superuser role with table grants (the anon-key
 *      equivalent) sees ZERO rows and cannot insert — the hole is
 *      actually closed, not just relabelled.
 *   5. up() is fixture-safe: tables that don't exist are skipped.
 */

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

describe('RLS advisory fix (migration 070)', () => {
  let pool: any;

  before(async () => {
    process.env.DATABASE_URL = ['postgres', '://', 'test', ':test', '@localhost', '/test'].join('');
    process.env.NODE_ENV = 'test';

    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);

    // Minimal stand-ins for the 15 flagged tables (070 only cares
    // that they exist). schema_migrations gets its real shape
    // because the migration runner writes to it in production.
    for (const t of RLS_ADVISORY_TABLES) {
      if (t === 'schema_migrations') {
        await pool.query(
          `CREATE TABLE IF NOT EXISTS schema_migrations (
             id VARCHAR(120) PRIMARY KEY,
             applied_at TIMESTAMP DEFAULT NOW()
           )`,
        );
      } else {
        await pool.query(
          `CREATE TABLE IF NOT EXISTS ${t} (
             id SERIAL PRIMARY KEY,
             note TEXT
           )`,
        );
      }
    }
    await pool.query(`INSERT INTO roadshows (note) VALUES ('fixture-roadshow')`);
    await pool.query(`INSERT INTO lead_targets (note) VALUES ('fixture-target')`);

    // The REAL migration 070 — twice, to pin idempotency.
    await migrate070();
    await migrate070();
  });

  after(async () => {
    await closePool();
    _resetPoolsForTest();
    resetPGlite();
  });

  it('070 is registered after 069 (071 is the tail now) and excluded from legacy adoption', async () => {
    const { MIGRATION_IDS } = await import('../database/runMigrations.js');
    assert.ok(MIGRATION_IDS.includes('070_rls_advisory'));
    assert.ok(
      MIGRATION_IDS.indexOf('070_rls_advisory') > MIGRATION_IDS.indexOf('069_directory_identity'),
      '070 must come after 069',
    );
    assert.equal(MIGRATION_IDS[MIGRATION_IDS.length - 1], '072_identity_unification');
    const runner = read('server/database/runMigrations.ts');
    assert.ok(runner.includes('id !== "070_rls_advisory"'), '070 excluded from adoption ids');
  });

  it('the SQL twin exists and enables RLS on exactly the same 15 tables', () => {
    const sql = read('supabase/migrations/070_rls_advisory.sql');
    for (const t of RLS_ADVISORY_TABLES) {
      assert.ok(sql.includes(`'${t}'`), `SQL twin must name ${t}`);
    }
    assert.ok(sql.includes('ENABLE ROW LEVEL SECURITY'));
    assert.ok(!/CREATE POLICY/i.test(sql), 'no permissive policies may be introduced');
  });

  it('RLS is enabled on all 15 tables and no policies were created', async () => {
    const res: any = await pool.query(
      `SELECT c.relname, c.relrowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1)`,
      [RLS_ADVISORY_TABLES],
    );
    assert.equal(res.rows.length, RLS_ADVISORY_TABLES.length, 'all 15 fixture tables present');
    for (const row of res.rows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} must have RLS enabled`);
    }
    const pol: any = await pool.query(
      `SELECT COUNT(*)::int AS n FROM pg_policies
        WHERE schemaname = 'public' AND tablename = ANY($1)`,
      [RLS_ADVISORY_TABLES],
    );
    assert.equal(pol.rows[0].n, 0, 'deny-all posture: zero policies');
  });

  it('the server path (superuser pool, like production postgres) still reads and writes freely', async () => {
    const before: any = await pool.query(`SELECT note FROM roadshows`);
    assert.equal(before.rows.length, 1);
    assert.equal(before.rows[0].note, 'fixture-roadshow');
    await pool.query(`INSERT INTO roadshows (note) VALUES ('server-write')`);
    await pool.query(`UPDATE roadshows SET note = 'server-update' WHERE note = 'server-write'`);
    await pool.query(`DELETE FROM roadshows WHERE note = 'server-update'`);
    const after: any = await pool.query(`SELECT COUNT(*)::int AS n FROM roadshows`);
    assert.equal(after.rows[0].n, 1, 'insert/update/delete round-trip must be unaffected');
    // The migration ledger itself stays writable by the runner.
    await pool.query(`INSERT INTO schema_migrations (id) VALUES ('070_rls_advisory')`);
  });

  it('a granted non-superuser role (anon-key equivalent) sees zero rows and cannot write', async () => {
    await pool.query(`CREATE ROLE rls_probe NOLOGIN`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON roadshows, lead_targets TO rls_probe`);
    // Sequence usage too, so the INSERT reaches the RLS policy check
    // instead of dying earlier on the SERIAL sequence grant.
    await pool.query(`GRANT USAGE ON SEQUENCE roadshows_id_seq, lead_targets_id_seq TO rls_probe`);
    try {
      await pool.query(`SET ROLE rls_probe`);
      const sel: any = await pool.query(`SELECT * FROM roadshows`);
      assert.equal(sel.rows.length, 0, 'RLS deny-all: existing rows must be invisible');
      await assert.rejects(
        pool.query(`INSERT INTO roadshows (note) VALUES ('anon-write')`),
        /row-level security/i,
        'writes must be rejected by RLS',
      );
    } finally {
      await pool.query(`RESET ROLE`);
    }
    // Superuser still sees the fixture row afterwards (nothing was
    // actually deleted or hidden from the server).
    const check: any = await pool.query(`SELECT COUNT(*)::int AS n FROM roadshows`);
    assert.equal(check.rows[0].n, 1);
  });

  it('up() skips tables that do not exist (minimal-fixture safety)', async () => {
    // A fresh database holding only two of the fifteen tables.
    resetPGlite();
    await getPGliteInstanceAsync();
    const pool2 = await createPGlitePoolAsync();
    _setTestPoolForTest(pool2);
    await pool2.query(`CREATE TABLE roadshows (id SERIAL PRIMARY KEY, note TEXT)`);
    await pool2.query(`CREATE TABLE calendar_holidays (id SERIAL PRIMARY KEY, note TEXT)`);
    await migrate070(); // must not throw on the 13 missing tables
    const res: any = await pool2.query(
      `SELECT relname, relrowsecurity FROM pg_class
        WHERE relname IN ('roadshows', 'calendar_holidays')`,
    );
    assert.equal(res.rows.length, 2);
    for (const row of res.rows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} must have RLS enabled`);
    }
  });
});
