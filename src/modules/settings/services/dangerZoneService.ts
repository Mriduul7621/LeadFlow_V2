import { apiRequest, jsonBody } from '../../shared/api/http';

/**
 * dangerZoneService.ts
 * ------------------------------------------------------------------
 * Client for Settings → Danger Zone (Admin Control programme,
 * slice DZ-0). The server is the real gate: it re-resolves the
 * caller's role from the database on every request (a token that
 * claims ADMIN is not enough) and requires a fresh password
 * step-up — a 10-minute, non-sliding unlock — before the overview
 * can be read.
 *
 * The client keeps NO unlock state of its own: it asks the server
 * for status when the section opens and whenever it acts, and drops
 * back to the password prompt whenever the server answers
 * `danger_zone_locked`. Nothing is stored in localStorage.
 */

export interface DangerZoneStatus {
  isSuperAdmin: boolean;
  unlocked: boolean;
  unlockedUntil: string | null;
  secondsRemaining: number;
  unlockLifetimeMinutes: number;
}

export interface DangerZoneRuleCard {
  id: string;
  title: string;
  rule: string;
  currentValue: string;
  source: string;
}

export interface DangerZoneOverview {
  unlock: { unlockedUntil: string; secondsRemaining: number };
  invariants: string[];
  cards: DangerZoneRuleCard[];
}

/**
 * Lead Quality config (DZ-3, audit §2.6 F1–F6). The effective
 * `config` is keyed by current status NAME; the write payload keys
 * status points by dictionary-entry ID (`statusPoints`), which the
 * editor takes from `statusOptions[].id` — renaming a status never
 * detaches its points.
 */
export interface LeadQualityLadderRung {
  maxDays: number | null;
  points: number;
}

export interface LeadQualityConfig {
  version: number;
  baseScore: number;
  thresholds: { hot: number; warm: number; developing: number };
  statusPoints: Record<string, number>;
  advancedStatuses: string[];
  recency: LeadQualityLadderRung[];
  engagement: { pointsPerEvent: number; maxEvents: number };
  failedContact: { pointsPerEvent: number; maxEvents: number; attentionAt: number };
  followUp: { scheduledPoints: number; overdue: LeadQualityLadderRung[] };
  investment: { points: number };
}

export interface LeadQualityStatusOption {
  id: string;
  value: string;
  label: string;
  isActive: boolean;
  isTerminal: boolean;
  points: number;
  defaultPoints: number;
  advanced: boolean;
  defaultAdvanced: boolean;
}

export interface LeadQualityLastChange {
  actorUserId: string | null;
  createdAt: string;
  version: number;
  oldValue: LeadQualityConfig | null;
  newValue: LeadQualityConfig;
}

export interface LeadQualityConfigForEdit {
  version: number;
  config: LeadQualityConfig;
  defaults: LeadQualityConfig;
  statusOptions: LeadQualityStatusOption[];
  lastChange: LeadQualityLastChange | null;
  scale: { min: number; max: number };
}

export interface LeadQualityConfigInput {
  baseScore: number;
  thresholds: { hot: number; warm: number; developing: number };
  /** Keyed by FollowUpStatus dictionary-entry id. */
  statusPoints: Record<string, number>;
  advancedStatusIds: string[];
  recency: LeadQualityLadderRung[];
  engagement: { pointsPerEvent: number; maxEvents: number };
  failedContact: { pointsPerEvent: number; maxEvents: number; attentionAt: number };
  followUp: { scheduledPoints: number; overdue: LeadQualityLadderRung[] };
  investment: { points: number };
}

/**
 * Security policy (DZ-4, audit §2.1 A1/A5/A8/A9). One versioned
 * policy: minimum password length, per-account lockout (on/off +
 * threshold + duration), token lifetime in days (newly issued
 * tokens only) and the failed-sign-in limit per 15 min per IP.
 * Password policy (Mahadi 2026-12-10): minimum length (default 6)
 * + capital/small/number toggles, all on by default.
 */
export interface SecurityPolicy {
  version: number;
  passwordMinLength: number;
  passwordRequireUppercase: boolean;
  passwordRequireLowercase: boolean;
  passwordRequireNumber: boolean;
  lockoutEnabled: boolean;
  lockoutThreshold: number;
  lockoutMinutes: number;
  tokenLifetimeDays: number;
  authRateLimitAttempts: number;
}

export interface SecurityPolicyBounds {
  passwordMinLength: { min: number; max: number };
  lockoutThreshold: { min: number; max: number };
  lockoutMinutes: { min: number; max: number };
  tokenLifetimeDays: { min: number; max: number };
  authRateLimitAttempts: { min: number; max: number };
}

