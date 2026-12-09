import { getPool, isDatabaseConfigured } from '../database/connection.js';
import {
  POLICY_DUE_RANGE,
  POLICY_PR_RANGE,
  PolicyLookupError,
  googleAccessToken,
  googleSheetId,
  lookupPolicy,
  parseDuePolicyRows,
  parsePrPolicyRows,
  readGoogleSheetRangeFresh,
  type MatchedPolicy,
  type SyncedPolicyRow,
} from './PolicyLookupService.js';
import {
  CORPORATE_CLIENTS_RANGE,
  listCorporateClients,
  parseCorporateClientRows,
  rankCorporateSearch,
  type CorporateClient,
  type CorporateClientListResult,
} from './CorporateClientsService.js';

/**
 * SheetSyncService — automated Google Sheet → DB sync
 * (Mahadi, 2026-12-09).
 * ------------------------------------------------------------------
 * The sheet data LeadFlow consumes today — policy-lookup rows
 * ('Due and Lapse Policy List' + New PR rows of 'PR Database')
 * and the 'Corporate Clients' master — is mirrored into Postgres
 * (migration 071: sheet_sync_policies,
 * sheet_sync_corporate_clients, sheet_sync_state) and reads are
 * served from the DB: fast, and realtime once a change is seen.
 *
 * Fully automated, NO button, NO manual step:
 *   - Every policy lookup / corporate-client read first calls
 *     ensureSheetSynced(): ask Drive for the spreadsheet's
 *     modifiedTime (throttled to one check per 60s per process,
 *     single-flight so concurrent page opens share one check).
 *     Newer than the last synced modifiedTime → pull the tabs
 *     and replace the synced rows in ONE transaction, then serve
 *     the new data from the DB.
 *   - The daily morning cron (runDailyPushReminders) force-syncs
 *     as a backstop, riding the existing run — no new cron entry.
 *
 * Failure posture (reads never break):
 *   - Sync failure → last-good DB data keeps serving; the error
 *     is recorded in sheet_sync_state.last_error.
 *   - Synced tables empty / sync never succeeded / tables not
 *     migrated yet → fall back to the existing live sheet read
 *     (PolicyLookupService / CorporateClientsService), with all
 *     its existing rules and error shapes unchanged.
 *   - Drive modifiedTime unreachable (e.g. Drive API not enabled
 *     in the GCP project): the check is an optimisation, not a
 *     dependency — a never-synced or >10-minute-stale mirror
 *     pulls anyway, so the DB still populates and stays at least
 *     as fresh as the old 10-minute live-read cache.
 *   - Corporate Clients tab unreadable during a sync: the
 *     previously synced corporate rows are KEPT (never wiped by
 *     a transient tab problem); policy rows still sync.
 *
 * User-data safety: sync writes ONLY the three sheet_sync_*
 * tables. Leads (including their corporate code/name snapshots),
 * users, targets and everything user-edited are never touched.
 *
 * Demo mode (no database configured): sync is a no-op and reads
 * use the live sheet path exactly as before.
 *
 * Auth: the existing service account (GOOGLE_* env vars). The
 * JWT scope gained drive.metadata.readonly (PolicyLookupService)
 * so the same key can read the file's modifiedTime. Zero cost.
 */

export type SheetSyncStatus =
  | 'synced' // pulled fresh rows into the DB in this call
  | 'up-to-date' // Drive modifiedTime unchanged — no pull
  | 'throttled' // checked within the throttle window — no Drive call
  | 'error' // sync attempted and failed; last-good data stands
  | 'unavailable' // no DB / tables missing / sheet unconfigured
  | 'demo'; // demo mode — live-read path serves

export interface SheetSyncResult {
  status: SheetSyncStatus;
  policyRowCount?: number;
  corporateRowCount?: number;
  error?: string;
}

interface SyncStateRow {
  sheet_id: string;
  drive_modified_time: Date | string | null;
  last_synced_at: Date | string | null;
  policy_row_count: number;
  corporate_row_count: number;
  corporate_available: boolean;
  last_error: string | null;
}

