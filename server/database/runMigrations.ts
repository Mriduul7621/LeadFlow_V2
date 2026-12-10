/**
 * runMigrations.ts — ledger-backed, single-writer schema migrations
 * ------------------------------------------------------------------
 * Behavior contract (unchanged): the same migration functions run in the
 * same order and stay idempotent. What changed is the COST of a boot:
 *
 *   before: every boot re-ran all 36 migrations (226 round trips on an
 *           already-current schema — see database/migrationLedger.ts)
 *   after : a current schema costs 2 round trips; only genuinely pending
 *           migrations execute, each recorded the moment it succeeds.
 *
 * Guards added on top:
 *   - a PostgreSQL advisory lock makes concurrent cold starts safe (the
 *     second instance skips instead of racing DDL);
 *   - a pre-existing legacy database is adopted (see tryAdoptLegacySchema)
 *     instead of being replayed;
 *   - the outcome is returned so entrypoints/scripts can log one line.
 */

import { up as departments } from "./migrations/001_departments.js";
import { up as roles } from "./migrations/002_roles.js";
import { up as teams } from "./migrations/003_teams.js";
import { up as users } from "./migrations/004_users.js";
import { up as hierarchies } from "./migrations/005_hierarchies.js";
import { up as metadata } from "./migrations/006_metadata.js";
import { up as options } from "./migrations/007_options.js";
import { up as forms } from "./migrations/008_forms.js";
import { up as workflows } from "./migrations/009_workflows.js";
import { up as notifications } from "./migrations/010_notifications.js";
import { up as products } from "./migrations/011_products.js";
import { up as campaigns } from "./migrations/012_campaigns.js";
import { up as leadStatus } from "./migrations/013_lead_status.js";
import { up as leads } from "./migrations/014_leads.js";
import { up as identityCompatibility } from "./migrations/022_identity_compatibility.js";
import { up as employees } from "./migrations/023_employees.js";
import { up as employeeDepartments } from "./migrations/024_employee_departments.js";
import { up as permissions } from "./migrations/025_permissions.js";
import { up as rolePermissions } from "./migrations/026_role_permissions.js";
import { up as userPermissions } from "./migrations/027_user_permissions.js";
import { up as userVisibility } from "./migrations/028_user_visibility.js";
import { up as teamMembers } from "./migrations/029_team_members.js";
import { up as employeeReporting } from "./migrations/030_employee_reporting.js";
import { up as sessions } from "./migrations/031_sessions.js";
import { up as auditLogs } from "./migrations/032_audit_logs.js";
import { up as territories } from "./migrations/033_territories.js";
import { up as userTerritories } from "./migrations/034_user_territories.js";
import { up as persistenceHarmonization } from "./migrations/035_leadflow_persistence_harmonization.js";
import { up as finePermissions } from "./migrations/036_fine_permissions.js";
import { up as leadActivities } from "./migrations/037_lead_activities.js";
import { up as followupQueueIndexes } from "./migrations/038_followup_queue_indexes.js";
import { up as scheduledActivities } from "./migrations/039_scheduled_activities.js";
import { up as notificationReliability } from "./migrations/040_notification_reliability.js";
import { up as scheduledActivityOpenIndex } from "./migrations/041_scheduled_activity_open_index.js";
import { up as roadshows } from "./migrations/042_roadshows.js";
import { up as proposalSentStatus } from "./migrations/043_proposal_sent_status.js";
import { up as renameUntouchedStatus } from "./migrations/044_rename_untouched_status.js";
import { up as defaultRoleAccess } from "./migrations/045_default_role_access.js";
import { up as departmentHeadsAndMirrorTeams } from "./migrations/046_department_heads_and_mirror_teams.js";
import { up as roleTemplates } from "./migrations/047_role_templates.js";
import { up as pushSubscriptions } from "./migrations/048_push_subscriptions.js";
import { up as leadAutoAssignmentFlag } from "./migrations/049_lead_auto_assignment_flag.js";
import { up as processedFollowupMutations } from "./migrations/050_processed_followup_mutations.js";
import { up as leadSlaConfig } from "./migrations/051_lead_sla_config.js";
import { up as visibilityDefaultsRmRo } from "./migrations/052_visibility_defaults_rm_ro.js";
import { up as deleteChainRepair } from "./migrations/053_delete_chain_repair.js";
import { up as nextStepCalendarSync } from "./migrations/054_next_step_calendar_sync.js";
import { up as meetingDataModel } from "./migrations/055_meeting_data_model.js";
import { up as calendarSettingsHolidays } from "./migrations/056_calendar_settings_holidays.js";
import { up as dangerZoneUnlocks } from "./migrations/057_danger_zone_unlocks.js";
import { up as userDesignationBackfill } from "./migrations/058_user_designation_backfill.js";
import { up as formFieldsTimestamps } from "./migrations/059_form_fields_timestamps.js";
import { up as stageRulesTerminal } from "./migrations/060_stage_rules_terminal.js";
import { up as rmRoleGrantScope } from "./migrations/061_rm_role_grant_scope.js";
import { up as leadDeleteRequests } from "./migrations/062_lead_delete_requests.js";
import { up as usersAddEmployee } from "./migrations/063_users_add_employee.js";
import { up as usersIdraFaCode } from "./migrations/064_users_idra_fa_code.js";
import { up as leadsCorporateClient } from "./migrations/065_leads_corporate_client.js";
import { up as dropFinePermissions } from "./migrations/066_drop_fine_permissions.js";
import { up as stageRulesNextAction } from "./migrations/067_stage_rules_next_action.js";
import { up as leadTargets } from "./migrations/068_lead_targets.js";
import { up as directoryIdentity } from "./migrations/069_directory_identity.js";
import { up as rlsAdvisory } from "./migrations/070_rls_advisory.js";
import { up as sheetSyncTables } from "./migrations/071_sheet_sync_tables.js";
import { up as identityUnification } from "./migrations/072_identity_unification.js";
import { up as sageKb } from "./migrations/073_sage_kb.js";
import { up as passwordPolicy } from "./migrations/074_password_policy.js";

