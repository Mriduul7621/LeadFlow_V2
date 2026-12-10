/**
 * userBulkImport.ts — Bulk user import validation + provisioning helpers.
 * ------------------------------------------------------------------
 * Pure + DB-aware helpers for the Users bulk import workflow.
 * PostgreSQL remains authoritative; this module never trusts client preview.
 *
 * Design mirrors lead bulk import architecture:
 *  - reference data loaded in bulk (no N+1)
 *  - same-batch manager resolution (order independent)
 *  - hierarchy safety via existing validateReportingLink semantics
 *  - password handling: hash server-side, never store plaintext, return once
 */

import crypto from 'crypto';

import {
  DEFAULT_HIERARCHY_RULES,
  UNASSIGNED_LEVEL,
  reportingLinkWarnings,
  reportingManagerRequiredError,
  type HierarchyRulesShape,
} from '../utils/reportingRules.js';
import { USER_BULK_IMPORT_MAX_ROWS_CEILING } from '../services/operationsLimits.js';

// NOTE (DZ-4): this module must NOT statically import
// SecurityPolicyService — that service imports production/shared.ts,
// whose JWT_SECRET is captured at module load. Test files import
// this module at the top level, before their before() sets
// process.env.JWT_SECRET, so a static edge here would load the
// shared module with the wrong secret and every Bearer token would
// verify as invalid. The literal defaults below mirror
// DEFAULT_PASSWORD_POLICY (Mahadi 2026-12-10: min 6 + capital/
// small/number required); the live policy is passed in by routes.

/**
 * DZ-2 (audit §4, G2): the ceiling for the user bulk-import row cap.
 * The effective cap is a Settings value (OperationsSettingsService)
 * that may only lower this number; this constant is the ceiling and
 * the default. Kept exported for the test suite and for callers that
 * need the ceiling without a settings read.
 */
export const USER_BULK_MAX_ROWS = USER_BULK_IMPORT_MAX_ROWS_CEILING;

export type ImportMode = 'createOnly' | 'createAndUpdate';

export interface RawUserBulkRow {
  rowNumber: number; // 1-based data row number (sheet row = rowNumber+1)
  employeeId: string;
  fullName: string;
  email?: string;
  phone?: string;
  designation?: string;
  department: string;
  role: string;
  reportingManagerEmployeeId?: string;
  team?: string;
  temporaryPassword?: string;
  mustChangePassword?: string | boolean;
  status?: string;
  /** 064: optional IDRA FA Code (client maps the Code / FA Code headers). */
  idraFaCode?: string;
}

export interface NormalizedUserBulkRow {
  rowNumber: number;
  employeeId: string; // normalized uppercase
  fullName: string;
  email: string; // normalized lowercase (may be empty, server will fallback)
  phone: string;
  designation: string;
  department: string; // raw input for resolution
  role: string; // raw input for resolution
  reportingManagerEmployeeId: string; // normalized uppercase (may be empty)
  team: string;
  temporaryPassword: string; // raw (may be empty)
  mustChangePasswordRaw: string | boolean | undefined;
  statusRaw: string | undefined;
  // parsed
  mustChangePassword: boolean; // default true
  isActive: boolean; // default true
  statusLabel: 'Active' | 'Inactive';
  /** 064: normalized uppercase (may be empty — optional). */
  idraFaCode: string;
}

export interface ReferenceMaps {
  roleByCode: Map<string, { id: string; role_code: string; role_name: string; hierarchy_level: number; is_active: boolean }>;
  roleByName: Map<string, { id: string; role_code: string; role_name: string; hierarchy_level: number; is_active: boolean }>;
  deptByCode: Map<string, { id: string; department_code: string; department_name: string; is_active: boolean }>;
  deptByName: Map<string, { id: string; department_code: string; department_name: string; is_active: boolean }>;
  teamByCode: Map<string, { id: string; team_code: string; team_name: string; is_active: boolean }>;
  teamByName: Map<string, { id: string; team_code: string; team_name: string; is_active: boolean }>;
  existingByEmpId: Map<string, { id: string; employee_id: string; email: string; role_id: string | null; department_id: string | null; department_ids?: string[]; team_id: string | null; manager_id: string | null; is_active: boolean; role_code: string | null; hierarchy_level: number; department_code?: string | null }>;
  existingByEmail: Map<string, { id: string; employee_id: string; email: string }>;
  /** 064: FA code (uppercase) -> the account that already holds it.
   *  Polish batch: carries the FULL entry (same object as
   *  existingByEmpId) so a manager value that is an FA code resolves
   *  with the same active/department/level facts as an Employee ID. */
  existingByFaCode: Map<string, { id: string; employee_id: string; email: string; role_id: string | null; department_id: string | null; department_ids?: string[]; team_id: string | null; manager_id: string | null; is_active: boolean; role_code: string | null; hierarchy_level: number; department_code?: string | null }>;
  allUsersManagerMap: Map<string, string | null>; // employee_id uppercase -> manager employee_id uppercase or null
  allUsersById: Map<string, string>; // user id -> employee_id uppercase
  existingById: Map<string, { id: string; employee_id: string; role_id: string | null; department_id: string | null; hierarchy_level: number; role_code: string | null; is_active: boolean }>;
}