const CHECK_THROTTLE_MS = 60 * 1000;
/** When Drive cannot be asked, re-pull a mirror older than this. */
const STALE_PULL_MS = 10 * 60 * 1000;
const INSERT_CHUNK_ROWS = 400;

let lastCheckAtMs = 0;
let inFlight: Promise<SheetSyncResult> | null = null;

type DriveModifiedReader = (sheetId: string) => Promise<Date | null>;
let driveReaderOverride: DriveModifiedReader | null = null;

/** Test seam: replaces the Drive modifiedTime read. */
export function _setSheetSyncDriveReaderForTest(reader: DriveModifiedReader | null): void {
  driveReaderOverride = reader;
}

/** Test seam: clears throttle + single-flight + override state. */
export function _resetSheetSyncForTest(): void {
  lastCheckAtMs = 0;
  inFlight = null;
  driveReaderOverride = null;
}

function errorMessage(error: any): string {
  return String(error?.message || error || 'unknown error').slice(0, 1000);
}

function toTime(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const t = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(t) ? t : null;
}

/* ------------------------------------------------------------------ */
/* Drive modifiedTime                                                  */
/* ------------------------------------------------------------------ */

async function readDriveModifiedTimeLive(sheetId: string): Promise<Date | null> {
  const token = await googleAccessToken();
  const url =
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(sheetId)}` +
    `?fields=modifiedTime&supportsAllDrives=true`;
  const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`Drive modifiedTime check failed (HTTP ${response.status}).`);
  }
  const t = body?.modifiedTime ? new Date(body.modifiedTime).getTime() : NaN;
  return Number.isFinite(t) ? new Date(t) : null;
}

/* ------------------------------------------------------------------ */
/* DB state                                                            */
/* ------------------------------------------------------------------ */

async function readSyncState(sheetId: string): Promise<SyncStateRow | null> {
  const result = await getPool().query(
    `SELECT sheet_id, drive_modified_time, last_synced_at, policy_row_count,
            corporate_row_count, corporate_available, last_error
       FROM sheet_sync_state
      WHERE sheet_id = $1`,
    [sheetId],
  );
  return (result.rows[0] as SyncStateRow) || null;
}

async function recordSyncError(sheetId: string, message: string): Promise<void> {
  try {
    await getPool().query(
      `INSERT INTO sheet_sync_state (sheet_id, last_checked_at, last_error, last_error_at, updated_at)
       VALUES ($1, NOW(), $2, NOW(), NOW())
       ON CONFLICT (sheet_id) DO UPDATE
          SET last_checked_at = NOW(),
              last_error = EXCLUDED.last_error,
              last_error_at = NOW(),
              updated_at = NOW()`,
      [sheetId, message],
    );
  } catch {
    // Recording the error must never break the read path.
  }
}

/* ------------------------------------------------------------------ */
/* Pull + replace (one transaction, synced tables only)                */
/* ------------------------------------------------------------------ */

async function insertPolicyRows(client: any, rows: SyncedPolicyRow[]): Promise<void> {
  const columns =
    '(source, row_order, policy_no, policy_no_lower, proposal_no, proposal_no_lower, ' +
    'product_name, sum_assured, collected_ncp, term, pay_mode, fa_code, comm_date, ' +
    'pr_date_raw, is_term_policy)';
  for (let start = 0; start < rows.length; start += INSERT_CHUNK_ROWS) {
    const chunk = rows.slice(start, start + INSERT_CHUNK_ROWS);
    const values: string[] = [];
    const params: any[] = [];
    chunk.forEach((row, i) => {
      const base = i * 15;
      values.push(
        `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},` +
          `$${base + 7},$${base + 8},$${base + 9},$${base + 10},$${base + 11},$${base + 12},` +
          `$${base + 13},$${base + 14},$${base + 15})`,
      );
      params.push(
        row.source,
        row.rowOrder,
        row.policyNo,
        row.policyNo.trim().toLowerCase(),
        row.proposalNo,
        row.proposalNo ? row.proposalNo.trim().toLowerCase() : null,
        row.productName,
        row.sumAssured,
        row.collectedNCP,
        row.term,
        row.payMode,
        row.faCode,
        row.commDate,
        row.prDateRaw,
        row.isTermPolicy,
      );
    });
    await client.query(`INSERT INTO sheet_sync_policies ${columns} VALUES ${values.join(',')}`, params);
  }
}

async function insertCorporateRows(client: any, clients: CorporateClient[]): Promise<void> {
  for (let start = 0; start < clients.length; start += INSERT_CHUNK_ROWS) {
    const chunk = clients.slice(start, start + INSERT_CHUNK_ROWS);
    const values: string[] = [];
    const params: any[] = [];
    chunk.forEach((clientRow, i) => {
      const base = i * 4;
      values.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4})`);
      params.push(start + i, clientRow.code, clientRow.code.trim().toLowerCase(), clientRow.name);
    });
    await client.query(
      `INSERT INTO sheet_sync_corporate_clients (row_order, code, code_lower, name) VALUES ${values.join(',')}`,
      params,
    );
  }
}

