import {
  isBlank,
  normalizeStatusKey,
  requireNumber,
  type RequiredFieldViolation,
} from '../../shared/utils/statusFieldRules.js';

/**
 * leadStatusRules.ts
 * ------------------------------------------------------------------
 * F6 — the per-status conditional fields, as ONE specification consumed by
 * both sides of the wire.
 *
 * Field report: the "rules" lived only in the client (`LeadUpdate.tsx`
 * `validate()`), so any other caller — a script, a stale tab, the mobile
 * shell, curl — could move a lead to `Meeting Fixed` with no meeting date,
 * `Converted` with no sum assured, or `Not Interested` with no loss reason.
 * The behaviour was a UI convention, not a rule.
 *
 * The server now enforces the same table on `POST /api/leads/:id/follow-up`
 * (`enforceLeadStatusRules`), and `LeadUpdate.tsx` derives its messages from
 * it too, so they cannot drift.
 *
 * DZ-6: this table is the CODE DEFAULT only. The effective rules live in
 * the `lead_stage_rules` table (migration 060), keyed by dictionary-entry
 * id — see the StageRulesService on the server. The server enforces the
 * effective rules (validateLeadStatusFieldsAsync) and the client fetches
 * them from GET /api/leads/stage-rules; both fall back to this table when
 * the DB list cannot be read, so a rename never detaches a rule.
 *
 * The status NAMES are the canonical FollowUpStatus dictionary values (an
 * admin can edit the dictionary, so every lookup here is by normalized key
 * and an unknown status simply has no extra requirement — the dictionary
 * check already rejected it).
 *
 * Note the one intentional difference of representation: the client sends
 * `nextFollowUpDate` because that is the field name the API accepts, while
 * `Follow-up Set` is what both surface as "Next Follow-Up date"; same for
 * `Meeting Fixed` → `meetingDate` (the client also mirrors the meeting onto
 * the Task Calendar — that is a UI side-effect, not a rule).
 *
 * Must Batch A (2026-12-04, product review Must #1): EVERY non-terminal
 * status now requires a next-action date on a status write, so a lead can
 * never be parked dateless ("dark") by moving it to a rule-less status.
 * The two deliberate shapes of that rule:
 *   - `Meeting Fixed` requires `meetingDate` instead — the meeting IS the
 *     next action, and the calendar sync treats it as the next step, so
 *     demanding a second date would double-book the same action.
 *   - `Proposal Sent` keeps its product/sum/FYCP requirements AND gains
 *     `nextFollowUpDate` — a sent proposal still needs a chase date.
 * The terminal statuses (`Converted`, `Not Interested`) carry no date
 * requirement: the lead is closed. `Pipeline Locked` is NOT terminal
 * (dictionary `isTerminal: false` — a committed, late-stage deal), so it
 * requires a next date like every other open status. `Interested` used
 * to be exempt on purpose (a status a lead could "legitimately sit in");
 * the 2026-12-04 review found that exemption is exactly how leads go
 * dark, and Mahadi approved removing it — an Interested lead now carries
 * the date of its next action (the form's Next Action shortcut still
 * resolves Interested into Follow-up Set / Meeting Fixed / Proposal
 * Sent / Not Interested, each with its own rule).
 */
export const NEW = 'New';
export const CONTACTED = 'Contacted';
export const NO_RESPONSE = 'No Response';
export const BUSY = 'Busy';
export const INTERESTED = 'Interested';
export const FOLLOW_UP_SET = 'Follow-up Set';
export const MEETING_FIXED = 'Meeting Fixed';
export const MEETING_COMPLETED = 'Meeting Completed';
export const PROPOSAL_SENT = 'Proposal Sent';
export const PIPELINE_LOCKED = 'Pipeline Locked';
export const CONVERTED = 'Converted';
export const NOT_INTERESTED = 'Not Interested';

/** Human label of a field, used in the server's 400 message. */
export interface StageField {
  /** Canonical API field name (as the follow-up endpoint receives it). */
  field: string;
  /** Label the operator sees in the app. */
  label: string;
  /** True when the value must be a finite number. */
  numeric?: boolean;
  /** True when 0 is not an acceptable number (e.g. a collected premium). */
  positive?: boolean;
}

export interface StageRule {
  /** The dictionary status this rule applies to. */
  status: string;
  /** Fields that MUST be supplied and non-empty. */
  required: StageField[];
}

const NEXT_FOLLOW_UP_FIELD: StageField = { field: 'nextFollowUpDate', label: 'Next Follow-Up date & time' };

/**
 * The code-default rule table, in pipeline order. Every non-terminal
 * status requires a next-action date (see the header note); the
 * terminal pair keeps its closing requirements only.
 */