export interface RowValidationResult {
  rowNumber: number;
  employeeId: string;
  fullName: string;
  email: string;
  roleInput: string;
  roleResolved?: string;
  roleId?: string;
  roleLevel?: number;
  departmentInput: string;
  departmentResolved?: string;
  departmentId?: string;
  teamInput: string;
  teamResolved?: string;
  teamId?: string | null;
  managerInput: string;
  managerResolved?: string; // employee_id
  managerId?: string | null; // uuid
  managerIsSameBatch: boolean;
  action: 'Create' | 'Update' | 'Skip' | 'Error';
  isValid: boolean;
  errors: string[];
  warnings: string[];
  // for commit phase
  normalized: NormalizedUserBulkRow;
  isUpdate: boolean;
  existingUserId?: string;
  mustChangePassword: boolean;
  isActive: boolean;
  temporaryPassword?: string; // only for create, may be generated later
}

export interface BulkPreviewResult {
  totalRows: number;
  validRows: number;
  rowsToCreate: number;
  rowsToUpdate: number;
  errorRows: number;
  warningRows: number;
  rows: RowValidationResult[];
  fileName?: string;
  mode: ImportMode;
}

const EMPLOYEE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{1,29}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function clean(value: any): string {
  return String(value == null ? '' : value).trim();
}

export function normalizeEmployeeId(value: any): string {
  return clean(value).toUpperCase();
}

/** 064: an FA code normalizes exactly like an Employee ID. */
export function normalizeIdraFaCode(value: any): string {
  return clean(value).toUpperCase();
}

export function normalizeEmail(value: any): string {
  return clean(value).toLowerCase();
}

/** Shared password-policy shape (mirror of SecurityPolicyService's
 * PasswordPolicy — duplicated here only to avoid the static import
 * cycle noted above; routes pass the live value in). */
export interface BulkPasswordPolicy {
  minLength: number;
  requireUppercase: boolean;
  requireLowercase: boolean;
  requireNumber: boolean;
}

export const DEFAULT_BULK_PASSWORD_POLICY: BulkPasswordPolicy = {
  minLength: 6,
  requireUppercase: true,
  requireLowercase: true,
  requireNumber: true,
};

function resolveBulkPolicy(policy?: number | BulkPasswordPolicy): BulkPasswordPolicy {
  if (typeof policy === 'number') return { ...DEFAULT_BULK_PASSWORD_POLICY, minLength: policy };
  return policy ?? { ...DEFAULT_BULK_PASSWORD_POLICY };
}

/**
 * Server-generated temporary password: always satisfies the live
 * policy (length at least max(10, minLength), one of each required
 * class guaranteed, crypto-random, unambiguous charset) and is
 * flagged must-change by the caller.
 */
export function generateTempPassword(length = 10, policy?: BulkPasswordPolicy): string {
  const pol = resolveBulkPolicy(policy);
  const size = Math.max(length, pol.minLength, 10);
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digits = '23456789';
  const all = upper + lower + digits;
  const pick = (set: string) => set[crypto.randomInt(set.length)];
  const chars: string[] = [];
  if (pol.requireUppercase) chars.push(pick(upper));
  if (pol.requireLowercase) chars.push(pick(lower));
  if (pol.requireNumber) chars.push(pick(digits));
  while (chars.length < size) chars.push(pick(all));
  // Fisher-Yates with crypto randomness so guaranteed classes
  // are not in predictable positions.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export function validatePasswordPolicy(pw: string, policy: number | BulkPasswordPolicy = DEFAULT_BULK_PASSWORD_POLICY): string | null {
  if (!pw) return null; // blank allowed, will be generated
  const pol = resolveBulkPolicy(policy);
  const missing: string[] = [];
  if (pw.length < pol.minLength) missing.push(`at least ${pol.minLength} characters`);
  if (pol.requireUppercase && !/[A-Z]/.test(pw)) missing.push('at least one capital letter (A-Z)');
  if (pol.requireLowercase && !/[a-z]/.test(pw)) missing.push('at least one small letter (a-z)');
  if (pol.requireNumber && !/[0-9]/.test(pw)) missing.push('at least one number (0-9)');
  if (missing.length) return `Temporary password must have ${missing.join(', ')}`;
  return null;
}