import {
  loadLedger,
  readAppliedIds,
  recordApplied,
  tryAdoptLegacySchema,
  withMigrationLock,
} from "./migrationLedger.js";

interface Migration {

    /** Stable ledger id — never rename an id that has shipped. */
    id: string;

    name: string;

    run: () => Promise<void>;

}

const migrations: Migration[] = [

    { id: "001_departments", name: "Departments", run: departments },

    { id: "002_roles", name: "Roles", run: roles },

    { id: "003_teams", name: "Teams", run: teams },

    { id: "004_users", name: "Users", run: users },

    { id: "005_hierarchies", name: "Hierarchies", run: hierarchies },

    { id: "006_metadata", name: "Metadata", run: metadata },

    { id: "007_options", name: "Options", run: options },

    { id: "008_forms", name: "Forms", run: forms },

    { id: "009_workflows", name: "Workflows", run: workflows },

    { id: "010_notifications", name: "Notifications", run: notifications },

    { id: "011_products", name: "Products", run: products },

    { id: "012_campaigns", name: "Campaigns", run: campaigns },

    { id: "013_lead_status", name: "Lead Status", run: leadStatus },

    { id: "014_leads", name: "Leads", run: leads },

    { id: "022_identity_compatibility", name: "Identity Compatibility", run: identityCompatibility },

    { id: "023_employees", name: "Employees", run: employees },

    { id: "024_employee_departments", name: "Employee Departments", run: employeeDepartments },

    { id: "025_permissions", name: "Permissions", run: permissions },

    { id: "026_role_permissions", name: "Role Permissions", run: rolePermissions },

    { id: "027_user_permissions", name: "User Permissions", run: userPermissions },

    { id: "028_user_visibility", name: "User Visibility", run: userVisibility },

    { id: "029_team_members", name: "Team Members", run: teamMembers },

    { id: "030_employee_reporting", name: "Employee Reporting", run: employeeReporting },

    { id: "031_sessions", name: "Sessions", run: sessions },

    { id: "032_audit_logs", name: "Audit Logs", run: auditLogs },

    { id: "033_territories", name: "Territories", run: territories },

    { id: "034_user_territories", name: "User Territories", run: userTerritories },

    { id: "035_leadflow_persistence_harmonization", name: "Persistence Harmonization", run: persistenceHarmonization },

    { id: "036_fine_permissions", name: "Fine Permissions", run: finePermissions },

    { id: "037_lead_activities", name: "Lead Activities", run: leadActivities },

    { id: "038_followup_queue_indexes", name: "Follow-up Queue Indexes", run: followupQueueIndexes },

    { id: "039_scheduled_activities", name: "Scheduled Activities", run: scheduledActivities },

    { id: "040_notification_reliability", name: "Notification Reliability", run: notificationReliability },

    { id: "041_scheduled_activity_open_index", name: "Scheduled Activity Open Index", run: scheduledActivityOpenIndex },

    { id: "042_roadshows", name: "Roadshows", run: roadshows },

    { id: "043_proposal_sent_status", name: "Proposal Sent Status", run: proposalSentStatus },

    { id: "044_rename_untouched_status", name: "Rename Untouched to New", run: renameUntouchedStatus },

    { id: "045_default_role_access", name: "Default Role Access", run: defaultRoleAccess },

    { id: "046_department_heads_and_mirror_teams", name: "Department Heads + Mirror Teams", run: departmentHeadsAndMirrorTeams },
    { id: "047_role_templates", name: "Role Templates", run: roleTemplates },
    { id: "048_push_subscriptions", name: "Push Subscriptions", run: pushSubscriptions },
    { id: "049_lead_auto_assignment_flag", name: "Lead Auto-Assignment Flag", run: leadAutoAssignmentFlag },
    { id: "050_processed_followup_mutations", name: "Processed Follow-up Mutations", run: processedFollowupMutations },
    { id: "051_lead_sla_config", name: "Lead First-Contact SLA Config", run: leadSlaConfig },

    { id: "052_visibility_defaults_rm_ro", name: "Visibility Defaults RM/RO", run: visibilityDefaultsRmRo },

    { id: "053_delete_chain_repair", name: "Delete Chain Repair", run: deleteChainRepair },

    { id: "054_next_step_calendar_sync", name: "Next-Step Calendar Sync", run: nextStepCalendarSync },

    { id: "055_meeting_data_model", name: "Meeting Data Model", run: meetingDataModel },

    { id: "056_calendar_settings_holidays", name: "Calendar Settings + BD Govt Holidays", run: calendarSettingsHolidays },

    { id: "057_danger_zone_unlocks", name: "Danger Zone Unlocks", run: dangerZoneUnlocks },

    { id: "058_user_designation_backfill", name: "UM-1 Designation Backfill", run: userDesignationBackfill },

    { id: "059_form_fields_timestamps", name: "Form Fields Timestamps (schema drift repair)", run: formFieldsTimestamps },
    { id: "060_stage_rules_terminal", name: "DZ-6 Stage Rules + Terminal Unification", run: stageRulesTerminal },
    { id: "061_rm_role_grant_scope", name: "Narrow RM Default Action Permissions", run: rmRoleGrantScope },
    // 062 was already applied to the production database by the
    // #158 preview boot (its table exists and the ledger records
    // this id), so the pending filter below skips it there. Its DDL
    // is IF NOT EXISTS, so a re-run would be a no-op anyway.
    { id: "062_lead_delete_requests", name: "Lead Delete Requests", run: leadDeleteRequests },
    { id: "063_users_add_employee", name: "Users Add-Employee Permission (TL/Manager user add)", run: usersAddEmployee },
    { id: "064_users_idra_fa_code", name: "Users IDRA FA Code (optional, unique)", run: usersIdraFaCode },
    { id: "065_leads_corporate_client", name: "Leads Corporate Client link + source seed", run: leadsCorporateClient },
    { id: "066_drop_fine_permissions", name: "Drop unenforced fine_permissions store", run: dropFinePermissions },
    { id: "067_stage_rules_next_action", name: "Stage Rules: next-action date for every non-terminal status", run: stageRulesNextAction },
    { id: "068_lead_targets", name: "Lead Targets: monthly per-person premium targets", run: leadTargets },
    { id: "069_directory_identity", name: "Directory Identity: field/payroll/email identifiers + C_LEVEL role + sync runs", run: directoryIdentity },
    { id: "070_rls_advisory", name: "RLS Advisory: enable row level security on the 15 flagged public tables", run: rlsAdvisory },
    { id: "071_sheet_sync_tables", name: "Sheet Sync: policy + corporate-client mirror tables + sync state", run: sheetSyncTables },
    { id: "072_identity_unification", name: "Identity Unification: token_version + credential_source + Hub access floor", run: identityUnification },
    { id: "073_sage_kb", name: "Sage Knowledge Base: admin-managed Markdown KB documents", run: sageKb },
    { id: "074_password_policy", name: "Password Policy: admin-editable min length + capital/small/number toggles (no PIN)", run: passwordPolicy },

];

