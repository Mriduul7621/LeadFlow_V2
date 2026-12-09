import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';
import { up as migrate071 } from '../database/migrations/071_sheet_sync_tables.js';
import {
  _setPolicyLookupReaderForTest,
  _resetPolicyLookupForTest,
} from '../services/PolicyLookupService.js';
import { _resetCorporateClientsForTest } from '../services/CorporateClientsService.js';
import {
  _resetSheetSyncForTest,
  _setSheetSyncDriveReaderForTest,
  ensureSheetSynced,
  listCorporateClientsSynced,
  lookupPolicySynced,
  searchCorporateClientsSynced,
} from '../services/SheetSyncService.js';

/**
 * Sheet → DB sync (migration 071, Mahadi 2026-12-09)
 * --------------------------------------------------
 * Policy-lookup rows + Corporate Clients are mirrored into
 * Postgres and served from the DB. Automated: read paths check
 * Drive modifiedTime (60s throttle, single-flight) and sync on
 * change; the daily cron force-syncs as a backstop. No button.
 *
 * Pinned here:
 *   1. Migration 071 — three sync tables, RLS on, registered as
 *      the tail, excluded from legacy adoption.
 *   2. Initial sync populates the mirror; lookup + corporate
 *      search serve from DB with the live rules unchanged
 *      (Proposal No own sequence, PR NO never a key, T-series
 *      sum assured null, exact-first corporate ranking).
 *   3. modifiedTime unchanged → no pull; changed → rows updated
 *      (including removals); throttle → no Drive call.
 *   4. Sync failure → last-good DB data served, last_error
 *      recorded, stored modifiedTime not advanced.
 *   5. Empty / never-synced DB → live sheet fallback.
 *   6. Corporate tab failure keeps previously synced corporate
 *      rows; never-synced corporate falls back to available:false.
 *   7. User-edited data (lead corporate snapshot, targets) is
 *      never overwritten by sync.
 *   8. Drive check unreachable: fresh mirror serves, stale
 *      (>10 min) mirror pulls anyway.
 *   9. Force sync (cron backstop) pulls even when unchanged;
 *      vercel.json still carries exactly the two existing crons.
 *  10. Demo mode: sync no-ops, live path serves.
 *
 * All Google access is mocked through the existing test seams —
 * no live sheet or Drive calls. Fixture headers are the real
 * sheet headers (shuffled, like policy-lookup.test.ts).
 */

const repoRoot = path.resolve(process.cwd());
const read = (rel: string) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const DUE_HEADERS = [
  'Proposal No', 'Sum Assured', 'Policy No', 'Pay Mode', 'Plan Name',
  'FA Code', 'Premium', 'Term', 'Comm. Date', 'Policy Status',
];
const PR_HEADERS = [
  'POLICY NO', 'PR NO', 'PR DATE', 'POLICY OWMER', 'FA Code', 'PR TYPE',
  'TERM', 'PLAN', 'PAYMENT MODE', 'TOTAL PREM.', 'Product Name', 'New Premium',
];

let dueRows: string[][];
let prRows: string[][];
let corporateRows: string[][];
let readerCalls: string[];
let failRanges: Set<string>;
let driveModified: Date;
let driveCalls: number;
let driveFails: boolean;

function resetFixtures() {
  dueRows = [
    DUE_HEADERS,
    ['Pro-4', '1,000,000', '3', 'Yearly', 'S3PP', '2026030', '42,000', '20', '2026-01-15', 'Inforce'],
    ['Pro-9', '500000', '8', 'Half-Yearly', 'S4PP', '2024027', '30000', '15', '15-Jan-2026', 'Inforce'],
  ];
  prRows = [
    ['SLI Retail Sales Dashboard — PR Database'],
    [''],
    PR_HEADERS,
    ['T100203', '8', '2025-10-05', 'Test Owner', '2026030', 'New', '1', 'Shanta Assurance', 'Half-Yearly', '68926', 'Shanta Assurance', '34463'],
    ['8', '8', '2024-09-10', 'Owner Eight', '2024027', 'New', '15', 'S4PP', 'Yearly', '30000', 'S4PP', '30000'],
    ['8', '9', '2025-03-10', 'Owner Eight', '2024027', 'Deferred', '15', 'S4PP', 'Yearly', '30000', 'S4PP', ''],
    ['999', '78', '2026-02-01', 'Owner Nine', '2025019', 'Deferred', '10', 'SDPP', 'Monthly', '12000', 'SDPP', ''],
  ];
  corporateRows = [
    ['Code', 'Company Name'],
    ['H100', 'BRAC Bank'],
    ['SLI-C01', 'Shanta Textile Mills Ltd'],
    ['ABC-100', 'ABC Garments'],
  ];
  readerCalls = [];
  failRanges = new Set();
  driveModified = new Date('2026-12-09T02:00:00Z');
  driveCalls = 0;
  driveFails = false;
}

