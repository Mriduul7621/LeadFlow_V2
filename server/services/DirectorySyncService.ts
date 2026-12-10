import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import { getPool } from '../database/connection.js';
import { recomputeReportingChains } from '../database/reportingChains.js';
import { readGoogleSheetRange } from './PolicyLookupService.js';
import { provisionIdentityBestEffort } from './HubCredentialService.js';

/**
 * DirectorySyncService — LeadFlow follows the Employee Directory
 * sheet for user creation (Mahadi, 2026-12-06; unified-identity
 * design, Addendum 4). Standalone LeadFlow and Hub-entered
 * LeadFlow read the SAME directory as LH and Agent Hub.
 *
 * Sources (one workbook — GOOGLE_SHEET_ID, the 'SLI_Retail Sales
 * Dashboard' spreadsheet; same service-account read as
 * PolicyLookupService, columns matched BY HEADER NAME):
 *   1. 'Recruitment Database' (headers on ROW 5) — field force:
 *      Code, Name, Tier, Designation, Mobile No., Code Allocation
 *      (joining), BE/UM/BM/AGM/DGM/GM codes (the reporting chain).
 *   2. 'Payroll Code Map' (headers ROW 1) — Code (field code or BE
 *      letter code) -> Payroll Employee Code + Official Email.
 *   3. 'RBM Directory' (headers ROW 1) — RBM Code, RBM Name,
 *      Payroll Employee Code, Official Email, Mobile Number.
 *   4. 'Other Departments' (headers ROW 1) — payroll-only staff
 *      with Department + an explicit LeadFlow Role dropdown.
 *
 * Identity model (migration 069): a person may carry a field Code,
 * a Payroll Employee ID and an official email; ANY identifier
 * resolves to the same LeadFlow user at login. The sync matches an
 * existing user by ANY of their identifiers and enriches the row;
 * it NEVER resets an existing credential and never merges two
 * accounts (an ambiguous match is skipped with a warning).
 *
 * Role derivation (Mahadi's model, Addendum 2): no subordinate ->
 * EMPLOYEE, >= 1 subordinate -> TEAM_LEAD, derived from the sheet
 * tree. MANAGER / ADMIN / C_LEVEL are admin-granted only: the sync
 * never derives them, never demotes them, and never touches the
 * ADMIN account. 'Other Departments' rows carry an explicit
 * LeadFlow Role from the sheet dropdown — that admin-maintained
 * value wins over derivation (still never over ADMIN/SUPERADMIN).
 *
 * Temporary password: read from the DIRECTORY_TEMP_PASSWORD env
 * var at sync time (set by Mahadi in Vercel; the value never lives
 * in code, files or chat). New users get it hashed +
 * must_change_password + password_is_temp. When the env var is
 * unset, new users get a random locked password nobody knows and
 * the run report says so; a later sync (env set) re-issues the
 * temp password ONLY to users still flagged password_is_temp who
 * have never logged in.
 *
 * Deactivation: a directory-managed user (directory_source =
 * 'sheet-sync') who disappears from the sheet is deactivated —
 * but only when ALL FOUR tabs read successfully, and never for
 * ADMIN/SUPERADMIN. Manually created users are never touched.
 */

export const DIRECTORY_TEMP_PASSWORD_ENV = 'DIRECTORY_TEMP_PASSWORD';

const RECRUITMENT_RANGE = `'Recruitment Database'!A1:AA`;
const PAYROLL_MAP_RANGE = `'Payroll Code Map'!A1:C`;
const RBM_RANGE = `'RBM Directory'!A1:E`;
const OTHER_DEPT_RANGE = `'Other Departments'!A1:O`;
const RECRUITMENT_HEADER_ROW = 4; // headers on row 5

export type DirectorySource = 'recruitment' | 'rbm' | 'other-departments';

export interface DirectoryPerson {
  fieldCode: string | null;
  payrollId: string | null;
  officialEmail: string | null;
  /** BE letter code (RBM) — own code for RBM rows, chain code for retail rows. */
  rbmCode: string | null;
  fullName: string;
  designation: string | null;
  tier: string | null;
  phone: string | null;
  joiningDate: string | null;
  departmentName: string;
  /** Identifier key of the supervisor within the directory set (fieldCode / payrollId / rbmCode). */
  supervisorKey: string | null;
  /** Explicit sheet role (Other Departments), normalized; null = derive from tree. */
  sheetRole: string | null;
  source: DirectorySource;
}