/** Ids of every migration this build knows about (ledger ids, ordered). */
export const MIGRATION_IDS: string[] = migrations.map(m => m.id);

export interface MigrationRunResult {
    /** True when nothing had to be executed (the common, cheap case). */
    upToDate: boolean;
    /** Ids applied in THIS run (empty when up to date or adopted). */
    applied: string[];
    /** True when a legacy database was adopted instead of replayed. */
    adopted: boolean;
    /** True when another instance already held the migration lock. */
    skippedForAnotherWriter: boolean;
    /** Wall-clock duration of the whole call. */
    durationMs: number;
}

/**
 * Apply only the migrations this database has not recorded yet.
 * Idempotent, safe to call at every boot and from a deploy step.
 */
export async function runMigrations(): Promise<MigrationRunResult> {
    const startedAt = Date.now();
    const result: MigrationRunResult = {
        upToDate: false,
        applied: [],
        adopted: false,
        skippedForAnotherWriter: false,
        durationMs: 0,
    };

    // 2 round trips on a current schema: ledger probe + applied-ids read.
    const ledger = await loadLedger();

    if (ledger.createdNow && ledger.applied.size === 0) {
        // First boot with the ledger: adopt an already-current legacy
        // database instead of replaying 226 round trips of DDL.
        // Migrations 061, 062, 064, 065, 066, 067, 068, 069, 070, 071, 072, 073 and 074 have no adoption sentinel (the
        // sentinels are the leads/roadshows/users tables + the 041
        // index), so legacy adoption must leave them pending and run
        // them once after adopting the pre-existing schema baseline.
        // 061 is a data-only permission correction; 062's DDL is IF
        // NOT EXISTS, so its run is a no-op when the table is already
        // there; 064 only adds a nullable column + unique index; 065
        // only adds two nullable columns + an index + one options row;
        // 066 drops the unenforced fine_permissions table (IF EXISTS);
        // 067 only inserts/extends stage-rule rows (ON CONFLICT-safe);
        // 068 only creates the empty lead_targets table (IF NOT EXISTS);
        // 069 only adds nullable identity columns/indexes + the
        // C_LEVEL role + one permission definition + the empty
        // directory_sync_runs table (all IF NOT EXISTS / ON CONFLICT);
        // 070 only enables row level security on 15 existing tables
        // (existence-guarded, no-op when already enabled);
        // 071 only creates the three empty sheet-sync tables with
        // RLS enabled (IF NOT EXISTS);
        // 072 only adds defaulted/nullable users columns + the empty
        // hub_access_defaults table with RLS enabled (IF NOT EXISTS);
        // 073 only creates the empty sage_kb_documents table with
        // RLS enabled (IF NOT EXISTS);
        // 074 only creates the password_policy singleton table with
        // RLS enabled + one seed row preserving any admin-set
        // minimum (IF NOT EXISTS / ON CONFLICT DO NOTHING).
        const adoptionIds = MIGRATION_IDS.filter(id => id !== "061_rm_role_grant_scope" && id !== "062_lead_delete_requests" && id !== "064_users_idra_fa_code" && id !== "065_leads_corporate_client" && id !== "066_drop_fine_permissions" && id !== "067_stage_rules_next_action" && id !== "068_lead_targets" && id !== "069_directory_identity" && id !== "070_rls_advisory" && id !== "071_sheet_sync_tables" && id !== "072_identity_unification" && id !== "073_sage_kb" && id !== "074_password_policy");
        result.adopted = await tryAdoptLegacySchema(adoptionIds);
        if (result.adopted) {
            console.log(
                `✅ Schema ledger adopted ${adoptionIds.length} existing migrations; pending post-adoption migrations will now run`
            );
            // Do not return: migrations 061, 062, 064, 065, 066, 067, 068, 069, 070, 071, 072 and 073 intentionally
            // remain unrecorded. The locked pending pass below re-reads
            // the ledger and runs them.
        }
    }

    const pending = migrations.filter(m => !ledger.applied.has(m.id));
    if (pending.length === 0) {
        console.log(`✅ Schema up to date (${migrations.length} migrations recorded)`);
        result.upToDate = true;
        result.durationMs = Date.now() - startedAt;
        return result;
    }

    console.log(`➡️  Applying ${pending.length} pending migration(s)`);

    const locked = await withMigrationLock(async () => {
        // Re-read under the lock: another instance may have applied them
        // between our first read and acquiring the lock.
        const appliedNow = await readAppliedIds();
        const stillPending = pending.filter(m => !appliedNow.has(m.id));
        const appliedHere: string[] = [];

        for (const migration of stillPending) {
            const t0 = Date.now();
            console.log(`➡️ ${migration.name}`);
            await migration.run();
            // Recorded only after success: a failure leaves the migration
            // unrecorded so the next boot retries it.
            await recordApplied(migration.id, Date.now() - t0);
            appliedHere.push(migration.id);
            console.log(`✅ ${migration.name} completed`);
        }
        return appliedHere;
    });

    if (locked.outcome === "busy") {
        console.log("ℹ️  Another instance is migrating this database — skipping this boot's DDL");
        result.skippedForAnotherWriter = true;
    } else {
        result.applied = locked.result || [];
        result.upToDate = result.applied.length === 0;
    }

    result.durationMs = Date.now() - startedAt;
    if (result.applied.length) {
        console.log(`✅ All Database Migrations Completed (${result.applied.length} applied)`);
    }
    return result;
}