export const LEAD_STAGE_RULES: StageRule[] = [
  {
    status: NEW,
    required: [{ ...NEXT_FOLLOW_UP_FIELD }],
  },
  {
    status: CONTACTED,
    required: [{ ...NEXT_FOLLOW_UP_FIELD }],
  },
  {
    status: NO_RESPONSE,
    required: [{ ...NEXT_FOLLOW_UP_FIELD }],
  },
  {
    status: BUSY,
    required: [{ ...NEXT_FOLLOW_UP_FIELD }],
  },
  {
    status: INTERESTED,
    required: [{ ...NEXT_FOLLOW_UP_FIELD }],
  },
  {
    status: FOLLOW_UP_SET,
    required: [{ ...NEXT_FOLLOW_UP_FIELD }],
  },
  {
    status: MEETING_FIXED,
    required: [
      { field: 'meetingDate', label: 'Meeting date & time' },
    ],
  },
  {
    status: MEETING_COMPLETED,
    required: [{ ...NEXT_FOLLOW_UP_FIELD }],
  },
  {
    status: PROPOSAL_SENT,
    required: [
      { field: 'productName', label: 'Product' },
      { field: 'sumAssured', label: 'Sum Assured', numeric: true, positive: true },
      { field: 'projectedNCP', label: 'Projected FYCP', numeric: true, positive: true },
      { ...NEXT_FOLLOW_UP_FIELD },
    ],
  },
  {
    status: PIPELINE_LOCKED,
    required: [{ ...NEXT_FOLLOW_UP_FIELD }],
  },
  {
    status: CONVERTED,
    required: [
      { field: 'productName', label: 'Product' },
      { field: 'sumAssured', label: 'Sum Assured', numeric: true, positive: true },
      { field: 'collectedNCP', label: 'Collected FYCP', numeric: true, positive: true },
    ],
  },
  {
    status: NOT_INTERESTED,
    required: [
      { field: 'lossReason', label: 'Loss reason' },
    ],
  },
];

/** The rule for a status, matched on the dictionary spelling (case/space tolerant). */
export function ruleForLeadStatus(status: string): StageRule | undefined {
  const key = normalizeStatusKey(status);
  if (!key) return undefined;
  return LEAD_STAGE_RULES.find(rule => normalizeStatusKey(rule.status) === key);
}

/**
 * The single required-field check against an EXPLICIT rule list.
 *
 * DZ-6: the server enforces the DB rules (StageRulesService
 * resolves them to current names), while the client form enforces
 * the same list fetched from GET /api/leads/stage-rules. The static
 * LEAD_STAGE_RULES below are only the code default both sides fall
 * back to when the DB list cannot be read.
 *
 * @param status   the status being persisted (already resolved against the
 *                 dictionary — an unknown status never reaches this point)
 * @param payload  the normalized business fields of the request
 * @param rules    the rule list to enforce (defaults to the code table)
 * @returns        every violation; empty means the update is allowed
 */
export function validateLeadStatusFieldsWithRules(
  status: string,
  payload: Record<string, unknown>,
  rules: StageRule[],
): RequiredFieldViolation[] {
  const key = normalizeStatusKey(status);
  if (!key) return [];
  const rule = rules.find(r => normalizeStatusKey(r.status) === key);
  if (!rule) return [];

  const violations: RequiredFieldViolation[] = [];
  for (const field of rule.required) {
    const value = payload[field.field];

    if (field.numeric) {
      const problem = requireNumber(value, field.positive ? 'positive' : 'finite');
      if (problem === 'missing') {
        violations.push({
          field: field.field,
          label: field.label,
          message: `${field.label} is required when the status is "${rule.status}".`,
        });
      } else if (problem === 'invalid') {
        violations.push({
          field: field.field,
          label: field.label,
          message: `${field.label} must be a valid number.`,
        });
      } else if (problem === 'zero') {
        violations.push({
          field: field.field,
          label: field.label,
          message: `${field.label} must be greater than zero.`,
        });
      }
      continue;
    }

    if (isBlank(value)) {
      violations.push({
        field: field.field,
        label: field.label,
        message: `${field.label} is required when the status is "${rule.status}".`,
      });
    }
  }
  return violations;
}

/**
 * The single required-field check against the CODE-DEFAULT table.
 * Prefer validateLeadStatusFieldsWithRules with the effective (DB)
 * rules whenever they are available; this stays as the fail-closed
 * fallback for both sides.
 */
export function validateLeadStatusFields(
  status: string,
  payload: Record<string, unknown>,
): RequiredFieldViolation[] {
  return validateLeadStatusFieldsWithRules(status, payload, LEAD_STAGE_RULES);
}

/**
 * Server-side enforcement helper: the message for a 400 body.
 * Kept here (not in the route) so the wording is testable without a server.
 */
export function leadStatusViolationMessage(violations: RequiredFieldViolation[]): string {
  if (violations.length === 0) return '';
  if (violations.length === 1) return violations[0].message;
  return `${violations.map(v => v.message).join(' ')}`;
}