async function pullAndReplace(
  sheetId: string,
  driveModifiedTime: Date | null,
  previous: SyncStateRow | null,
): Promise<SheetSyncResult> {
  // Policy tabs are the core dataset: a failure here fails the
  // sync and last-good rows keep serving (nothing is replaced).
  const [dueValues, prValues] = await Promise.all([
    readGoogleSheetRangeFresh(POLICY_DUE_RANGE),
    readGoogleSheetRangeFresh(POLICY_PR_RANGE),
  ]);
  const policyRows = [...parseDuePolicyRows(dueValues), ...parsePrPolicyRows(prValues)];

  // Corporate tab: unreadable (missing tab / outage) keeps the
  // previously synced rows instead of wiping them; the state row
  // records corporate_available=false so reads can fall back to
  // the live path (manual-code entry) when nothing was ever synced.
  let corporateClients: CorporateClient[] | null = null;
  let corporateError: string | null = null;
  try {
    const corporateValues = await readGoogleSheetRangeFresh(CORPORATE_CLIENTS_RANGE);
    corporateClients = parseCorporateClientRows(corporateValues);
  } catch (error: any) {
    corporateError = errorMessage(error);
  }

  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM sheet_sync_policies');
    await insertPolicyRows(client, policyRows);
    let corporateRowCount = previous?.corporate_row_count ?? 0;
    if (corporateClients !== null) {
      await client.query('DELETE FROM sheet_sync_corporate_clients');
      await insertCorporateRows(client, corporateClients);
      corporateRowCount = corporateClients.length;
    }
    await client.query(
      `INSERT INTO sheet_sync_state
         (sheet_id, drive_modified_time, last_synced_at, last_checked_at,
          policy_row_count, corporate_row_count, corporate_available,
          last_error, last_error_at, updated_at)
       VALUES ($1, $2, NOW(), NOW(), $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (sheet_id) DO UPDATE
          SET drive_modified_time = EXCLUDED.drive_modified_time,
              last_synced_at = NOW(),
              last_checked_at = NOW(),
              policy_row_count = EXCLUDED.policy_row_count,
              corporate_row_count = EXCLUDED.corporate_row_count,
              corporate_available = EXCLUDED.corporate_available,
              last_error = EXCLUDED.last_error,
              last_error_at = EXCLUDED.last_error_at,
              updated_at = NOW()`,
      [
        sheetId,
        driveModifiedTime,
        policyRows.length,
        corporateRowCount,
        corporateClients !== null,
        corporateError,
        corporateError ? new Date() : null,
      ],
    );
    await client.query('COMMIT');
    return {
      status: 'synced',
      policyRowCount: policyRows.length,
      corporateRowCount,
      ...(corporateError ? { error: corporateError } : {}),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------------------ */
/* ensureSheetSynced — the automated check                             */
/* ------------------------------------------------------------------ */

async function runSyncCheck(force: boolean, nowMs: number): Promise<SheetSyncResult> {
  let sheetId: string;
  try {
    sheetId = googleSheetId();
  } catch (error: any) {
    // Sheet unconfigured: live-read fallback answers with its
    // existing 503 shape; sync simply has nothing to do.
    return { status: 'unavailable', error: errorMessage(error) };
  }

  let previous: SyncStateRow | null;
  try {
    previous = await readSyncState(sheetId);
  } catch (error: any) {
    // Tables not migrated yet (or DB unreachable): never break
    // reads — the live sheet path serves until the mirror exists.
    return { status: 'unavailable', error: errorMessage(error) };
  }

  const lastSyncedMs = toTime(previous?.last_synced_at);
  const neverSynced = lastSyncedMs === null;

  let driveModified: Date | null = null;
  let driveError: string | null = null;
  if (!force) {
    try {
      const reader = driveReaderOverride ?? readDriveModifiedTimeLive;
      driveModified = await reader(sheetId);
    } catch (error: any) {
      driveError = errorMessage(error);
    }
  }

  const storedModifiedMs = toTime(previous?.drive_modified_time);
  const driveNewer =
    driveModified !== null &&
    (storedModifiedMs === null || driveModified.getTime() > storedModifiedMs);
  const staleWithoutDrive =
    driveError !== null &&
    (neverSynced || nowMs - (lastSyncedMs as number) > STALE_PULL_MS);

  if (!force && !neverSynced && !driveNewer && !staleWithoutDrive) {
    return {
      status: 'up-to-date',
      policyRowCount: previous?.policy_row_count,
      corporateRowCount: previous?.corporate_row_count,
    };
  }

  try {
    // On a forced (cron) pull, still record the Drive modifiedTime
    // when we can get it, so the next read-path check is accurate.
    if (force && driveModified === null) {
      try {
        const reader = driveReaderOverride ?? readDriveModifiedTimeLive;
        driveModified = await reader(sheetId);
      } catch {
        driveModified = null;
      }
    }
    if (driveModified === null && previous?.drive_modified_time) {
      // Pulling without a Drive reading (Drive unreachable / stale
      // mirror): keep the last known modifiedTime rather than
      // forgetting it — the next successful check still compares
      // against the version we last confirmed.
      driveModified = new Date(previous.drive_modified_time as any);
    }
    return await pullAndReplace(sheetId, driveModified, previous);
  } catch (error: any) {
    const message = errorMessage(error);
    await recordSyncError(sheetId, message);
    return { status: 'error', error: message };
  }
}

/**
 * Check (throttled, single-flight) whether the sheet changed and
 * sync if so. Never throws. `force` bypasses the throttle and the
 * modifiedTime comparison (daily cron backstop).
 */
export async function ensureSheetSynced(
  options: { force?: boolean; now?: Date } = {},
): Promise<SheetSyncResult> {
  if (!isDatabaseConfigured()) return { status: 'demo' };
  const force = options.force === true;
  const nowMs = (options.now ?? new Date()).getTime();
  // Single-flight first: concurrent page opens wait for the one
  // running check/sync and then serve the new data, instead of
  // racing past it on the throttle.
  if (inFlight) {
    const joined = await inFlight;
    if (!force) return joined;
    // A forced (cron) call that joined a read-path check still
    // performs its own pull below — the daily backstop must not
    // be satisfied by a check that decided not to pull.
  } else if (!force && nowMs - lastCheckAtMs < CHECK_THROTTLE_MS) {
    return { status: 'throttled' };
  }
  lastCheckAtMs = nowMs;
  inFlight = runSyncCheck(force, nowMs)
    .catch((error: any) => ({ status: 'error' as const, error: errorMessage(error) }))
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/* ------------------------------------------------------------------ */
/* DB read paths (with live-sheet fallback)                            */
/* ------------------------------------------------------------------ */

function mapPolicyRow(row: any): MatchedPolicy {
  return {
    policyNo: String(row.policy_no ?? ''),
    proposalNo: row.proposal_no ? String(row.proposal_no) : null,
    productName: String(row.product_name ?? ''),
    sumAssured: row.sum_assured === null || row.sum_assured === undefined ? null : Number(row.sum_assured),
    collectedNCP:
      row.collected_ncp === null || row.collected_ncp === undefined ? null : Number(row.collected_ncp),
    term: row.term ? String(row.term) : null,
    payMode: row.pay_mode ? String(row.pay_mode) : null,
    faCode: row.fa_code ? String(row.fa_code) : null,
    commDate: row.comm_date ? String(row.comm_date) : null,
    source: row.source === 'pr-database' ? 'pr-database' : 'due',
    isTermPolicy: row.is_term_policy === true,
  };
}

/**
 * True once a sync has succeeded for the configured sheet — the
 * DB mirror is then authoritative. Any doubt (unconfigured,
 * tables missing, never synced) answers false so callers fall
 * back to the live sheet read.
 */
async function syncedState(): Promise<SyncStateRow | null> {
  if (!isDatabaseConfigured()) return null;
  try {
    const state = await readSyncState(googleSheetId());
    return state && state.last_synced_at ? state : null;
  } catch {
    return null;
  }
}

/**
 * Policy lookup served from the synced DB mirror, with the exact
 * matching rules of the live lookup (Due Policy No → Due Proposal
 * No → PR Database New row, earliest PR DATE; PR NO never a key;
 * T-series sum assured stays null). Falls back to the live sheet
 * read when no sync has ever succeeded.
 */
export async function lookupPolicySynced(key: string): Promise<MatchedPolicy | null> {
  if (!String(key ?? '').trim()) {
    throw new PolicyLookupError(400, 'INVALID_KEY', 'Enter a Proposal No or Policy No.');
  }
  await ensureSheetSynced();
  const state = await syncedState();
  if (!state) return lookupPolicy(key);

  const normKey = String(key ?? '').trim().toLowerCase();
  const pool = getPool();
  // 1) Due sheet, Policy No first (a bare number must match the
  //    Policy No column, never a Proposal No containing it).
  let result = await pool.query(
    `SELECT * FROM sheet_sync_policies
      WHERE source = 'due' AND policy_no_lower = $1
      ORDER BY row_order ASC LIMIT 1`,
    [normKey],
  );
  if (result.rows[0]) return mapPolicyRow(result.rows[0]);
  // 2) Due sheet, Proposal No (its own sequence).
  result = await pool.query(
    `SELECT * FROM sheet_sync_policies
      WHERE source = 'due' AND proposal_no_lower = $1
      ORDER BY row_order ASC LIMIT 1`,
    [normKey],
  );
  if (result.rows[0]) return mapPolicyRow(result.rows[0]);
  // 3) PR Database New row for that Policy No (earliest PR DATE).
  result = await pool.query(
    `SELECT * FROM sheet_sync_policies
      WHERE source = 'pr-database' AND policy_no_lower = $1
      ORDER BY COALESCE(pr_date_raw, '') ASC, row_order ASC LIMIT 1`,
    [normKey],
  );
  if (result.rows[0]) return mapPolicyRow(result.rows[0]);
  return null;
}

/**
 * Corporate client list from the synced DB mirror. Falls back to
 * the live sheet read when no sync has succeeded, or when the
 * Corporate Clients tab was unreadable at sync time and no rows
 * were ever mirrored (the live path then produces the existing
 * available=false + manual-code behaviour).
 */
export async function listCorporateClientsSynced(): Promise<CorporateClientListResult> {
  await ensureSheetSynced();
  const state = await syncedState();
  if (!state) return listCorporateClients();
  if (!state.corporate_available && state.corporate_row_count === 0) {
    return listCorporateClients();
  }
  const result = await getPool().query(
    `SELECT code, name FROM sheet_sync_corporate_clients ORDER BY row_order ASC`,
  );
  return {
    clients: result.rows.map((row: any) => ({ code: String(row.code), name: String(row.name ?? '') })),
    available: true,
  };
}

export async function searchCorporateClientsSynced(
  query: string,
): Promise<CorporateClientListResult & { clients: CorporateClient[] }> {
  const list = await listCorporateClientsSynced();
  return { ...list, clients: rankCorporateSearch(list.clients, query) };
}