export function parseMustChangePassword(raw: any): { value: boolean; error?: string } {
  if (raw === undefined || raw === null || clean(raw) === '') {
    return { value: true }; // default TRUE
  }
  if (typeof raw === 'boolean') return { value: raw };
  const s = clean(raw).toLowerCase();
  if (['yes', 'y', 'true', '1', 't'].includes(s)) return { value: true };
  if (['no', 'n', 'false', '0', 'f'].includes(s)) return { value: false };
  return { value: true, error: `Must Change Password value \"${raw}\" is not Yes/No` };
}

export function parseStatus(raw: any): { isActive: boolean; label: 'Active' | 'Inactive'; error?: string } {
  if (raw === undefined || raw === null || clean(raw) === '') {
    return { isActive: true, label: 'Active' };
  }
  const s = clean(raw).toLowerCase();
  if (['active', '1', 'true', 'yes', 'enabled'].includes(s)) return { isActive: true, label: 'Active' };
  if (['inactive', '0', 'false', 'no', 'disabled'].includes(s)) return { isActive: false, label: 'Inactive' };
  return { isActive: true, label: 'Active', error: `Status \"${raw}\" must be Active or Inactive` };
}

export function normalizeUserBulkRow(raw: RawUserBulkRow): NormalizedUserBulkRow {
  const empId = normalizeEmployeeId(raw.employeeId);
  const email = normalizeEmail(raw.email || '');
  const managerEmp = normalizeEmployeeId(raw.reportingManagerEmployeeId || '');
  const mustParsed = parseMustChangePassword(raw.mustChangePassword);
  const statusParsed = parseStatus(raw.status);

  return {
    rowNumber: raw.rowNumber,
    employeeId: empId,
    fullName: clean(raw.fullName),
    email,
    phone: clean(raw.phone || ''),
    designation: clean(raw.designation || ''),
    department: clean(raw.department),
    role: clean(raw.role),
    reportingManagerEmployeeId: managerEmp,
    team: clean(raw.team || ''),
    temporaryPassword: clean(raw.temporaryPassword || ''),
    mustChangePasswordRaw: raw.mustChangePassword,
    statusRaw: raw.status,
    mustChangePassword: mustParsed.value,
    isActive: statusParsed.isActive,
    statusLabel: statusParsed.label,
    idraFaCode: normalizeIdraFaCode((raw as any).idraFaCode || ''),
  };
}

/**
 * Build reference maps from DB rows.
 * Expects:
 *  roles: { id, role_code, role_name, hierarchy_level, is_active }
 *  departments: { id, department_code, department_name, is_active }
 *  teams: { id, team_code, team_name, is_active }
 *  existingUsers: users with role info
 */