function fixtureReader(range: string): Promise<string[][]> {
  readerCalls.push(range);
  for (const fail of failRanges) {
    if (range.includes(fail)) return Promise.reject(new Error(`sheet read failed: ${fail}`));
  }
  if (range.includes('Due and Lapse')) return Promise.resolve(dueRows);
  if (range.includes('PR Database')) return Promise.resolve(prRows);
  if (range.includes('Corporate Clients')) return Promise.resolve(corporateRows);
  return Promise.reject(new Error(`unexpected range ${range}`));
}

function fixtureDriveReader(_sheetId: string): Promise<Date | null> {
  driveCalls++;
  if (driveFails) return Promise.reject(new Error('Drive API not enabled'));
  return Promise.resolve(driveModified);
}

describe('Sheet → DB sync (071)', () => {
  let pool: any;
  const savedEnv: Record<string, string | undefined> = {};

  before(async () => {
    for (const name of ['DATABASE_URL', 'GOOGLE_SERVICE_ACCOUNT_EMAIL', 'GOOGLE_PRIVATE_KEY', 'GOOGLE_SHEET_ID']) {
      savedEnv[name] = process.env[name];
    }
    process.env.DATABASE_URL = 'pglite://sheet-sync-test';
    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'sync-test@example.invalid';
    // Assembled from fragments: a dummy key shape, never a real secret.
    process.env.GOOGLE_PRIVATE_KEY = [
      ['-----BEGIN', 'PRIVATE KEY-----'].join(' '),
      'ZHVtbXk=',
      ['-----END', 'PRIVATE KEY-----'].join(' '),
    ].join('\n');
    process.env.GOOGLE_SHEET_ID = 'test-sheet-id';

    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);
    await migrate071();
    // User-edited tables in production shape (subset the sync must
    // never touch): leads with a corporate snapshot + lead_targets.
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        employee_id VARCHAR(30) UNIQUE NOT NULL,
        full_name VARCHAR(150) NOT NULL
      )`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS leads (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        customer_name VARCHAR(255) NOT NULL,
        mobile VARCHAR(30) NOT NULL,
        source VARCHAR(100),
        corporate_client_code VARCHAR(50),
        corporate_client_name VARCHAR(200),
        custom_fields JSONB DEFAULT '{}'::jsonb,
        is_deleted BOOLEAN DEFAULT FALSE
      )`);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS lead_targets (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        period VARCHAR(7) NOT NULL,
        target_amount NUMERIC(14,2) NOT NULL,
        UNIQUE (user_id, period)
      )`);
  });

  after(async () => {
    _resetSheetSyncForTest();
    _resetPolicyLookupForTest();
    _resetCorporateClientsForTest();
    await closePool().catch(() => undefined);
    _resetPoolsForTest();
    try { await resetPGlite(); } catch { /* already closed */ }
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  beforeEach(async () => {
    resetFixtures();
    _resetSheetSyncForTest();
    _resetPolicyLookupForTest();
    _resetCorporateClientsForTest();
    _setPolicyLookupReaderForTest(fixtureReader);
    _setSheetSyncDriveReaderForTest(fixtureDriveReader);
    await pool.query('DELETE FROM sheet_sync_policies');
    await pool.query('DELETE FROM sheet_sync_corporate_clients');
    await pool.query('DELETE FROM sheet_sync_state');
    await pool.query('DELETE FROM leads');
    await pool.query('DELETE FROM lead_targets');
    await pool.query('DELETE FROM users');
  });

  it('071 creates the three sync tables with RLS on, registered as tail', async () => {
    await migrate071(); // idempotent re-run
    const tables: any = await pool.query(
      `SELECT c.relname, c.relrowsecurity FROM pg_class c
        WHERE c.relname IN ('sheet_sync_policies','sheet_sync_corporate_clients','sheet_sync_state')
        ORDER BY c.relname`,
    );
    assert.equal(tables.rows.length, 3);
    for (const row of tables.rows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} must have RLS enabled (070 rule)`);
    }
    const { MIGRATION_IDS } = await import('../database/runMigrations.js');
    assert.equal(MIGRATION_IDS[MIGRATION_IDS.length - 1], '072_identity_unification');
    assert.ok(
      MIGRATION_IDS.indexOf('071_sheet_sync_tables') > MIGRATION_IDS.indexOf('070_rls_advisory'),
      '071 must come after 070',
    );
    const runner = read('server/database/runMigrations.ts');
    assert.ok(runner.includes('id !== "071_sheet_sync_tables"'), '071 excluded from adoption ids');
  });

  it('initial sync mirrors rows; lookup + corporate search serve from DB with live rules', async () => {
    const result = await ensureSheetSynced();
    assert.equal(result.status, 'synced');
    assert.equal(result.policyRowCount, 4, '2 Due rows + 2 New PR rows (Deferred excluded)');
    assert.equal(result.corporateRowCount, 3);

    const state: any = await pool.query('SELECT * FROM sheet_sync_state');
    assert.equal(state.rows.length, 1);
    assert.equal(state.rows[0].sheet_id, 'test-sheet-id');
    assert.ok(state.rows[0].last_synced_at, 'last_synced_at recorded');
    assert.equal(state.rows[0].corporate_available, true);
    assert.equal(state.rows[0].last_error, null);

    // Policy No match (Due primary).
    const byPolicy = await lookupPolicySynced('3');
    assert.equal(byPolicy?.proposalNo, 'Pro-4');
    assert.equal(byPolicy?.sumAssured, 1000000);
    assert.equal(byPolicy?.collectedNCP, 42000);
    assert.equal(byPolicy?.source, 'due');
    // Proposal No is its own sequence.
    const byProposal = await lookupPolicySynced('pro-9');
    assert.equal(byProposal?.policyNo, '8');
    // PR NO is never a key: '8' resolves via Due Policy No 8, and
    // no lookup returns the T-series policy for PR NO 8.
    const eight = await lookupPolicySynced('8');
    assert.equal(eight?.source, 'due');
    // T-series via PR fallback: sum assured stays null, never 0.
    const term = await lookupPolicySynced('T100203');
    assert.equal(term?.source, 'pr-database');
    assert.equal(term?.sumAssured, null);
    assert.equal(term?.collectedNCP, 34463);
    assert.equal(term?.isTermPolicy, true);
    // Deferred-only policy does not resolve.
    assert.equal(await lookupPolicySynced('999'), null);
    assert.equal(await lookupPolicySynced('nope'), null);

    // Corporate search from DB, exact-first ranking preserved.
    const search = await searchCorporateClientsSynced('BRAC Bank');
    assert.equal(search.available, true);
    assert.equal(search.clients[0]?.code, 'H100');
    const list = await listCorporateClientsSynced();
    assert.equal(list.clients.length, 3);
  });

  it('modifiedTime unchanged → no pull; throttle → no Drive call', async () => {
    await ensureSheetSynced();
    const callsAfterSync = readerCalls.length;
    const driveAfterSync = driveCalls;

    // Inside the 60s throttle: no Drive check at all.
    const throttled = await ensureSheetSynced();
    assert.equal(throttled.status, 'throttled');
    assert.equal(driveCalls, driveAfterSync, 'throttled check must not call Drive');

    // Past the throttle, same modifiedTime: checked, not pulled.
    const later = new Date(Date.now() + 61_000);
    const unchanged = await ensureSheetSynced({ now: later });
    assert.equal(unchanged.status, 'up-to-date');
    assert.equal(driveCalls, driveAfterSync + 1);
    assert.equal(readerCalls.length, callsAfterSync, 'unchanged sheet must not be pulled');
  });

  it('modifiedTime changed → rows updated, removals disappear', async () => {
    await ensureSheetSynced();
    // MIS edits the sheet: policy 3 premium changes, policy 8
    // leaves the Due sheet, a corporate client is renamed.
    dueRows = [
      DUE_HEADERS,
      ['Pro-4', '1,000,000', '3', 'Yearly', 'S3PP', '2026030', '45,500', '20', '2026-01-15', 'Inforce'],
    ];
    corporateRows = [
      ['Code', 'Company Name'],
      ['H100', 'BRAC Bank PLC'],
      ['SLI-C01', 'Shanta Textile Mills Ltd'],
      ['ABC-100', 'ABC Garments'],
    ];
    driveModified = new Date(driveModified.getTime() + 3600_000);

    const result = await ensureSheetSynced({ now: new Date(Date.now() + 61_000) });
    assert.equal(result.status, 'synced');
    assert.equal((await lookupPolicySynced('3'))?.collectedNCP, 45500, 'new premium served');
    // Policy 8 now resolves through the PR Database fallback.
    const eight = await lookupPolicySynced('8');
    assert.equal(eight?.source, 'pr-database');
    assert.equal(eight?.sumAssured, null);
    const list = await listCorporateClientsSynced();
    assert.equal(list.clients.find(c => c.code === 'H100')?.name, 'BRAC Bank PLC');
  });

  it('sync failure → last-good DB data served, error recorded, modifiedTime not advanced', async () => {
    await ensureSheetSynced();
    const before: any = await pool.query('SELECT drive_modified_time FROM sheet_sync_state');
    failRanges.add('Due and Lapse');
    driveModified = new Date(driveModified.getTime() + 3600_000);

    const result = await ensureSheetSynced({ now: new Date(Date.now() + 61_000) });
    assert.equal(result.status, 'error');
    assert.ok(result.error);

    const state: any = await pool.query('SELECT * FROM sheet_sync_state');
    assert.ok(state.rows[0].last_error, 'last_error recorded');
    assert.equal(
      new Date(state.rows[0].drive_modified_time).getTime(),
      new Date(before.rows[0].drive_modified_time).getTime(),
      'stored modifiedTime must not advance past unsynced data',
    );
    // Reads keep serving the last-good mirror (no 500, no stale-sheet pull).
    assert.equal((await lookupPolicySynced('3'))?.collectedNCP, 42000);
    assert.equal((await listCorporateClientsSynced()).clients.length, 3);
  });

  it('never-synced DB → live sheet fallback serves lookup + corporate', async () => {
    // First sync attempt fails (sheet unreadable)…
    failRanges.add('Due and Lapse');
    const failed = await ensureSheetSynced();
    assert.equal(failed.status, 'error');
    // …then the sheet recovers. Within the throttle window no new
    // sync runs, the mirror is still empty, so reads fall back to
    // the live sheet path exactly as before this feature.
    failRanges.clear();
    const matched = await lookupPolicySynced('3');
    assert.equal(matched?.collectedNCP, 42000);
    assert.equal(matched?.source, 'due');
    const list = await listCorporateClientsSynced();
    assert.equal(list.available, true);
    assert.equal(list.clients.length, 3);
  });

  it('missing sync tables → live sheet fallback (pre-migration safety)', async () => {
    await pool.query('DROP TABLE sheet_sync_policies');
    await pool.query('DROP TABLE sheet_sync_corporate_clients');
    await pool.query('DROP TABLE sheet_sync_state');
    try {
      const result = await ensureSheetSynced();
      assert.equal(result.status, 'unavailable');
      assert.equal((await lookupPolicySynced('T100203'))?.collectedNCP, 34463);
      assert.equal((await listCorporateClientsSynced()).clients.length, 3);
    } finally {
      await migrate071();
    }
  });

  it('corporate tab failure keeps previously synced corporate rows', async () => {
    await ensureSheetSynced();
    failRanges.add('Corporate Clients');
    dueRows[1] = ['Pro-4', '1,000,000', '3', 'Yearly', 'S3PP', '2026030', '43,000', '20', '2026-01-15', 'Inforce'];
    driveModified = new Date(driveModified.getTime() + 3600_000);

    const result = await ensureSheetSynced({ now: new Date(Date.now() + 61_000) });
    assert.equal(result.status, 'synced', 'policy sync still succeeds');
    assert.equal((await lookupPolicySynced('3'))?.collectedNCP, 43000);
    const list = await listCorporateClientsSynced();
    assert.equal(list.available, true, 'last-good corporate rows keep serving');
    assert.equal(list.clients.length, 3);
    const state: any = await pool.query('SELECT corporate_available FROM sheet_sync_state');
    assert.equal(state.rows[0].corporate_available, false);
  });

  it('corporate never synced + tab missing → available:false fallback (manual code)', async () => {
    failRanges.add('Corporate Clients');
    const result = await ensureSheetSynced();
    assert.equal(result.status, 'synced');
    assert.equal(result.corporateRowCount, 0);
    const list = await listCorporateClientsSynced();
    assert.equal(list.available, false);
    assert.deepEqual(list.clients, []);
    // Policy side is unaffected.
    assert.equal((await lookupPolicySynced('3'))?.collectedNCP, 42000);
  });

  it('user-edited data is never overwritten by sync', async () => {
    const user: any = await pool.query(
      `INSERT INTO users (employee_id, full_name) VALUES ('2025001', 'Test Agent') RETURNING id`,
    );
    const lead: any = await pool.query(
      `INSERT INTO leads (customer_name, mobile, source, corporate_client_code, corporate_client_name)
       VALUES ('Client One', '01700000000', 'Corporate Client Group Insurance', 'H100', 'BRAC Bank (as entered)')
       RETURNING id`,
    );
    await pool.query(
      `INSERT INTO lead_targets (user_id, period, target_amount) VALUES ($1, '2026-12', 50000)`,
      [user.rows[0].id],
    );

    await ensureSheetSynced();
    // Sheet renames the company; sync runs again.
    corporateRows[1] = ['H100', 'BRAC Bank PLC'];
    driveModified = new Date(driveModified.getTime() + 3600_000);
    await ensureSheetSynced({ now: new Date(Date.now() + 61_000) });

    const leadAfter: any = await pool.query('SELECT * FROM leads WHERE id = $1', [lead.rows[0].id]);
    assert.equal(leadAfter.rows[0].corporate_client_name, 'BRAC Bank (as entered)', 'lead snapshot untouched');
    assert.equal(leadAfter.rows[0].corporate_client_code, 'H100');
    const targetAfter: any = await pool.query('SELECT target_amount FROM lead_targets');
    assert.equal(Number(targetAfter.rows[0].target_amount), 50000, 'target untouched');
    // …while the mirror itself did update.
    assert.equal(
      (await listCorporateClientsSynced()).clients.find(c => c.code === 'H100')?.name,
      'BRAC Bank PLC',
    );
  });

  it('Drive unreachable: fresh mirror serves without pull, stale mirror pulls anyway', async () => {
    await ensureSheetSynced();
    const callsAfterSync = readerCalls.length;
    driveFails = true;

    const fresh = await ensureSheetSynced({ now: new Date(Date.now() + 61_000) });
    assert.equal(fresh.status, 'up-to-date');
    assert.equal(readerCalls.length, callsAfterSync, 'fresh mirror must not pull');

    dueRows[1] = ['Pro-4', '1,000,000', '3', 'Yearly', 'S3PP', '2026030', '44,000', '20', '2026-01-15', 'Inforce'];
    const stale = await ensureSheetSynced({ now: new Date(Date.now() + 11 * 60_000) });
    assert.equal(stale.status, 'synced', 'stale mirror pulls even without Drive');
    assert.equal((await lookupPolicySynced('3'))?.collectedNCP, 44000);
  });

  it('force sync pulls even when modifiedTime is unchanged (cron backstop)', async () => {
    await ensureSheetSynced();
    const callsAfterSync = readerCalls.length;
    const forced = await ensureSheetSynced({ force: true });
    assert.equal(forced.status, 'synced');
    assert.ok(readerCalls.length > callsAfterSync, 'forced sync re-pulls the tabs');

    // Wiring: the daily morning run force-syncs; no new cron entry.
    const push = read('server/services/PushReminderService.ts');
    assert.ok(push.includes('ensureSheetSynced({ force: true'), 'daily run force-syncs');
    assert.ok(push.includes('sheetSync'), 'summary carries the sync result');
    const vercel = JSON.parse(read('vercel.json'));
    assert.equal(vercel.crons.length, 2, 'still exactly the two existing crons');
  });

  it('demo mode: sync no-ops and the live path serves', async () => {
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    try {
      _resetSheetSyncForTest();
      const result = await ensureSheetSynced();
      assert.equal(result.status, 'demo');
      assert.equal((await lookupPolicySynced('3'))?.collectedNCP, 42000);
      assert.equal((await listCorporateClientsSynced()).clients.length, 3);
    } finally {
      process.env.DATABASE_URL = saved;
    }
  });

  it('concurrent checks share one sync (single-flight)', async () => {
    const [a, b, c] = await Promise.all([
      ensureSheetSynced(),
      ensureSheetSynced(),
      ensureSheetSynced(),
    ]);
    assert.equal(a.status, 'synced');
    assert.equal(b.status, 'synced');
    assert.equal(c.status, 'synced');
    assert.equal(driveCalls, 1, 'one Drive check for concurrent page opens');
    assert.equal(readerCalls.length, 3, 'one pull (Due + PR + Corporate)');
  });
});