export interface SecurityPolicyLastChange {
  actorUserId: string | null;
  createdAt: string;
  version: number;
  oldValue: SecurityPolicy | null;
  newValue: SecurityPolicy;
}

export interface SecurityPolicyForEdit {
  version: number;
  policy: SecurityPolicy;
  defaults: SecurityPolicy;
  bounds: SecurityPolicyBounds;
  lastChange: SecurityPolicyLastChange | null;
}

export interface SecurityPolicyInput {
  passwordMinLength: number;
  passwordRequireUppercase: boolean;
  passwordRequireLowercase: boolean;
  passwordRequireNumber: boolean;
  lockoutEnabled: boolean;
  lockoutThreshold: number;
  lockoutMinutes: number;
  tokenLifetimeDays: number;
  authRateLimitAttempts: number;
}

/**
 * Role defaults (DZ-5, audit §2.2 B6). The defaults table: which
 * permission codes and which data-visibility scope a standard role
 * holds before anyone configures it. Saving the table changes no
 * role — Apply runs the guarded routine (zero-grant roles only).
 * ADMIN / SUPERADMIN can never be keys (they bypass everything).
 */
export interface RoleDefaults {
  version: number;
  grants: Record<string, string[]>;
  visibility: Record<string, string>;
}

export interface RoleDefaultsPermissionCode {
  code: string;
  name: string | null;
}

export interface UnconfiguredRole {
  roleCode: string;
  roleName: string;
}

export interface RoleDefaultsLastChange {
  actorUserId: string | null;
  createdAt: string;
  version: number;
  oldValue: RoleDefaults | null;
  newValue: RoleDefaults;
}

export interface RoleDefaultsForEdit {
  version: number;
  defaults: RoleDefaults;
  codeDefaults: RoleDefaults;
  permissionCodes: RoleDefaultsPermissionCode[];
  unconfiguredRoles: UnconfiguredRole[];
  lastChange: RoleDefaultsLastChange | null;
}

export interface RoleDefaultsInput {
  grants: Record<string, string[]>;
  visibility: Record<string, string>;
}

export interface RoleDefaultsApplyEntry {
  roleCode: string;
  grantsAdded: string[];
  visibilityChanged: boolean;
  visibilityFrom: string | null;
  visibilityTo: string | null;
}

export interface RoleDefaultsApplyResult {
  version: number;
  report: {
    applied: RoleDefaultsApplyEntry[];
    skipped: string[];
  };
}

/**
 * Stage rules + terminal flags (DZ-6, audit §2.4 D2/D3). The
 * per-status required fields are edited per dictionary entry
 * (option id) — renaming a status never detaches its rule. The
 * terminal flags live on the same entries: ticking a status
 * terminal closes leads in it everywhere (follow-up queue,
 * dashboard, SLA, calendar sync, transfers, quality); un-ticking
 * re-opens them. At least one terminal status is always required.
 */
export interface StageRuleField {
  field: string;
  label: string;
  numeric?: boolean;
  positive?: boolean;
}

export interface StageRuleEffective {
  statusId: string;
  status: string;
  required: StageRuleField[];
}

export interface StageStatusOption {
  id: string;
  value: string;
  label: string;
  isActive: boolean;
  isTerminal: boolean;
  isWon: boolean;
  isLost: boolean;
  /** The effective required fields for this status (null = no rule). */
  required: StageRuleField[] | null;
}

export interface StageRulesLastChange {
  actorUserId: string | null;
  createdAt: string;
  version: number;
  oldValue: { rules: StageRuleEffective[]; terminalStatusIds: string[] } | null;
  newValue: { rules: StageRuleEffective[]; terminalStatusIds: string[] };
}

export interface StageRulesForEdit {
  version: number;
  rules: StageRuleEffective[];
  defaults: StageRuleEffective[];
  fieldVocabulary: StageRuleField[];
  statusOptions: StageStatusOption[];
  terminalStatusIds: string[];
  lastChange: StageRulesLastChange | null;
}

export interface StageRulesInput {
  rules: { statusId: string; required: StageRuleField[] }[];
  terminalStatusIds: string[];
}

/**
 * Hierarchy knobs (DZ-7, audit §2.3 C2/C4). The two numbers behind
 * the hierarchy-health check's warnings: the widest manager gap
 * still called normal (1–3, default 2) and whether a reporting
 * link across departments is flagged (default on). They configure
 * what gets FLAGGED, never what gets BLOCKED (UM-1); the Level-1
 * root rule and the Level-1 cross-department exception stay in code.
 */
export interface HierarchyRules {
  version: number;
  maxReportingGap: number;
  requireSameDepartment: boolean;
}

