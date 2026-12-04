import { query } from "../connection.js";

/**
 * 067 — Must Batch A: a next-action date for every non-terminal
 * status (product review Must #1, Mahadi-approved 2026-12-04).
 * ------------------------------------------------------------------
 * DZ-6 (migration 060) seeded stage rules for five statuses. The
 * other seven non-terminal statuses — New, Contacted, No Response,
 * Busy, Interested, Meeting Completed, Pipeline Locked — carried no
 * rule, so a status write through the LeadUpdate path could park a
 * lead in any of them with no next-follow-up date: the lead went
 * "dark" (in no queue bucket, chased by nobody). The code-default
 * table now requires `nextFollowUpDate` for every non-terminal
 * status (Meeting Fixed keeps `meetingDate` — the meeting is the
 * next action; Proposal Sent gains the date alongside its existing
 * product/sum/FYCP requirements; the terminal pair stays exempt).
 *
 * This migration brings the STORED rules (which win over the code
 * defaults whenever any row exists) to the same shape:
 *
 *   1. INSERT one rule row per previously rule-less status, looked
 *      up by dictionary value, ON CONFLICT DO NOTHING — an
 *      admin-created rule for one of these statuses (via the Danger
 *      Zone) is preserved untouched.
 *   2. UPDATE the Proposal Sent row to append `nextFollowUpDate`
 *      when its stored rule does not already require it (JSONB
 *      containment check — idempotent; a row that already carries
 *      the field is never rewritten).
 *
 * Both statements are additive and idempotent, and neither touches
 * lead data: the new requirements apply on the NEXT status write
 * only. A preview boot running this against the production
 * database is therefore safe — it only adds enforcement rows.
 *
 * Ordering note (same as 060): the lookups run at migration time.
 * On a database whose FollowUpStatus rows do not exist yet (fresh
 * install — the rows are seeded at server boot), nothing is
 * written and the runtime enforces the code-default table, which
 * carries the same twelve rules.
 *
 * Registration note: 067 has no legacy-adoption sentinel (like
 * 061, 062, 064, 065 and 066), so runMigrations.ts excludes it
 * from the adoption id list — an adopted legacy database still
 * runs it once afterwards.
 */
const NEXT_ACTION_RULE = JSON.stringify([
  { field: "nextFollowUpDate", label: "Next Follow-Up date & time" },
]);

const NEXT_ACTION_STATUSES = [
  "New",
  "Contacted",
  "No Response",
  "Busy",
  "Interested",
  "Meeting Completed",
  "Pipeline Locked",
];

export async function up(): Promise<void> {
  for (const status of NEXT_ACTION_STATUSES) {
    await query(
      `INSERT INTO lead_stage_rules (status_option_id, required_fields)
         SELECT o.id, $2::jsonb
           FROM options o
          WHERE o.field_key = 'FollowUpStatus'
            AND o.option_value = $1
       ON CONFLICT (status_option_id) DO NOTHING`,
      [status, NEXT_ACTION_RULE]
    );
  }

  // Proposal Sent: append the chase date to its existing rule when
  // the stored rule does not already require it. The containment
  // test matches on the field name alone (JSONB object containment
  // is subset-based), so a stored entry with the same field — under
  // any label — is left exactly as it is.
  await query(
    `UPDATE lead_stage_rules r
        SET required_fields = r.required_fields || $1::jsonb,
            updated_at = NOW()
       FROM options o
      WHERE o.id = r.status_option_id
        AND o.field_key = 'FollowUpStatus'
        AND o.option_value = 'Proposal Sent'
        AND NOT (r.required_fields @> '[{"field":"nextFollowUpDate"}]'::jsonb)`,
    [NEXT_ACTION_RULE]
  );

  console.log("✅ 067_stage_rules_next_action migrated");
}