export interface DirectorySyncReport {
  status: 'completed' | 'failed';
  created: number;
  updated: number;
  deactivated: number;
  skipped: number;
  tempPasswordConfigured: boolean;
  warnings: string[];
  error?: string;
}

/* ------------------------------------------------------------------ */
/* Sheet parsing helpers (same normalisation as PolicyLookupService)   */
/* ------------------------------------------------------------------ */

const headerKey = (value: unknown): string =>
  String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

type SheetRow = Record<string, string>;

function table(values: string[][], headerRowIndex: number): SheetRow[] {
  if (!values || values.length <= headerRowIndex) return [];
  const headers = (values[headerRowIndex] || []).map(headerKey);
  return values
    .slice(headerRowIndex + 1)
    .map(row => Object.fromEntries(headers.map((h, i) => [h, row[i] ?? ''])) as SheetRow)
    .filter(row => Object.values(row).some(v => v !== ''));
}

function valueOf(row: SheetRow, keys: string[], ...names: string[]): string {
  for (const name of names) {
    const key = headerKey(name);
    if (!keys.includes(key)) continue;
    const value = row[key];
    if (value !== undefined && value !== '') return value;
  }
  return '';
}

function textOrNull(value: string): string | null {
  const t = String(value ?? '').trim();
  return t ? t : null;
}