export interface HierarchyRulesBounds {
  maxReportingGap: { min: number; max: number };
}

export interface HierarchyRulesLastChange {
  actorUserId: string | null;
  createdAt: string;
  version: number;
  oldValue: HierarchyRules | null;
  newValue: HierarchyRules;
}

export interface HierarchyRulesForEdit {
  version: number;
  rules: HierarchyRules;
  defaults: HierarchyRules;
  bounds: HierarchyRulesBounds;
  lastChange: HierarchyRulesLastChange | null;
}

export interface HierarchyRulesInput {
  maxReportingGap: number;
  requireSameDepartment: boolean;
}

export const dangerZoneService = {
  async getStatus(): Promise<DangerZoneStatus> {
    return apiRequest<DangerZoneStatus>('/api/danger-zone/status');
  },

  /**
   * Unlock uses a RAW fetch on purpose (the same pattern as the
   * change-password call in Settings): a wrong password is a 401,
   * and the shared apiRequest layer treats a 401 that carried the
   * active session token as a dead session and logs the user out.
   * A mistyped Danger Zone password must only ever show the generic
   * error — never end the session. The global authenticated fetch
   * (lib/apiClient) still attaches the session token.
   */
  async unlock(password: string): Promise<{ unlocked: boolean; unlockedUntil: string; expiresInSeconds: number }> {
    let res: Response;
    try {
      res = await fetch('/api/danger-zone/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
    } catch {
      throw new Error('Unable to reach the server. Please check your connection and try again.');
    }
    const body = await res.json().catch(() => ({} as any));
    if (!res.ok) {
      throw new Error(body?.message || 'Unlock failed. Check your password and try again.');
    }
    return body as { unlocked: boolean; unlockedUntil: string; expiresInSeconds: number };
  },

  async lock(): Promise<void> {
    await apiRequest('/api/danger-zone/lock', { method: 'POST', ...jsonBody({}) });
  },

  async getOverview(): Promise<DangerZoneOverview> {
    return apiRequest<DangerZoneOverview>('/api/danger-zone/overview');
  },

  async getLeadQuality(): Promise<LeadQualityConfigForEdit> {
    return apiRequest<LeadQualityConfigForEdit>('/api/danger-zone/lead-quality');
  },

  async saveLeadQuality(input: LeadQualityConfigInput): Promise<LeadQualityConfigForEdit> {
    return apiRequest<LeadQualityConfigForEdit>('/api/danger-zone/lead-quality', {
      method: 'PUT',
      ...jsonBody(input),
    });
  },

  async getSecurityPolicy(): Promise<SecurityPolicyForEdit> {
    return apiRequest<SecurityPolicyForEdit>('/api/danger-zone/security-policy');
  },

  async saveSecurityPolicy(input: SecurityPolicyInput): Promise<SecurityPolicyForEdit> {
    return apiRequest<SecurityPolicyForEdit>('/api/danger-zone/security-policy', {
      method: 'PUT',
      ...jsonBody(input),
    });
  },

  async getRoleDefaults(): Promise<RoleDefaultsForEdit> {
    return apiRequest<RoleDefaultsForEdit>('/api/danger-zone/role-defaults');
  },

  async saveRoleDefaults(input: RoleDefaultsInput): Promise<RoleDefaultsForEdit> {
    return apiRequest<RoleDefaultsForEdit>('/api/danger-zone/role-defaults', {
      method: 'PUT',
      ...jsonBody(input),
    });
  },

  async applyRoleDefaults(): Promise<RoleDefaultsApplyResult> {
    return apiRequest<RoleDefaultsApplyResult>('/api/danger-zone/role-defaults/apply', {
      method: 'POST',
      ...jsonBody({}),
    });
  },

  async getStageRules(): Promise<StageRulesForEdit> {
    return apiRequest<StageRulesForEdit>('/api/danger-zone/stage-rules');
  },

  async saveStageRules(input: StageRulesInput): Promise<StageRulesForEdit> {
    return apiRequest<StageRulesForEdit>('/api/danger-zone/stage-rules', {
      method: 'PUT',
      ...jsonBody(input),
    });
  },

  async getHierarchyRules(): Promise<HierarchyRulesForEdit> {
    return apiRequest<HierarchyRulesForEdit>('/api/danger-zone/hierarchy-rules');
  },

  async saveHierarchyRules(input: HierarchyRulesInput): Promise<HierarchyRulesForEdit> {
    return apiRequest<HierarchyRulesForEdit>('/api/danger-zone/hierarchy-rules', {
      method: 'PUT',
      ...jsonBody(input),
    });
  },
};