export function buildReferenceMaps(opts: {
  roles: Array<{ id: string; role_code: string; role_name: string; hierarchy_level: number; is_active?: boolean; status?: string }>;
  departments: Array<{ id: string; department_code: string; department_name: string; is_active?: boolean; status?: string }>;
  teams: Array<{ id: string; team_code: string; team_name: string; is_active?: boolean; status?: string }>;
  existingUsers: Array<{ id: string; employee_id: string; email: string; role_id: string | null; department_id: string | null; department_ids?: string[]; team_id: string | null; manager_id: string | null; is_active?: boolean; account_status?: string; role_code?: string | null; hierarchy_level?: number | null; idra_fa_code?: string | null }>;
  allUsers: Array<{ id: string; employee_id: string; manager_id: string | null }>;
}): ReferenceMaps {
  const roleByCode = new Map<string, any>();
  const roleByName = new Map<string, any>();
  for (const r of opts.roles) {
    const active = r.is_active !== false && String(r.status || '').toUpperCase() !== 'INACTIVE';
    const entry = {
      id: r.id,
      role_code: r.role_code,
      role_name: r.role_name,
      hierarchy_level: Number(r.hierarchy_level) > 0 ? Number(r.hierarchy_level) : UNASSIGNED_LEVEL,
      is_active: active,
    };
    if (r.role_code) roleByCode.set(String(r.role_code).toUpperCase(), entry);
    if (r.role_name) roleByName.set(String(r.role_name).toUpperCase(), entry);
  }

  const deptByCode = new Map<string, any>();
  const deptByName = new Map<string, any>();
  for (const d of opts.departments) {
    const active = (d as any).is_active !== false && String((d as any).status || '').toUpperCase() !== 'INACTIVE';
    const entry = {
      id: d.id,
      department_code: (d as any).department_code || d.id,
      department_name: (d as any).department_name || (d as any).name || d.id,
      is_active: active,
    };
    if ((d as any).department_code) deptByCode.set(String((d as any).department_code).toUpperCase(), entry);
    if ((d as any).department_name) deptByName.set(String((d as any).department_name).toUpperCase(), entry);
    else if ((d as any).name) deptByName.set(String((d as any).name).toUpperCase(), entry);
  }

  const teamByCode = new Map<string, any>();
  const teamByName = new Map<string, any>();
  for (const t of opts.teams) {
    const active = (t as any).is_active !== false && String((t as any).status || '').toUpperCase() !== 'INACTIVE';
    const entry = {
      id: t.id,
      team_code: (t as any).team_code || t.id,
      team_name: (t as any).team_name || (t as any).name || t.id,
      is_active: active,
    };
    if ((t as any).team_code) teamByCode.set(String((t as any).team_code).toUpperCase(), entry);
    if ((t as any).team_name) teamByName.set(String((t as any).team_name).toUpperCase(), entry);
    else if ((t as any).name) teamByName.set(String((t as any).name).toUpperCase(), entry);
  }

  const existingByEmpId = new Map<string, any>();
  const existingByEmail = new Map<string, any>();
  const existingById = new Map<string, any>();
  // 064: FA code -> the account holding it, for the uniqueness check.
  const existingByFaCode = new Map<string, any>();
  for (const u of opts.existingUsers) {
    const active = u.is_active !== false && String(u.account_status || '').toUpperCase() !== 'INACTIVE';
    const empUpper = String(u.employee_id).toUpperCase();
    const entry = {
      id: u.id,
      employee_id: u.employee_id,
      email: String(u.email || '').toLowerCase(),
      role_id: u.role_id,
      department_id: u.department_id,
      // Active department memberships (primary + additional seats), when
      // the loader attached them — the manager department rule honours
      // additional seats exactly like manual create/edit.
      department_ids: Array.isArray((u as any).department_ids) ? (u as any).department_ids.map(String) : [],
      team_id: u.team_id,
      manager_id: u.manager_id,
      is_active: active,
      role_code: u.role_code || null,
      hierarchy_level: Number(u.hierarchy_level) > 0 ? Number(u.hierarchy_level) : UNASSIGNED_LEVEL,
    };
    existingByEmpId.set(empUpper, entry);
    if (u.email) existingByEmail.set(String(u.email).toLowerCase(), entry);
    existingById.set(u.id, entry);
    const faCode = String((u as any).idra_fa_code || '').trim().toUpperCase();
    if (faCode) existingByFaCode.set(faCode, entry);
  }

  const allUsersById = new Map<string, string>();
  const allUsersManagerMap = new Map<string, string | null>();
  for (const u of opts.allUsers) {
    const empUpper = String(u.employee_id).toUpperCase();
    allUsersById.set(u.id, empUpper);
  }
  for (const u of opts.allUsers) {
    const empUpper = String(u.employee_id).toUpperCase();
    let managerEmp: string | null = null;
    if (u.manager_id) {
      managerEmp = allUsersById.get(u.manager_id) || null;
    }
    allUsersManagerMap.set(empUpper, managerEmp);
  }

  return {
    roleByCode,
    roleByName,
    deptByCode,
    deptByName,
    teamByCode,
    teamByName,
    existingByEmpId,
    existingByEmail,
    existingByFaCode,
    allUsersManagerMap,
    allUsersById,
    existingById,
  };
}