/** Sheet date -> ISO yyyy-mm-dd when parseable, else null (never invented). */
function dateOf(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const s = String(value).trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})[-/ ]([A-Za-z]{3,9})[-/ ](\d{2,4})$/);
  if (m) {
    const month = new Date(`${m[2]} 1 2000`).getMonth();
    if (Number.isFinite(month)) {
      const year = +m[3] < 100 ? 2000 + +m[3] : +m[3];
      return `${String(year).padStart(4, '0')}-${String(month + 1).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}`;
    }
  }
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (m) {
    const year = +m[3] < 100 ? 2000 + +m[3] : +m[3];
    return `${String(year).padStart(4, '0')}-${String(+m[2]).padStart(2, '0')}-${String(+m[1]).padStart(2, '0')}`;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

const normId = (value: string): string => String(value ?? '').trim().toUpperCase();
const normEmail = (value: string): string | null => {
  const t = String(value ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t : null;
};

/** Sheet role dropdown value -> LeadFlow role_code (null = derive). */
export function normalizeSheetRole(value: string): string | null {
  const v = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!v) return null;
  if (v === 'employee') return 'EMPLOYEE';
  if (v === 'team_lead' || v === 'teamlead') return 'TEAM_LEAD';
  if (v === 'manager') return 'MANAGER';
  if (v === 'admin') return 'ADMIN';
  if (v === 'c_level' || v === 'clevel') return 'C_LEVEL';
  return null;
}

/* ------------------------------------------------------------------ */
/* Parsers (pure — unit-tested without a database)                     */
/* ------------------------------------------------------------------ */

interface PayrollMapEntry { payrollId: string | null; officialEmail: string | null }

export function parsePayrollMap(values: string[][]): Map<string, PayrollMapEntry> {
  const out = new Map<string, PayrollMapEntry>();
  for (const row of table(values, 0)) {
    const keys = Object.keys(row);
    const code = normId(valueOf(row, keys, 'Code'));
    if (!code) continue;
    out.set(code, {
      payrollId: textOrNull(valueOf(row, keys, 'Payroll Employee Code', 'Payroll Employee ID')),
      officialEmail: normEmail(valueOf(row, keys, 'Official Email', 'Email')),
    });
  }
  return out;
}

export interface RecruitmentRow {
  fieldCode: string;
  fullName: string;
  tier: string | null;
  designation: string | null;
  phone: string | null;
  joiningDate: string | null;
  /** Chain codes nearest-first: UM, BM, AGM, DGM, GM, BE(RBM). */
  chainCodes: string[];
}

export function parseRecruitment(values: string[][]): RecruitmentRow[] {
  const out: RecruitmentRow[] = [];
  for (const row of table(values, RECRUITMENT_HEADER_ROW)) {
    const keys = Object.keys(row);
    const fieldCode = normId(valueOf(row, keys, 'Code'));
    const fullName = valueOf(row, keys, 'Name').trim();
    if (!fieldCode || !fullName) continue;
    out.push({
      fieldCode,
      fullName,
      tier: textOrNull(valueOf(row, keys, 'Tier')),
      designation: textOrNull(valueOf(row, keys, 'Designation')),
      phone: textOrNull(valueOf(row, keys, 'Mobile No.', 'Mobile No', 'Mobile')),
      joiningDate: dateOf(valueOf(row, keys, 'Code Allocation', 'Joining Date')),
      chainCodes: [
        valueOf(row, keys, 'UM Code'),
        valueOf(row, keys, 'BM Code'),
        valueOf(row, keys, 'AGM Code'),
        valueOf(row, keys, 'DGM Code'),
        valueOf(row, keys, 'GM Code'),
        valueOf(row, keys, 'BE Code'),
      ].map(normId).filter(Boolean),
    });
  }
  return out;
}

export interface RbmRow {
  rbmCode: string;
  fullName: string;
  payrollId: string | null;
  officialEmail: string | null;
  phone: string | null;
}

export function parseRbmDirectory(values: string[][]): RbmRow[] {
  const out: RbmRow[] = [];
  for (const row of table(values, 0)) {
    const keys = Object.keys(row);
    const rbmCode = normId(valueOf(row, keys, 'RBM Code', 'BE Code', 'Code'));
    const fullName = valueOf(row, keys, 'RBM Name', 'Name').trim();
    if (!rbmCode || !fullName) continue;
    out.push({
      rbmCode,
      fullName,
      payrollId: textOrNull(valueOf(row, keys, 'Payroll Employee Code', 'Payroll Employee ID')),
      officialEmail: normEmail(valueOf(row, keys, 'Official Email', 'Email')),
      phone: textOrNull(valueOf(row, keys, 'Mobile Number', 'Mobile No.', 'Mobile')),
    });
  }
  return out;
}

export interface OtherDeptRow {
  payrollId: string;
  fullName: string;
  designation: string | null;
  departmentName: string;
  officialEmail: string | null;
  phone: string | null;
  joiningDate: string | null;
  supervisorPayrollId: string | null;
  sheetRole: string | null;
}

export function parseOtherDepartments(values: string[][]): OtherDeptRow[] {
  const out: OtherDeptRow[] = [];
  for (const row of table(values, 0)) {
    const keys = Object.keys(row);
    const payrollId = textOrNull(valueOf(row, keys, 'Payroll Employee Code', 'Payroll Employee ID'));
    const fullName = valueOf(row, keys, 'Name').trim();
    if (!payrollId || !fullName) continue;
    out.push({
      payrollId,
      fullName,
      designation: textOrNull(valueOf(row, keys, 'Designation')),
      departmentName: valueOf(row, keys, 'Department').trim() || 'Other',
      officialEmail: normEmail(valueOf(row, keys, 'Official Email', 'Email')),
      phone: textOrNull(valueOf(row, keys, 'Mobile No.', 'Mobile Number', 'Mobile')),
      joiningDate: dateOf(valueOf(row, keys, 'Joining Date')),
      supervisorPayrollId: textOrNull(valueOf(row, keys, 'Supervisor (Payroll Code)', 'Supervisor')),
      sheetRole: normalizeSheetRole(valueOf(row, keys, 'LeadFlow Role')),
    });
  }
  return out;
}

/**
 * Merge the four tabs into one people list with supervisor links
 * resolved INSIDE the set. A person found in two tabs (e.g. an RBM
 * who also holds a field Code) merges on payrollId, then
 * officialEmail, then fieldCode/rbmCode — the first non-empty
 * value of each field wins, sheet order: recruitment, RBM, other.
 */
export function buildDirectoryPeople(input: {
  recruitment: RecruitmentRow[];
  payrollMap: Map<string, PayrollMapEntry>;
  rbm: RbmRow[];
  other: OtherDeptRow[];
}): DirectoryPerson[] {
  const people: DirectoryPerson[] = [];
  const byFieldCode = new Map<string, DirectoryPerson>();
  const byPayroll = new Map<string, DirectoryPerson>();
  const byEmail = new Map<string, DirectoryPerson>();
  const byRbm = new Map<string, DirectoryPerson>();

  const index = (p: DirectoryPerson) => {
    if (p.fieldCode) byFieldCode.set(normId(p.fieldCode), p);
    if (p.payrollId) byPayroll.set(normId(p.payrollId), p);
    if (p.officialEmail) byEmail.set(p.officialEmail, p);
    if (p.rbmCode) byRbm.set(normId(p.rbmCode), p);
  };
  const find = (c: { fieldCode?: string | null; payrollId?: string | null; officialEmail?: string | null; rbmCode?: string | null }): DirectoryPerson | null =>
    (c.payrollId ? byPayroll.get(normId(c.payrollId)) : undefined) ||
    (c.officialEmail ? byEmail.get(c.officialEmail) : undefined) ||
    (c.fieldCode ? byFieldCode.get(normId(c.fieldCode)) : undefined) ||
    (c.rbmCode ? byRbm.get(normId(c.rbmCode)) : undefined) ||
    null;
  const mergeInto = (target: DirectoryPerson, patch: Partial<DirectoryPerson>) => {
    for (const [k, v] of Object.entries(patch)) {
      if (v !== null && v !== undefined && v !== '' && (target as any)[k] == null) {
        (target as any)[k] = v;
      }
    }
    index(target);
  };

  // 1) Recruitment Database (field force) + Identity Map enrichment.
  for (const r of input.recruitment) {
    const mapped = input.payrollMap.get(normId(r.fieldCode));
    const person: DirectoryPerson = {
      fieldCode: r.fieldCode,
      payrollId: mapped?.payrollId ?? null,
      officialEmail: mapped?.officialEmail ?? null,
      rbmCode: null,
      fullName: r.fullName,
      designation: r.designation,
      tier: r.tier,
      phone: r.phone,
      joiningDate: r.joiningDate,
      departmentName: 'Retail Sales',
      supervisorKey: null, // resolved below, once everyone exists
      sheetRole: null,
      source: 'recruitment',
    };
    (person as any)._chainCodes = r.chainCodes;
    people.push(person);
    index(person);
  }

  // 2) RBM Directory (+ Identity Map entries keyed by BE code).
  for (const r of input.rbm) {
    const mapped = input.payrollMap.get(normId(r.rbmCode));
    const payrollId = r.payrollId ?? mapped?.payrollId ?? null;
    const officialEmail = r.officialEmail ?? mapped?.officialEmail ?? null;
    const existing = find({ payrollId, officialEmail, rbmCode: r.rbmCode });
    if (existing) {
      mergeInto(existing, { payrollId, officialEmail, rbmCode: r.rbmCode, phone: r.phone });
      continue;
    }
    const person: DirectoryPerson = {
      fieldCode: null,
      payrollId,
      officialEmail,
      rbmCode: r.rbmCode,
      fullName: r.fullName,
      designation: 'RBM',
      tier: 'RBM',
      phone: r.phone,
      joiningDate: null,
      departmentName: 'Retail Sales',
      supervisorKey: null,
      sheetRole: null,
      source: 'rbm',
    };
    people.push(person);
    index(person);
  }

  // 3) Other Departments (payroll-only staff, explicit role).
  for (const r of input.other) {
    const existing = find({ payrollId: r.payrollId, officialEmail: r.officialEmail });
    if (existing) {
      mergeInto(existing, {
        payrollId: r.payrollId,
        officialEmail: r.officialEmail,
        designation: r.designation,
        phone: r.phone,
        joiningDate: r.joiningDate,
      });
      if (r.sheetRole) existing.sheetRole = r.sheetRole;
      if (r.supervisorPayrollId) existing.supervisorKey = normId(r.supervisorPayrollId);
      continue;
    }
    const person: DirectoryPerson = {
      fieldCode: null,
      payrollId: r.payrollId,
      officialEmail: r.officialEmail,
      rbmCode: null,
      fullName: r.fullName,
      designation: r.designation,
      tier: null,
      phone: r.phone,
      joiningDate: r.joiningDate,
      departmentName: r.departmentName,
      supervisorKey: r.supervisorPayrollId ? normId(r.supervisorPayrollId) : null,
      sheetRole: r.sheetRole,
      source: 'other-departments',
    };
    people.push(person);
    index(person);
  }

  // 4) Supervisor resolution for retail rows: nearest chain code
  //    that is not the person's own code and resolves to a person
  //    in the set (by field code, or by RBM/BE code at the top).
  for (const person of people) {
    const chain: string[] = (person as any)._chainCodes || [];
    delete (person as any)._chainCodes;
    if (person.source !== 'recruitment') continue;
    for (const code of chain) {
      if (person.fieldCode && normId(code) === normId(person.fieldCode)) continue;
      const sup = byFieldCode.get(normId(code)) || byRbm.get(normId(code));
      if (sup && sup !== person) {
        person.supervisorKey = sup.fieldCode ? normId(sup.fieldCode) : sup.rbmCode ? normId(sup.rbmCode) : sup.payrollId ? normId(sup.payrollId) : null;
        break;
      }
    }
  }

  return people;
}

/**
 * Mahadi's role derivation: >= 1 subordinate (inside the directory
 * set) -> TEAM_LEAD, else EMPLOYEE. An explicit sheet role
 * (Other Departments) always wins. MANAGER/ADMIN/C_LEVEL are never
 * derived here.
 */
export function deriveDirectoryRoles(people: DirectoryPerson[]): Map<DirectoryPerson, string> {
  const subordinateCount = new Map<string, number>();
  for (const p of people) {
    if (p.supervisorKey) subordinateCount.set(p.supervisorKey, (subordinateCount.get(p.supervisorKey) || 0) + 1);
  }
  const out = new Map<DirectoryPerson, string>();
  for (const p of people) {
    if (p.sheetRole) {
      out.set(p, p.sheetRole);
      continue;
    }
    const keys = [p.fieldCode, p.payrollId, p.rbmCode].filter(Boolean).map(k => normId(String(k)));
    const hasSubordinate = keys.some(k => (subordinateCount.get(k) || 0) > 0);
    out.set(p, hasSubordinate ? 'TEAM_LEAD' : 'EMPLOYEE');
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Database sync                                                       */
/* ------------------------------------------------------------------ */

type SheetReader = (range: string) => Promise<string[][]>;

const EMPLOYEE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,29}$/;
const DERIVED_ROLES = new Set(['EMPLOYEE', 'TEAM_LEAD']);

function employeeIdFor(person: DirectoryPerson): string | null {
  const candidates = [person.payrollId, person.fieldCode, person.rbmCode]
    .map(v => (v ? normId(v) : ''))
    .filter(Boolean);
  for (const c of candidates) {
    if (EMPLOYEE_ID_RE.test(c)) return c;
  }
  return null;
}

async function resolveDepartmentIdByName(exec: { query: Function }, name: string): Promise<string | null> {
  const clean = String(name || '').trim() || 'Retail Sales';
  const found = await exec.query(
    `SELECT id FROM departments WHERE LOWER(department_name) = LOWER($1) LIMIT 1`,
    [clean]
  );
  if (found.rows[0]) return found.rows[0].id;
  const code = clean.toUpperCase().replace(/[^A-Z0-9]+/g, '_').slice(0, 30) || 'DEPT';
  const inserted = await exec.query(
    `INSERT INTO departments (department_code, department_name, is_active, created_at, updated_at)
     VALUES ($1, $2, TRUE, NOW(), NOW())
     ON CONFLICT (department_code) DO UPDATE SET updated_at = NOW()
     RETURNING id`,
    [code, clean]
  );
  return inserted.rows[0]?.id || null;
}

async function resolveRoleIdByCode(exec: { query: Function }, roleCode: string): Promise<string | null> {
  const code = String(roleCode || '').trim().toUpperCase();
  const found = await exec.query(`SELECT id FROM roles WHERE UPPER(role_code) = $1 LIMIT 1`, [code]);
  if (found.rows[0]) return found.rows[0].id;
  const inserted = await exec.query(
    `INSERT INTO roles (role_code, role_name, hierarchy_level, is_active, created_at, updated_at)
     VALUES ($1, $2, 99, TRUE, NOW(), NOW())
     ON CONFLICT (role_code) DO UPDATE SET updated_at = NOW()
     RETURNING id`,
    [code, code]
  );
  return inserted.rows[0]?.id || null;
}

interface ExistingUser {
  id: string;
  employee_id: string;
  role_code: string | null;
  is_active: boolean | null;
  last_login: string | null;
  password_is_temp: boolean | null;
  directory_source: string | null;
}

/** Every existing user matched by ANY of the person's identifiers. */
async function findExistingUsers(exec: { query: Function }, person: DirectoryPerson): Promise<ExistingUser[]> {
  const result = await exec.query(
    `SELECT u.id, u.employee_id, r.role_code, u.is_active, u.last_login, u.password_is_temp, u.directory_source
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
      WHERE ($1::text IS NOT NULL AND UPPER(u.field_code) = UPPER($1))
         OR ($2::text IS NOT NULL AND UPPER(u.payroll_id) = UPPER($2))
         OR ($2::text IS NOT NULL AND UPPER(u.employee_id) = UPPER($2))
         OR ($3::text IS NOT NULL AND LOWER(u.official_email) = LOWER($3))
         OR ($3::text IS NOT NULL AND LOWER(u.email) = LOWER($3))
         OR ($1::text IS NOT NULL AND UPPER(u.employee_id) = UPPER($1))
         OR ($1::text IS NOT NULL AND UPPER(u.idra_fa_code) = UPPER($1))`,
    [person.fieldCode, person.payrollId, person.officialEmail]
  );
  return result.rows as ExistingUser[];
}

/**
 * Run one directory sync. `readRange` is injectable for tests; the
 * default is the shared service-account sheet reader.
 */
export async function syncDirectory(options: { readRange?: SheetReader } = {}): Promise<DirectorySyncReport> {
  const readRange = options.readRange ?? readGoogleSheetRange;
  const report: DirectorySyncReport = {
    status: 'completed',
    created: 0,
    updated: 0,
    deactivated: 0,
    skipped: 0,
    tempPasswordConfigured: Boolean((process.env[DIRECTORY_TEMP_PASSWORD_ENV] || '').trim()),
    warnings: [],
  };

  let people: DirectoryPerson[];
  try {
    const [recruitmentValues, payrollValues, rbmValues, otherValues] = await Promise.all([
      readRange(RECRUITMENT_RANGE),
      readRange(PAYROLL_MAP_RANGE),
      readRange(RBM_RANGE),
      readRange(OTHER_DEPT_RANGE),
    ]);
    people = buildDirectoryPeople({
      recruitment: parseRecruitment(recruitmentValues),
      payrollMap: parsePayrollMap(payrollValues),
      rbm: parseRbmDirectory(rbmValues),
      other: parseOtherDepartments(otherValues),
    });
  } catch (error: any) {
    report.status = 'failed';
    report.error = error?.message || 'Directory sheet read failed.';
    await recordSyncRun(report).catch(() => undefined);
    return report;
  }

  if (people.length === 0) {
    report.status = 'failed';
    report.error = 'Directory sheet returned no people — nothing synced (deactivation skipped).';
    await recordSyncRun(report).catch(() => undefined);
    return report;
  }

  const roles = deriveDirectoryRoles(people);
  const tempPassword = (process.env[DIRECTORY_TEMP_PASSWORD_ENV] || '').trim();
  const tempHash = tempPassword ? await bcrypt.hash(tempPassword, 10) : null;
  if (!tempHash) {
    report.warnings.push(
      `${DIRECTORY_TEMP_PASSWORD_ENV} is not set — new users were created with a locked random password and cannot sign in until Mahadi sets the env var and the sync runs again.`
    );
  } else {
    // Password policy (Mahadi 2026-12-10): the provisioning temp
    // is always flagged must-change + password_is_temp, so a
    // non-compliant env value can still bootstrap sign-in — but
    // warn loudly so Mahadi rotates it to a compliant one.
    try {
      const { validateNewPassword } = await import('./SecurityPolicyService.js');
      const check = await validateNewPassword(tempPassword);
      if (!check.ok) {
        report.warnings.push(
          `${DIRECTORY_TEMP_PASSWORD_ENV} does not satisfy the password policy (${check.message}) It is issued only as a flagged temporary password (must change at first sign-in) — please set a compliant value.`
        );
      }
    } catch { /* policy read is advisory here; temp flag stands */ }
  }

  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Pass 1 — create / enrich people (no manager links yet).
    const userIdByKey = new Map<string, string>();
    const rememberKeys = (person: DirectoryPerson, userId: string) => {
      for (const k of [person.fieldCode, person.payrollId, person.rbmCode]) {
        if (k) userIdByKey.set(normId(k), userId);
      }
    };

    for (const person of people) {
      const matches = await findExistingUsers(client, person);
      const distinctIds = [...new Set(matches.map(m => m.id))];
      if (distinctIds.length > 1) {
        report.skipped += 1;
        report.warnings.push(
          `Ambiguous identity for "${person.fullName}" — identifiers match ${distinctIds.length} different users; skipped (never merges accounts).`
        );
        continue;
      }

      const desiredRole = roles.get(person) || 'EMPLOYEE';
      const departmentId = await resolveDepartmentIdByName(client, person.departmentName);

      if (distinctIds.length === 0) {
        const employeeId = employeeIdFor(person);
        if (!employeeId) {
          report.skipped += 1;
          report.warnings.push(`No usable Employee ID for "${person.fullName}" — skipped.`);
          continue;
        }
        const roleId = await resolveRoleIdByCode(client, desiredRole);
        const passwordHash = tempHash ?? (await bcrypt.hash(randomBytes(24).toString('base64'), 10));
        const inserted = await client.query(
          `INSERT INTO users (employee_id, full_name, email, phone, password, role_id, department_id,
                              designation, joining_date, is_active, account_status, must_change_password,
                              password_is_temp, field_code, payroll_id, official_email,
                              directory_source, synced_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE,'ACTIVE',TRUE,TRUE,$10,$11,$12,'sheet-sync',NOW(),NOW(),NOW())
           RETURNING id`,
          [
            employeeId,
            person.fullName,
            person.officialEmail,
            person.phone,
            passwordHash,
            roleId,
            departmentId,
            person.designation || person.tier || desiredRole,
            person.joiningDate,
            person.fieldCode ? normId(person.fieldCode) : null,
            person.payrollId ? normId(person.payrollId) : null,
            person.officialEmail,
          ]
        );
        report.created += 1;
        rememberKeys(person, inserted.rows[0].id);
        continue;
      }

      // Existing user: enrich identity + directory fields. The
      // password is touched ONLY to (re)issue the temp password to
      // a never-logged-in temp account once the env var exists.
      const existing = matches[0];
      const currentRole = String(existing.role_code || '').toUpperCase();
      const isProtectedAccount =
        normId(existing.employee_id) === 'ADMIN' || currentRole === 'ADMIN' || currentRole === 'SUPERADMIN';
      let nextRoleId: string | null = null;
      if (!isProtectedAccount) {
        if (person.sheetRole) {
          nextRoleId = await resolveRoleIdByCode(client, person.sheetRole);
        } else if (DERIVED_ROLES.has(currentRole)) {
          nextRoleId = await resolveRoleIdByCode(client, desiredRole);
        }
      }
      const reissueTemp =
        Boolean(tempHash) && existing.password_is_temp === true && !existing.last_login;
      await client.query(
        `UPDATE users SET
           full_name = $2,
           phone = COALESCE($3, phone),
           designation = COALESCE($4, designation),
           joining_date = COALESCE(joining_date, $5),
           department_id = COALESCE($6, department_id),
           field_code = COALESCE(field_code, $7),
           payroll_id = COALESCE(payroll_id, $8),
           official_email = COALESCE(official_email, $9),
           email = COALESCE(email, $9),
           role_id = COALESCE($10, role_id),
           password = CASE WHEN $11 THEN $12 ELSE password END,
           must_change_password = CASE WHEN $11 THEN TRUE ELSE must_change_password END,
           directory_source = 'sheet-sync',
           synced_at = NOW(),
           updated_at = NOW()
         WHERE id = $1`,
        [
          existing.id,
          person.fullName,
          person.phone,
          person.designation,
          person.joiningDate,
          departmentId,
          person.fieldCode ? normId(person.fieldCode) : null,
          person.payrollId ? normId(person.payrollId) : null,
          person.officialEmail,
          nextRoleId,
          reissueTemp,
          tempHash,
        ]
      );
      report.updated += 1;
      rememberKeys(person, existing.id);
    }

    // Pass 2 — manager links from the sheet tree.
    for (const person of people) {
      if (!person.supervisorKey) continue;
      const ownKeys = [person.fieldCode, person.payrollId, person.rbmCode]
        .filter(Boolean)
        .map(k => normId(String(k)));
      const ownId = ownKeys.map(k => userIdByKey.get(k)).find(Boolean);
      const managerId = userIdByKey.get(normId(person.supervisorKey));
      if (!ownId || !managerId || ownId === managerId) continue;
      // Cycle guard: walk up the proposed chain inside this sync's
      // own link map; a loop in sheet data skips the link.
      let cursor: string | undefined = managerId;
      const seen = new Set<string>([ownId]);
      let cycle = false;
      const linkOf = new Map<string, string>();
      for (const p of people) {
        if (!p.supervisorKey) continue;
        const pk = [p.fieldCode, p.payrollId, p.rbmCode].filter(Boolean).map(k => normId(String(k)));
        const pid = pk.map(k => userIdByKey.get(k)).find(Boolean);
        const mid = userIdByKey.get(normId(p.supervisorKey));
        if (pid && mid && pid !== mid) linkOf.set(pid, mid);
      }
      while (cursor) {
        if (seen.has(cursor)) { cycle = true; break; }
        seen.add(cursor);
        cursor = linkOf.get(cursor);
      }
      if (cycle) {
        report.warnings.push(`Reporting cycle in sheet data for "${person.fullName}" — manager link skipped.`);
        continue;
      }
      await client.query(`UPDATE users SET manager_id = $2, updated_at = NOW() WHERE id = $1`, [ownId, managerId]);
    }

    // Deactivation: directory-managed users missing from the sheet.
    const syncedIds = [...new Set(userIdByKey.values())];
    if (syncedIds.length > 0) {
      const deactivated = await client.query(
        `UPDATE users
            SET is_active = FALSE, account_status = 'INACTIVE', updated_at = NOW()
          WHERE directory_source = 'sheet-sync'
            AND is_active = TRUE
            AND UPPER(employee_id) <> 'ADMIN'
            AND id <> ALL($1::uuid[])
            AND role_id NOT IN (SELECT id FROM roles WHERE UPPER(role_code) IN ('ADMIN', 'SUPERADMIN'))
          RETURNING id`,
        [syncedIds]
      );
      report.deactivated = deactivated.rowCount ?? 0;
    }

    await recomputeReportingChains(client);
    await client.query('COMMIT');
  } catch (error: any) {
    try { await client.query('ROLLBACK'); } catch { /* ignore */ }
    report.status = 'failed';
    report.error = error?.message || 'Directory sync failed.';
  } finally {
    client.release();
  }

  await recordSyncRun(report).catch(() => undefined);

  // Identity unification: directory people provision/link into the
  // shared LH store so one credential opens every app. Best-effort
  // fire-and-forget (the LH sheet-sync provisions the same sheet;
  // this is the link insurance, idempotent create-or-link).
  if (report.status === 'completed') {
    void (async () => {
      for (const person of people) {
        await provisionIdentityBestEffort(
          {
            employee_id: person.fieldCode || person.rbmCode || undefined,
            payroll_employee_id: person.payrollId || undefined,
            full_name: person.fullName,
            mobile: person.phone || '',
            designation: person.designation || person.tier || undefined,
            official_email: person.officialEmail || undefined,
            supervisor_id: person.supervisorKey || undefined,
            leadflow_role: roles.get(person) || undefined,
          },
          'directory-sync'
        );
      }
    })().catch(() => undefined);
  }
  return report;
}

async function recordSyncRun(report: DirectorySyncReport): Promise<void> {
  const pool = getPool();
  await pool.query(
    `INSERT INTO directory_sync_runs (source, status, created_count, updated_count, deactivated_count, skipped_count, warnings, error_message, started_at, finished_at)
     VALUES ('sheet-sync', $1, $2, $3, $4, $5, $6::jsonb, $7, NOW(), NOW())`,
    [
      report.status,
      report.created,
      report.updated,
      report.deactivated,
      report.skipped,
      JSON.stringify(report.warnings),
      report.error || null,
    ]
  );
}

export async function latestSyncRun(): Promise<any | null> {
  const pool = getPool();
  const result = await pool.query(
    `SELECT id, source, status, created_count, updated_count, deactivated_count, skipped_count, warnings, error_message, started_at, finished_at
       FROM directory_sync_runs ORDER BY started_at DESC LIMIT 1`
  );
  return result.rows[0] || null;
}
