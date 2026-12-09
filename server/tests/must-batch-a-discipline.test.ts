/**
 * must-batch-a-discipline.test.ts — Must Batch A: agent discipline
 * (2026-12-04, product review Must #1/#2/#5 + honesty bundle).
 * ------------------------------------------------------------------
 * Pins the Batch A behaviour:
 *  (a) code-default stage rules: EVERY non-terminal status requires
 *      a next-action date on a status write (Meeting Fixed keeps
 *      meetingDate as its next action; Proposal Sent gains the date
 *      alongside product/sum/FYCP; the terminal pair stays exempt);
 *  (b) migration 067 brings the STORED rules to the same shape —
 *      inserts the seven previously rule-less statuses, appends the
 *      date to Proposal Sent, is idempotent, and never overwrites an
 *      admin-created rule;
 *  (c) the migration registry tail + legacy-adoption exclusion;
 *  (d) leadAging helpers (next-follow-up + last-activity on Dhaka
 *      day boundaries);
 *  (e) the LeadList 'nextfollowup' column sort (soonest first,
 *      dateless last in both directions);
 *  (f) the Follow-up Queue label is unified for every role
 *      (sidebar label == page H1 == "Follow-up Queue");
 *  (g) source guards for the honesty bundle (NCP "—" fallback,
 *      pipeline board stage completeness + the server's Proposal
 *      Sent count, queue truncation notice, rule-driven LeadUpdate
 *      date field).
 *
 * The queue's noaction bucket membership/counts/ordering are pinned
 * end-to-end in lead-followup-queue-integration.test.ts (R–V).
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { _setTestPoolForTest, _resetPoolsForTest, closePool } from '../database/connection.js';
import { getPGliteInstanceAsync, createPGlitePoolAsync, resetPGlite } from '../database/pglitePool.js';
import { up as migrate060 } from '../database/migrations/060_stage_rules_terminal.js';
import { up as migrate067 } from '../database/migrations/067_stage_rules_next_action.js';
import { MIGRATION_IDS } from '../database/runMigrations.js';
import {
  LEAD_STAGE_RULES,
  validateLeadStatusFields,
} from '../../src/modules/leads/utils/leadStatusRules.js';
import {
  nextFollowUpMs,
  lastActivityMs,
  dhakaDaysSince,
  lastActivityLabel,
  nextFollowUpDateLabel,
} from '../../src/modules/leads/utils/leadAging.js';
import {
  compareLeadsByColumn,
  nextColumnSort,
  columnSortLabel,
  COLUMN_SORT_LABELS,
} from '../../src/modules/leads/utils/leadColumnSort.js';
import {
  buildEnterpriseNavGroups,
  enterpriseHeadingForPath,
} from '../../src/layouts/enterpriseNav.js';
import type { Lead } from '../../src/modules/shared/types/index.js';

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8');

// Test-only fixture secret (assembled in parts, mirroring the other suites).
const JWT_SECRET = ['must', 'batch', 'a', 'test', 'secret'].join('-');

let getEffectiveStageRules: typeof import('../services/StageRulesService.js').getEffectiveStageRules;

const NON_TERMINAL_DATE_STATUSES = [
  'New', 'Contacted', 'No Response', 'Busy', 'Interested',
  'Follow-up Set', 'Meeting Completed', 'Pipeline Locked',
];

const NEXT_DATE = '2026-12-05T04:00:00.000Z';

function makeLead(partial: Partial<Lead>): Lead {
  return {
    id: 'L1',
    creationDate: '2026-11-01T00:00:00.000Z',
    prospectName: 'Test',
    mobile: '01710000000',
    profession: '',
    familyMember: '',
    maritalStatus: '',
    hasChild: false,
    area: '',
    source: '',
    productName: '',
    campaignName: '',
    assignedTo: 'EMP1',
    currentStatus: 'Contacted',
    projectedNCP: 0,
    collectedNCP: 0,
    timestamp: '2026-11-01T00:00:00.000Z',
    ...partial,
  } as Lead;
}

describe('Must Batch A — code-default stage rules', () => {
  it('the default table covers all 12 canonical statuses in pipeline order', () => {
    assert.deepEqual(
      LEAD_STAGE_RULES.map(r => r.status),
      [
        'New', 'Contacted', 'No Response', 'Busy', 'Interested', 'Follow-up Set',
        'Meeting Fixed', 'Meeting Completed', 'Proposal Sent', 'Pipeline Locked',
        'Converted', 'Not Interested',
      ],
    );
  });

  it('every non-terminal status requires a next-follow-up date on a status write', () => {
    for (const status of NON_TERMINAL_DATE_STATUSES) {
      const violations = validateLeadStatusFields(status, {});
      assert.deepEqual(
        violations.map(v => v.field),
        ['nextFollowUpDate'],
        `${status} without a date must be refused`,
      );
      assert.deepEqual(
        validateLeadStatusFields(status, { nextFollowUpDate: NEXT_DATE }),
        [],
        `${status} with a date must pass`,
      );
    }
  });

  it('Meeting Fixed keeps meetingDate as its (only) next-action date', () => {
    assert.deepEqual(validateLeadStatusFields('Meeting Fixed', {}).map(v => v.field), ['meetingDate']);
    assert.deepEqual(validateLeadStatusFields('Meeting Fixed', { meetingDate: NEXT_DATE }), []);
    assert.deepEqual(
      validateLeadStatusFields('Meeting Fixed', { nextFollowUpDate: NEXT_DATE }).map(v => v.field),
      ['meetingDate'],
      'a follow-up date alone does not satisfy the meeting rule',
    );
  });

  it('Proposal Sent requires product, sum, projected FYCP AND the chase date', () => {
    assert.deepEqual(
      validateLeadStatusFields('Proposal Sent', {}).map(v => v.field),
      ['productName', 'sumAssured', 'projectedNCP', 'nextFollowUpDate'],
    );
    assert.deepEqual(
      validateLeadStatusFields('Proposal Sent', {
        productName: 'SLI Classic', sumAssured: 1000000, projectedNCP: 42000, nextFollowUpDate: NEXT_DATE,
      }),
      [],
    );
    assert.deepEqual(
      validateLeadStatusFields('Proposal Sent', {
        productName: 'SLI Classic', sumAssured: 1000000, projectedNCP: 42000,
      }).map(v => v.field),
      ['nextFollowUpDate'],
      'the money fields alone no longer save a proposal',
    );
  });

  it('the terminal pair carries no date requirement', () => {
    assert.deepEqual(
      validateLeadStatusFields('Converted', {}).map(v => v.field),
      ['productName', 'sumAssured', 'collectedNCP'],
    );
    assert.deepEqual(validateLeadStatusFields('Not Interested', {}).map(v => v.field), ['lossReason']);
    assert.deepEqual(validateLeadStatusFields('Not Interested', { lossReason: 'High Premium' }), []);
  });

  it('an unknown status still carries no extra requirement (dictionary rejects it upstream)', () => {
    assert.deepEqual(validateLeadStatusFields('Something Else', {}), []);
  });
});

describe('Must Batch A — migration 067 (stored rules)', () => {
  let pool: any;

  const STATUS_SEED: Array<{ value: string; meta: Record<string, unknown> }> = [
    { value: 'New', meta: { color: 'slate', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Contacted', meta: { color: 'blue', isWon: false, isLost: false, isTerminal: false } },
    { value: 'No Response', meta: { color: 'amber', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Busy', meta: { color: 'orange', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Interested', meta: { color: 'teal', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Follow-up Set', meta: { color: 'indigo', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Meeting Fixed', meta: { color: 'purple', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Meeting Completed', meta: { color: 'violet', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Proposal Sent', meta: { color: 'cyan', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Pipeline Locked', meta: { color: 'yellow', isWon: false, isLost: false, isTerminal: false } },
    { value: 'Converted', meta: { color: 'green', isWon: true, isLost: false, isTerminal: true } },
    { value: 'Not Interested', meta: { color: 'red', isWon: false, isLost: true, isTerminal: true } },
  ];

  async function storedRules(): Promise<Map<string, Array<{ field: string }>>> {
    const res = await pool.query(
      `SELECT o.option_value AS status, r.required_fields
         FROM lead_stage_rules r JOIN options o ON o.id = r.status_option_id`,
    );
    const out = new Map<string, Array<{ field: string }>>();
    for (const row of res.rows) out.set(String(row.status), row.required_fields);
    return out;
  }

  before(async () => {
    process.env.DATABASE_URL = 'postgres://test:test@localhost:5432/test';
    process.env.JWT_SECRET = JWT_SECRET;
    process.env.NODE_ENV = 'test';
    ({ getEffectiveStageRules } = await import('../services/StageRulesService.js'));

    await getPGliteInstanceAsync();
    pool = await createPGlitePoolAsync();
    _setTestPoolForTest(pool);
    await pool.query(`CREATE TABLE IF NOT EXISTS options (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), field_key VARCHAR(100) NOT NULL, option_value VARCHAR(255) NOT NULL, option_label VARCHAR(255), sort_order INT DEFAULT 0, is_default BOOLEAN DEFAULT FALSE, is_active BOOLEAN DEFAULT TRUE, meta JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMP DEFAULT NOW(), updated_at TIMESTAMP DEFAULT NOW(), UNIQUE(field_key, option_value));`);
    for (let i = 0; i < STATUS_SEED.length; i++) {
      const s = STATUS_SEED[i];
      await pool.query(
        `INSERT INTO options (field_key, option_value, option_label, sort_order, meta) VALUES ('FollowUpStatus', $1, $1, $2, $3::jsonb)`,
        [s.value, i + 1, JSON.stringify(s.meta)],
      );
    }
  });

  after(async () => {
    await closePool();
    _resetPoolsForTest();
    resetPGlite();
    delete process.env.DATABASE_URL;
  });

  it('060 seeds 5 rules; 067 brings the stored set to all 12 statuses', async () => {
    await migrate060();
    assert.equal((await storedRules()).size, 5, 'DZ-6 seed shape before Batch A');

    await migrate067();
    const rules = await storedRules();
    assert.equal(rules.size, 12);
    for (const status of NON_TERMINAL_DATE_STATUSES) {
      assert.deepEqual(
        (rules.get(status) || []).map(f => f.field),
        ['nextFollowUpDate'],
        `${status} stored rule`,
      );
    }
    assert.deepEqual(
      (rules.get('Proposal Sent') || []).map(f => f.field),
      ['productName', 'sumAssured', 'projectedNCP', 'nextFollowUpDate'],
      'Proposal Sent gains the chase date alongside its money fields',
    );
    assert.deepEqual((rules.get('Meeting Fixed') || []).map(f => f.field), ['meetingDate']);
    assert.deepEqual(
      (rules.get('Converted') || []).map(f => f.field),
      ['productName', 'sumAssured', 'collectedNCP'],
      'terminal rules are untouched',
    );
  });

  it('067 is idempotent — a re-run adds nothing and never duplicates the Proposal date', async () => {
    await migrate067();
    const rules = await storedRules();
    assert.equal(rules.size, 12);
    assert.equal((rules.get('Proposal Sent') || []).length, 4);
  });

  it('an admin-created rule for a previously rule-less status survives 067', async () => {
    await pool.query(`DELETE FROM lead_stage_rules`);
    await migrate060();
    // An admin (Danger Zone) gave Busy a custom rule before 067 ran.
    await pool.query(
      `INSERT INTO lead_stage_rules (status_option_id, required_fields)
         SELECT id, '[{"field":"lossReason","label":"Loss reason"}]'::jsonb
           FROM options WHERE field_key = 'FollowUpStatus' AND option_value = 'Busy'`,
    );
    await migrate067();
    const rules = await storedRules();
    assert.deepEqual(
      (rules.get('Busy') || []).map(f => f.field),
      ['lossReason'],
      'ON CONFLICT DO NOTHING preserves the admin rule',
    );
    assert.equal(rules.size, 12, 'the other six inserts still land');
  });

  it('the effective rules the server enforces now cover every non-terminal status', async () => {
    const effective = await getEffectiveStageRules();
    const byStatus = new Map(effective.map(r => [r.status, r.required.map(f => f.field)]));
    for (const status of NON_TERMINAL_DATE_STATUSES) {
      if (status === 'Busy') continue; // admin-customised above
      assert.deepEqual(byStatus.get(status), ['nextFollowUpDate'], `${status} effective rule`);
    }
    assert.deepEqual(byStatus.get('Meeting Fixed'), ['meetingDate']);
    assert.ok((byStatus.get('Proposal Sent') || []).includes('nextFollowUpDate'));
  });
});

describe('Must Batch A — migration registry', () => {
  it('067 stays registered and is excluded from legacy adoption (070 is the tail)', () => {
    assert.equal(MIGRATION_IDS[MIGRATION_IDS.length - 1], '072_identity_unification');
    const runner = read('server/database/runMigrations.ts');
    assert.ok(
      runner.includes('id !== "067_stage_rules_next_action"'),
      'an adopted legacy database must still run 067 once',
    );
  });
});

describe('Must Batch A — leadAging helpers', () => {
  // 2026-12-04 10:00 Asia/Dhaka == 04:00 UTC.
  const NOW = new Date('2026-12-04T04:00:00.000Z');

  it('nextFollowUpMs parses a real date and rejects junk/missing', () => {
    assert.equal(nextFollowUpMs(makeLead({ nextFollowUpDate: '2026-12-05T04:00:00.000Z' })), Date.parse('2026-12-05T04:00:00.000Z'));
    assert.equal(nextFollowUpMs(makeLead({ nextFollowUpDate: undefined })), null);
    assert.equal(nextFollowUpMs(makeLead({ nextFollowUpDate: 'not-a-date' })), null);
  });

  it('lastActivityMs takes the latest of last-follow-up and history, else creation', () => {
    const lead = makeLead({
      lastFollowUpDate: '2026-12-01T04:00:00.000Z',
      statusHistory: [
        { status: 'New', date: '2026-11-20T04:00:00.000Z', remarks: '' },
        { status: 'Contacted', date: '2026-12-03T04:00:00.000Z', remarks: '' },
      ] as Lead['statusHistory'],
    });
    assert.equal(lastActivityMs(lead), Date.parse('2026-12-03T04:00:00.000Z'));
    const untouched = makeLead({ lastFollowUpDate: undefined, statusHistory: [] });
    assert.equal(lastActivityMs(untouched), Date.parse('2026-11-01T00:00:00.000Z'), 'creation is the fallback touch');
  });

  it('dhakaDaysSince counts Dhaka calendar days, never negative', () => {
    assert.equal(dhakaDaysSince(Date.parse('2026-12-03T18:30:00.000Z'), NOW), 0, '00:30 Dhaka today is today');
    assert.equal(dhakaDaysSince(Date.parse('2026-12-03T17:00:00.000Z'), NOW), 1, '23:00 Dhaka yesterday is 1d');
    assert.equal(dhakaDaysSince(Date.parse('2026-12-01T04:00:00.000Z'), NOW), 3);
    assert.equal(dhakaDaysSince(Date.parse('2026-12-10T04:00:00.000Z'), NOW), 0, 'future clamps to 0');
  });

  it('lastActivityLabel renders today / Nd ago / empty', () => {
    assert.equal(lastActivityLabel(makeLead({ lastFollowUpDate: '2026-12-04T01:00:00.000Z' }), NOW), 'Active today');
    assert.equal(lastActivityLabel(makeLead({ lastFollowUpDate: '2026-12-01T04:00:00.000Z' }), NOW), 'Active 3d ago');
    assert.equal(
      lastActivityLabel(makeLead({ lastFollowUpDate: undefined, statusHistory: [], creationDate: '', timestamp: '' }), NOW),
      '',
    );
  });

  it('nextFollowUpDateLabel is a display string for dated leads, null for dateless', () => {
    const label = nextFollowUpDateLabel(makeLead({ nextFollowUpDate: '2026-12-05T04:00:00.000Z' }));
    assert.equal(typeof label, 'string');
    assert.ok((label || '').length > 0);
    assert.equal(nextFollowUpDateLabel(makeLead({ nextFollowUpDate: undefined })), null);
  });
});

describe('Must Batch A — LeadList next-follow-up column sort', () => {
  const owner = () => 'Owner';
  const soon = makeLead({ id: 'soon', nextFollowUpDate: '2026-12-05T04:00:00.000Z' });
  const later = makeLead({ id: 'later', nextFollowUpDate: '2026-12-20T04:00:00.000Z' });
  const dateless = makeLead({ id: 'dark', nextFollowUpDate: undefined });

  it('the column exists with a soonest-first natural order and honest label', () => {
    assert.equal(COLUMN_SORT_LABELS.nextfollowup, 'Next follow-up');
    assert.deepEqual(nextColumnSort(null, 'nextfollowup'), { key: 'nextfollowup', dir: 'asc' });
    assert.deepEqual(nextColumnSort({ key: 'nextfollowup', dir: 'asc' }, 'nextfollowup'), { key: 'nextfollowup', dir: 'desc' });
    assert.equal(nextColumnSort({ key: 'nextfollowup', dir: 'desc' }, 'nextfollowup'), null);
    assert.equal(columnSortLabel({ key: 'nextfollowup', dir: 'asc' }), 'Next follow-up (Soonest first)');
    assert.equal(columnSortLabel({ key: 'nextfollowup', dir: 'desc' }), 'Next follow-up (Latest first)');
  });

  it('soonest first ascending; dateless last in BOTH directions', () => {
    const asc = { key: 'nextfollowup', dir: 'asc' } as const;
    const desc = { key: 'nextfollowup', dir: 'desc' } as const;
    assert.ok(compareLeadsByColumn(soon, later, asc, owner) < 0);
    assert.ok(compareLeadsByColumn(soon, later, desc, owner) > 0);
    assert.ok(compareLeadsByColumn(soon, dateless, asc, owner) < 0, 'dated before dateless (asc)');
    assert.ok(compareLeadsByColumn(soon, dateless, desc, owner) < 0, 'dated before dateless (desc)');
    assert.ok(compareLeadsByColumn(dateless, soon, desc, owner) > 0, 'dateless never floats to the top');
  });
});

describe('Must Batch A — Follow-up Queue label unified', () => {
  it('every role\'s /follow-up sidebar label is "Follow-up Queue"', () => {
    for (const role of ['admin', 'manager', 'teamLead', 'agent'] as const) {
      const groups = buildEnterpriseNavGroups({
        role,
        canOpen: () => true,
        canAccess: () => true,
        grantsSettled: true,
      });
      const item = groups.flatMap(g => g.items).find(i => i.path === '/follow-up');
      assert.ok(item, `${role} nav carries /follow-up`);
      assert.equal(item!.label, 'Follow-up Queue', `${role} label`);
      assert.equal(enterpriseHeadingForPath(role, '/follow-up').title, 'Follow-up Queue', `${role} H1`);
    }
  });

  it('no "Follow-up Monitor" label remains in the nav source', () => {
    const nav = read('src/layouts/enterpriseNav.ts');
    assert.ok(!nav.includes("label: 'Follow-up Monitor'"));
    assert.ok(!nav.includes("'Follow-up Monitor':"), 'the dead description entry is gone');
  });
});

describe('Must Batch A — honesty bundle source guards', () => {
  it('NCP avgResponseTAT falls back to "—", never a fabricated 24.0h', () => {
    const page = read('src/modules/dashboard/pages/NcpProgress.tsx');
    assert.ok(!page.includes("'24.0h'"), 'the fabricated default is gone');
    assert.ok(page.includes(": '—';"), 'the honest fallback renders');
  });

  it('the pipeline board lists every canonical stage and the server counts Proposal Sent', () => {
    const page = read('src/modules/dashboard/pages/SalesPipelinePage.tsx');
    for (const stage of ['No Response', 'Busy', 'Follow-up Set', 'Proposal Sent', 'Not Interested']) {
      assert.ok(page.includes(`'${stage}'`), `board includes ${stage}`);
    }
    const dash = read('server/routes/production/dashboard.routes.ts');
    assert.ok(dash.includes('AS proposal_sent'), 'the aggregate counts Proposal Sent');
    assert.ok(dash.includes("statusCounts['Proposal Sent']"), 'the count reaches the payload');
  });

  it('the Queue page shows the noaction tab and the truncation notice', () => {
    const page = read('src/modules/leads/pages/FollowUpStrategy.tsx');
    assert.ok(page.includes("id: 'noaction', label: 'No next action'"));
    assert.ok(page.includes('Showing the first {pageLimit} of {pageTotal}'), 'the capped list says so');
    assert.ok(page.includes('listTruncated'), 'the notice is driven by the server pagination total');
  });

  it('LeadUpdate shows the next-date field from the effective rule, not the status name', () => {
    const page = read('src/modules/leads/pages/LeadUpdate.tsx');
    assert.ok(
      page.includes("required.some((f) => f.field === 'nextFollowUpDate')"),
      'field visibility is rule-driven',
    );
    assert.ok(!page.includes('const needsFollowUpAt = effectiveStatus === FOLLOW_UP_SET'));
  });

  it('the queue endpoint accepts and classifies the noaction bucket', () => {
    const route = read('server/routes/production/leads.routes.ts');
    assert.ok(route.includes("'overdue', 'today', 'upcoming', 'noaction', 'all'"), 'bucket validation');
    assert.ok(route.includes("THEN 'noaction'"), 'the SQL bucket expression classifies dateless leads');
  });
});