function resolveRole(input: string, maps: ReferenceMaps): { role?: any; error?: string } {
  if (!input) return { error: 'Role is required' };
  const upper = input.toUpperCase();
  let role = maps.roleByCode.get(upper) || maps.roleByName.get(upper);
  if (!role) {
    // try exact code match case-insensitive already done; also try trimmed
    return { error: `Unknown Role \"${input}\"` };
  }
  if (!role.is_active) return { error: `Role \"${input}\" is inactive` };
  return { role };
}

function resolveDepartment(input: string, maps: ReferenceMaps): { dept?: any; error?: string } {
  if (!input) return { error: 'Department is required' };
  const upper = input.toUpperCase();
  let dept = maps.deptByCode.get(upper) || maps.deptByName.get(upper);
  if (!dept) return { error: `Unknown Department \"${input}\"` };
  if (!dept.is_active) return { error: `Department \"${input}\" is inactive` };
  return { dept };
}

function resolveTeam(input: string, maps: ReferenceMaps): { team?: any; error?: string } {
  if (!input) return { team: undefined }; // optional
  const upper = input.toUpperCase();
  let team = maps.teamByCode.get(upper) || maps.teamByName.get(upper);
  if (!team) return { error: `Unknown Team \"${input}\"` };
  if (!team.is_active) return { error: `Team \"${input}\" is inactive` };
  return { team };
}

/**
 * Main validation function.
 * - rows: normalized rows
 * - maps: reference maps
 * - mode: createOnly or createAndUpdate
 * - permissions: { canCreate, canEdit }
 */
