import {
  LEAD_STAGE_RULES,
  leadStatusViolationMessage,
  ruleForLeadStatus,
  validateLeadStatusFields,
  validateLeadStatusFieldsWithRules,
} from '../../src/modules/leads/utils/leadStatusRules.js';

/**
 * leadStatusRules (server wrapper) — F6 enforcement.
 * ------------------------------------------------------------------
 * The rules themselves live in `src/modules/leads/utils/leadStatusRules.ts`
 * because the client form must show the same requirements it is judged by;
 * this module is the server's entry point so the route file stays readable
 * and the tests can import one stable path.
 *
 * Contract enforced on POST /api/leads/:id/follow-up (code defaults;
 * the effective list is the DZ-6 table — see StageRulesService):
 *   New / Contacted / No Response / Busy / Interested /
 *   Follow-up Set / Meeting Completed / Pipeline Locked
 *                   -> nextFollowUpDate
 *   Meeting Fixed   -> meetingDate            (+ mirrored to the calendar by the client)
 *   Proposal Sent   -> productName, sumAssured, projectedNCP, nextFollowUpDate
 *   Converted       -> productName, sumAssured, collectedNCP (all > 0)
 *   Not Interested  -> lossReason
 *
 * Must Batch A (2026-12-04): every non-terminal status requires a
 * next-action date, so no status write can park a lead dateless.
 * "Interested" used to be exempt on purpose ("a status a lead can
 * legitimately sit in"); the 2026-12-04 product review showed that
 * exemption is how leads silently go dark, and Mahadi approved
 * removing it. The Next Action shortcut still resolves Interested
 * into the final status client-side — and server-side too via
 * `resolveNextActionStatus()` — each final status carrying its own
 * rule; a bare Interested write now needs the next date itself.
 * `Meeting Fixed` keeps `meetingDate` as its (only) date requirement:
 * the meeting is the next action. The terminal pair is exempt —
 * the lead is closed.
 */
export {
  LEAD_STAGE_RULES,
  ruleForLeadStatus,
  validateLeadStatusFields,
  validateLeadStatusFieldsWithRules,
  leadStatusViolationMessage,
};

/** Next Action choices offered once a lead is marked Interested. */
export const NEXT_ACTION_CHOICES = [
  'Need Follow-Up',
  'Meeting Fixed',
  'Proposal Sent',
  'Not Interested',
] as const;

/**
 * Maps a Next Action to the status actually persisted.
 *
 * `Need Follow-Up` is a NEXT ACTION, not a status: the dictionary calls the
 * resulting state `Follow-up Set`. Mirrors `statusForNextAction()` in
 * `LeadUpdate.tsx`, so a caller that sends `{ status: 'Interested',
 * nextAction: 'Need Follow-Up' }` lands in exactly the same state as the UI.
 * Returns `null` when the value is not one of the four choices.
 */
export function resolveNextActionStatus(nextAction: unknown): string | null {
  const raw = String(nextAction == null ? '' : nextAction).trim();
  if (!raw) return null;
  const match = NEXT_ACTION_CHOICES.find(
    choice => choice.toLowerCase().replace(/[\s_-]+/g, '') === raw.toLowerCase().replace(/[\s_-]+/g, ''),
  );
  if (!match) return null;
  return match === 'Need Follow-Up' ? 'Follow-up Set' : match;
}