export function validateBulkRows(opts: {
  rows: NormalizedUserBulkRow[];
  maps: ReferenceMaps;
  mode: ImportMode;
  permissions: { canCreate: boolean; canEdit: boolean };
  /** A1: the live password policy; defaults to min 6 + capital/small/number. */
  passwordMinLength?: number;
  passwordPolicy?: BulkPasswordPolicy;
  /**
   * DZ-7: the live hierarchy knobs; defaults to the code defaults
   * (gap 2, same-department flagged). Link SHAPE is a warning here,
   * never a row error — the rules only decide WHAT gets flagged.
   * The caller reads the live rules and passes them in (the commit
   * path reads them BEFORE `BEGIN`, never inside the transaction).
   */
  hierarchyRules?: HierarchyRulesShape;
}): BulkPreviewResult {
  const { rows, maps, mode, permissions } = opts;
  const passwordPolicy = opts.passwordPolicy ?? resolveBulkPolicy(opts.passwordMinLength);
  const hierarchyRules = opts.hierarchyRules ?? DEFAULT_HIERARCHY_RULES;

  // duplicate detection within file
  const empIdCount = new Map<string, number[]>();
  const emailCount = new Map<string, number[]>();
  // 064: the FA code is unique, so a duplicate inside the file is an error.
  const faCodeCount = new Map<string, number[]>();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (r.employeeId) {
      const arr = empIdCount.get(r.employeeId) || [];
      arr.push(i);
      empIdCount.set(r.employeeId, arr);
    }
    if (r.email) {
      const arr = emailCount.get(r.email) || [];
      arr.push(i);
      emailCount.set(r.email, arr);
    }
    if (r.idraFaCode) {
      const arr = faCodeCount.get(r.idraFaCode) || [];
      arr.push(i);
      faCodeCount.set(r.idraFaCode, arr);
    }
  }

  // Build batch manager map for cycle detection: employeeId -> managerEmployeeId (from batch)
  // Polish batch: a manager value may be an FA code (roster sheets
  // whose UM/BM/GM Code columns hold FA codes) — canonicalize it to
  // the manager's Employee ID so the cycle walk (keyed by employee
  // id) still sees the link. Employee ID match wins over FA code.
  const batchFaToEmp = new Map<string, string>();
  for (const r of rows) {
    if (r.idraFaCode) batchFaToEmp.set(r.idraFaCode, r.employeeId);
  }
  const canonicalManagerEmp = (value: string): string => {
    if (!value) return value;
    if (rows.some(r => r.employeeId === value) || maps.existingByEmpId.has(value)) return value;
    return batchFaToEmp.get(value)
      || maps.existingByFaCode.get(value)?.employee_id?.toUpperCase()
      || value;
  };
  const batchManagerMap = new Map<string, string | null>();
  for (const r of rows) {
    batchManagerMap.set(r.employeeId, r.reportingManagerEmployeeId ? canonicalManagerEmp(r.reportingManagerEmployeeId) : null);
  }

  // Combined manager map for cycle detection: batch overrides existing
  const combinedManagerMap = new Map<string, string | null>(maps.allUsersManagerMap);
  for (const [emp, mgr] of batchManagerMap.entries()) {
    combinedManagerMap.set(emp, mgr);
  }

  const results: RowValidationResult[] = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const errors: string[] = [];
    const warnings: string[] = [];

    // Required fields
    if (!row.employeeId) errors.push('Employee ID is required');
    else if (!EMPLOYEE_ID_RE.test(row.employeeId)) errors.push(`Employee ID \"${row.employeeId}\" is invalid (2-30 chars, letters/numbers/dot/dash/underscore)`);
    if (!row.fullName) errors.push('Full Name is required');
    if (!row.department) errors.push('Department is required');
    if (!row.role) errors.push('Role is required');

    // Email format
    if (row.email && !EMAIL_RE.test(row.email)) errors.push(`Email \"${row.email}\" is not a valid email address`);

    // 064: FA code format (same charset as the Employee ID) + file duplicates.
    if (row.idraFaCode && !EMPLOYEE_ID_RE.test(row.idraFaCode)) errors.push(`IDRA FA Code \"${row.idraFaCode}\" is invalid (2-30 chars, letters/numbers/dot/dash/underscore)`);

    // Duplicate within file
    if (row.employeeId && (empIdCount.get(row.employeeId)?.length || 0) > 1) {
      errors.push(`Duplicate Employee ID \"${row.employeeId}\" within the file`);
    }
    if (row.email && (emailCount.get(row.email)?.length || 0) > 1) {
      errors.push(`Duplicate Email \"${row.email}\" within the file`);
    }
    if (row.idraFaCode && (faCodeCount.get(row.idraFaCode)?.length || 0) > 1) {
      errors.push(`Duplicate IDRA FA Code \"${row.idraFaCode}\" within the file`);
    }

    // Must Change Password parsing
    const mustParsed = parseMustChangePassword(row.mustChangePasswordRaw);
    if (mustParsed.error) errors.push(mustParsed.error);
    const mustChangePassword = mustParsed.value;

    // Status parsing
    const statusParsed = parseStatus(row.statusRaw);
    if (statusParsed.error) errors.push(statusParsed.error);

    // Temporary password validation
    const pwError = validatePasswordPolicy(row.temporaryPassword, passwordPolicy);
    if (pwError) errors.push(pwError);

    // Resolve Role
    let resolvedRole: any = null;
    let roleId: string | undefined;
    let roleLevel: number | undefined;
    if (row.role) {
      const res = resolveRole(row.role, maps);
      if (res.error) errors.push(res.error);
      else {
        resolvedRole = res.role;
        roleId = resolvedRole.id;
        roleLevel = resolvedRole.hierarchy_level;
      }
    }

    // Resolve Department
    let resolvedDept: any = null;
    let deptId: string | undefined;
    if (row.department) {
      const res = resolveDepartment(row.department, maps);
      if (res.error) errors.push(res.error);
      else {
        resolvedDept = res.dept;
        deptId = resolvedDept.id;
      }
    }

    // Resolve Team
    let resolvedTeam: any = null;
    let teamId: string | null | undefined = undefined;
    if (row.team) {
      const res = resolveTeam(row.team, maps);
      if (res.error) errors.push(res.error);
      else {
        resolvedTeam = res.team;
        teamId = resolvedTeam ? resolvedTeam.id : null;
      }
    } else {
      teamId = null;
    }

    // Existing user lookup
    const existingByEmp = row.employeeId ? maps.existingByEmpId.get(row.employeeId) : undefined;
    const existingByEmail = row.email ? maps.existingByEmail.get(row.email) : undefined;

    // Email conflict: email belongs to another user
    if (row.email && existingByEmail && existingByEmp && existingByEmail.id !== existingByEmp.id) {
      errors.push(`Email \"${row.email}\" already belongs to another user (${existingByEmail.employee_id})`);
    } else if (row.email && !existingByEmp && existingByEmail) {
      errors.push(`Email \"${row.email}\" already belongs to another user (${existingByEmail.employee_id})`);
    }

    // 064: FA-code conflict — the code belongs to another account.
    // (An update row re-stating its OWN stored code is fine.)
    const existingByFaCode = row.idraFaCode ? maps.existingByFaCode.get(row.idraFaCode) : undefined;
    if (row.idraFaCode && existingByFaCode && (!existingByEmp || existingByFaCode.id !== existingByEmp.id)) {
      errors.push(`IDRA FA Code \"${row.idraFaCode}\" already belongs to another user (${existingByFaCode.employee_id})`);
    }

    // Determine action based on mode
    let action: RowValidationResult['action'] = 'Create';
    let isUpdate = false;
    let existingUserId: string | undefined;
    if (existingByEmp) {
      existingUserId = existingByEmp.id;
      if (mode === 'createOnly') {
        errors.push(`Employee ID \"${row.employeeId}\" already exists (Create Only mode)`);
        action = 'Error';
      } else {
        action = 'Update';
        isUpdate = true;
      }
    } else {
      action = 'Create';
      isUpdate = false;
    }

    // Permission checks per row
    if (action === 'Create' && !permissions.canCreate) {
      errors.push('You do not have permission to create users (users.create required)');
    }
    if (action === 'Update' && !permissions.canEdit) {
      errors.push('You do not have permission to update users (users.edit required)');
    }

    // For update rows, temporary password should be ignored (safe policy)
    if (isUpdate && row.temporaryPassword) {
      warnings.push('Temporary Password is ignored for existing users — use admin password reset for credential changes');
    }

    // Manager resolution
    let managerResolved: string | undefined;
    let managerId: string | null | undefined = null;
    let managerIsSameBatch = false;
    const managerInput = row.reportingManagerEmployeeId;

    if (managerInput) {
      if (managerInput === row.employeeId || (row.idraFaCode && managerInput === row.idraFaCode)) {
        errors.push('User cannot report to self');
      } else {
        // Check if manager exists in batch. Polish batch: the manager
        // value may be an FA code — Employee ID match wins, FA code
        // is the fallback (roster sheets differ in what their
        // UM/BM/GM Code columns hold).
        const batchManagerRow = rows.find(r => r.employeeId === managerInput)
          || rows.find(r => r.idraFaCode && r.idraFaCode === managerInput);
        if (batchManagerRow) {
          managerIsSameBatch = true;
          managerResolved = batchManagerRow.employeeId;
          // For same-batch, we need to ensure that batch manager row is not itself error? But we allow order independent.
          // We'll resolve managerId later during commit after creation.
          // For validation, we need manager's role level and department from batch row
          const managerBatchNormalized = batchManagerRow;
          // Resolve manager's role level from its own role input (if valid)
          let mgrRoleLevel: number | undefined;
          let mgrDeptId: string | undefined;
          // Try to resolve manager's role and dept from maps using batch row's inputs
          if (managerBatchNormalized.role) {
            const mgrRoleRes = resolveRole(managerBatchNormalized.role, maps);
            if (!mgrRoleRes.error) mgrRoleLevel = mgrRoleRes.role.hierarchy_level;
          }
          if (managerBatchNormalized.department) {
            const mgrDeptRes = resolveDepartment(managerBatchNormalized.department, maps);
            if (!mgrDeptRes.error) mgrDeptId = mgrDeptRes.dept.id;
          }

          // Hierarchy validation for same-batch manager (shared rule)
          if (roleLevel !== undefined && roleLevel !== UNASSIGNED_LEVEL) {
            if (roleLevel === 1) {
              errors.push('A Level-1 (CEO) employee cannot have a reporting manager');
            } else if (mgrRoleLevel !== undefined) {
              // UM-1: link SHAPE (gap / department) is a warning, never
              // a row error — the manager may be any active user. A
              // same-batch manager may ALSO be an existing user whose
              // stored ADDITIONAL department seats count toward the
              // department judgement (the commit path re-validates every
              // link via validateReportingLink against the final state
              // anyway).
              const mgrStored = maps.existingByEmpId.get(batchManagerRow.employeeId);
              warnings.push(...reportingLinkWarnings({
                employeeLevel: roleLevel,
                managerLevel: mgrRoleLevel,
                employeeDepartmentId: deptId ?? null,
                managerDepartmentId: mgrDeptId ?? null,
                managerDepartmentIds: mgrStored?.department_ids || [],
              }, hierarchyRules));
            }
          }

          // Manager must be active: for same-batch, check its status parsed
          const mgrStatusParsed = parseStatus(batchManagerRow.statusRaw);
          if (!mgrStatusParsed.isActive) {
            errors.push(`Reporting manager \"${managerInput}\" must be an active employee`);
          }
        } else {
          // Check existing DB — Employee ID first, FA code fallback
          // (polish batch; same precedence as the batch lookup).
          const existingMgr = maps.existingByEmpId.get(managerInput)
            || maps.existingByFaCode.get(managerInput);
          if (!existingMgr) {
            errors.push(`Reporting manager \"${managerInput}\" not found (must exist in database or in the same file)`);
          } else {
            if (!existingMgr.is_active) errors.push(`Reporting manager \"${managerInput}\" must be an active employee`);
            managerResolved = existingMgr.employee_id.toUpperCase();
            managerId = existingMgr.id;

            // Hierarchy validation for existing manager (shared rule)
            if (roleLevel !== undefined && roleLevel !== UNASSIGNED_LEVEL) {
              if (roleLevel === 1) {
                errors.push('A Level-1 (CEO) employee cannot have a reporting manager');
              } else {
                // UM-1: shape warnings only (see the same-batch branch).
                // The manager's ADDITIONAL department seats count toward
                // the department judgement — same as manual create/edit.
                // DZ-7: the thresholds are the live Danger Zone knobs.
                warnings.push(...reportingLinkWarnings({
                  employeeLevel: roleLevel,
                  managerLevel: existingMgr.hierarchy_level,
                  employeeDepartmentId: deptId ?? null,
                  managerDepartmentId: existingMgr.department_id ?? null,
                  managerDepartmentIds: existingMgr.department_ids || [],
                }, hierarchyRules));
              }
            }
          }
        }
      }
    } else {
      // No manager supplied (shared required-rule)
      if (roleLevel !== undefined && roleLevel !== UNASSIGNED_LEVEL) {
        const requiredError = reportingManagerRequiredError({
          employeeLevel: roleLevel,
          managerIsRequired: true,
          hasManager: false,
        });
        if (requiredError) errors.push(requiredError);
      }
    }

    // Cycle detection (only if no prior errors about manager existence)
    if (managerInput && !errors.some(e => e.includes('not found') || e.includes('cannot report to self'))) {
      // Walk up combined manager map
      const visited = new Set<string>();
      let cursor: string | null = managerInput;
      visited.add(row.employeeId);
      while (cursor) {
        if (visited.has(cursor)) {
          errors.push(`Invalid reporting manager: that would create a circular reporting chain (${row.employeeId} -> ... -> ${cursor})`);
          break;
        }
        visited.add(cursor);
        const next = combinedManagerMap.get(cursor) || null;
        // If next is in batch, use batch's manager; else use combined map already
        cursor = next;
        // Prevent infinite loop
        if (visited.size > 100) break;
      }
    }

    const isValid = errors.length === 0;
    if (!isValid) action = 'Error';

    results.push({
      rowNumber: row.rowNumber,
      employeeId: row.employeeId,
      fullName: row.fullName,
      email: row.email,
      roleInput: row.role,
      roleResolved: resolvedRole ? resolvedRole.role_name : undefined,
      roleId,
      roleLevel,
      departmentInput: row.department,
      departmentResolved: resolvedDept ? resolvedDept.department_name : undefined,
      departmentId: deptId,
      teamInput: row.team,
      teamResolved: resolvedTeam ? resolvedTeam.team_name : undefined,
      teamId,
      managerInput,
      managerResolved,
      managerId: managerId || null,
      managerIsSameBatch,
      action: isValid ? action : 'Error',
      isValid,
      errors,
      warnings,
      normalized: row,
      isUpdate,
      existingUserId,
      mustChangePassword,
      isActive: statusParsed.isActive,
      temporaryPassword: row.temporaryPassword,
    });
  }

  const totalRows = rows.length;
  const validRows = results.filter(r => r.isValid).length;
  const rowsToCreate = results.filter(r => r.isValid && r.action === 'Create').length;
  const rowsToUpdate = results.filter(r => r.isValid && r.action === 'Update').length;
  const errorRows = results.filter(r => !r.isValid).length;
  const warningRows = results.filter(r => r.isValid && r.warnings.length > 0).length;

  return {
    totalRows,
    validRows,
    rowsToCreate,
    rowsToUpdate,
    errorRows,
    warningRows,
    rows: results,
    mode,
  };
}
