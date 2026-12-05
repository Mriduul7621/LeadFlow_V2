/**
 * redesign-batch3-team-lead.test.ts — Role Redesign Batch 3
 * ------------------------------------------------------------------
 * Team Lead screens rebuilt to the Team Lead board (2026-12-05).
 * Source guards pinning the batch's board-fidelity changes, one
 * describe per board screen (audit rows T3–T12 in
 * STRICT_AUDIT.md). Behaviour is unchanged everywhere — these
 * pins hold the LOOK (board look, live behaviour).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const teamHome = () => stripComments(read('src/modules/workspace/pages/TeamOverviewHome.tsx'));
const leadList = () => stripComments(read('src/modules/leads/pages/LeadList.tsx'));
const lead360 = () => stripComments(read('src/modules/leads/pages/Lead360.tsx'));
const teamPage = () => stripComments(read('src/modules/team/pages/TeamOverview.tsx'));
const perfPage = () => stripComments(read('src/modules/dashboard/pages/ExecutionIntelligence.tsx'));
const perfBoard = () => stripComments(read('src/modules/dashboard/components/TeamPerformanceBoard.tsx'));
const upload = () => stripComments(read('src/modules/leads/pages/LeadUpload.tsx'));
const teamUsers = () => stripComments(read('src/modules/users/pages/TeamUserManagement.tsx'));
const nav = () => read('src/layouts/enterpriseNav.ts');
const css = () => read('src/index.css');

describe('Redesign Batch 3 — shared (subtitles, queue heading)', () => {
  it('board subtitles are verbatim (T8-1, T12-1) and Team Leads has none (T4-1)', () => {
    const n = nav();
    assert.ok(n.includes("'Team Members': 'Member workload and support needs.'"), 'Team Members subtitle is the board line');
    assert.ok(n.includes("'User Management': 'Your team and new joiners.'"), 'User Management subtitle is the board line');
    assert.ok(!n.includes("'Team Leads': 'Review your team members"), 'Team Leads subtitle retired (board has none)');
  });

  it('the queue subtitle is role-scoped (T7-18); the title stays Follow-up Queue (T7-17)', () => {
    const n = nav();
    assert.ok(n.includes("'Team follow-up health — overdue first.'"), 'board queue subtitle present');
    assert.ok(n.includes("pathname === '/follow-up' && (role === 'teamLead' || role === 'manager')"), 'subtitle scoped to team roles');
    assert.ok(n.includes("'Follow-up Queue': 'Prioritize overdue and upcoming follow-ups.'"), 'Employee queue subtitle unchanged');
  });

  it('board CSS for the batch exists (roster board rows, tiles, validation rows)', () => {
    const c = css();
    for (const cls of ['.ep-roster-row--board', '.ep-roster-boardsub', '.ep-stat-tiles--two', '.ep-validation-row', '.ep-miniavatar--lg']) {
      assert.ok(c.includes(cls), `${cls} styled`);
    }
  });
});

describe('Redesign Batch 3 — T3 Team Overview', () => {
  it('Add Lead is the full-width bottom button for the Team Lead (T3-2)', () => {
    const h = teamHome();
    assert.ok(h.includes("scope === 'teamLead' && canAccess('lead_generate', 'create')"), 'TL-gated Add Lead');
    assert.ok(h.includes('ep-board-btn ep-board-btn--olive'), 'board olive button');
    assert.ok(!h.includes('ep-btn ep-btn-primary" to="/leads/new"'), 'no header Add Lead action left');
  });

  it('card heads carry no sub-lines (T3-5, T3-8)', () => {
    const h = teamHome();
    assert.ok(!h.includes('Follow-up completion % · best first'), 'Member performance sub retired');
    assert.ok(h.includes('Overdue follow-up or no activity in 48h · '), 'the definition still rides in the dialog head');
  });

  it('at-risk rows carry avatar + Overdue badge, reason-only sub (T3-9, T3-10, T3-11)', () => {
    const h = teamHome();
    assert.ok(h.includes('ep-miniavatar'), 'at-risk avatar');
    assert.ok(h.includes('Overdue {overdueDays}d'), 'Overdue Nd badge');
    assert.ok(h.includes('dhakaDayStartMs'), 'Dhaka calendar-day math');
    assert.ok(!h.includes('lead.assignedTo ? ` · ${lead.assignedTo}`'), 'assignee out of the at-risk sub-line');
  });
});

describe('Redesign Batch 3 — T4/T5 Team Leads + My Leads', () => {
  it('team-scope mobile sub-line carries the assignee (T4-8)', () => {
    const l = leadList();
    assert.ok(l.includes("displayRole !== 'agent' && listScope === 'default'"), 'team-scope gate');
    assert.ok(l.includes('ownerName(lead)'), 'owner name in the sub-line');
  });

  it('the mobile chevron stays Employee-only (T4-11)', () => {
    const l = leadList();
    assert.ok(l.includes("displayRole === 'agent' && ("), 'chevron gated to the Employee list');
    assert.ok(l.includes('lf-row-action'), 'the Employee arrow remains');
  });
});

describe('Redesign Batch 3 — T6 Lead 360', () => {
  it('mobile Reassign is the full-width outlined board button (T6-15)', () => {
    const l = lead360();
    const mobile = l.slice(l.indexOf('<section className="space-y-4 md:hidden">'));
    assert.ok(mobile.includes('ep-board-btn ep-board-btn--outline'), 'outline board button');
    assert.ok(mobile.includes('> Reassign'), 'Reassign label on the button');
    assert.ok(mobile.includes('setReassignOpen(true)'), 'same reassign dialog');
  });
});

describe('Redesign Batch 3 — T8 Team Members', () => {
  it('no BackButton, board KPI label (T8-2, T8-3)', () => {
    const t = teamPage();
    assert.ok(!t.includes('BackButton'), 'top-level screen, no back control');
    assert.ok(t.includes('Avg. open leads'), 'board KPI label');
    assert.ok(!t.includes('Avg. active leads'), 'old label retired');
  });

  it('board roster rows + follow-up done sort (T8-5, T8-6, T8-7)', () => {
    const t = teamPage();
    assert.ok(t.includes('boardSub'), 'board sub-line prop');
    assert.ok(t.includes('assigned`'), 'designation • N assigned');
    assert.ok(t.includes('follow-up done'), 'sort control label');
    assert.ok(t.includes('ep-roster-pct'), 'pct cell marked for the board row');
  });

  it('the flat roster carries no sub-line (T8-8)', () => {
    const t = teamPage();
    assert.ok(t.includes('isDrillView && <div className="ep-muted">{listSub}</div>'), 'sub only on drill views');
  });
});

describe('Redesign Batch 3 — T9 Member Detail', () => {
  it('identity card with avatar + designation • department + Reports to (T9-2, T9-3)', () => {
    const t = teamPage();
    assert.ok(t.includes('ep-miniavatar--lg'), 'identity avatar');
    assert.ok(t.includes('Reports to {selectedMember.managerName}'), 'reports-to line');
    assert.ok(t.includes('selectedMember.department'), 'department stands in for the board zone');
  });

  it('Their leads: no count line, product • next follow-up sub (T9-4, T9-5)', () => {
    const t = teamPage();
    assert.ok(!t.includes('{memberLeads.length} lead'), 'count line retired');
    assert.ok(t.includes('lead.productName || lead.source'), 'product-first sub-line');
  });

  it('Reassign a lead opens the member leads (T9-7)', () => {
    const t = teamPage();
    assert.ok(t.includes('Reassign a lead'), 'board button label');
    assert.ok(t.includes('/leads?member='), 'opens the member leads list');
  });
});

describe('Redesign Batch 3 — T10 Team Performance', () => {
  it('the TL board block renders for teamLead only', () => {
    const p = perfPage();
    assert.ok(p.includes("role === 'teamLead'"), 'teamLead gate');
    assert.ok(p.includes('TeamPerformanceBoard'), 'board component wired');
    assert.ok(p.includes('scopePeople(people, self, role)'), 'scoped roster');
  });

  it('tiles + Performance by member from honest sources (T10-3, T10-10)', () => {
    const b = perfBoard();
    assert.ok(b.includes('Follow-up completion'), 'completion tile');
    assert.ok(b.includes('Members need support'), 'support tile');
    assert.ok(b.includes('memberCompletions'), 'same completion definition');
    assert.ok(b.includes('Performance by member'), 'by-member card');
    assert.ok(b.includes('leads • '), 'leads • converted sub-line');
    assert.ok(b.includes('/team?member='), 'rows open the member detail');
  });
});

describe('Redesign Batch 3 — T11 Lead Intake', () => {
  it('board dropzone wording + Choose file (T11-1, T11-3)', () => {
    const u = upload();
    assert.ok(u.includes('Drop a CSV or XLSX file here'), 'board dropzone title');
    assert.ok(u.includes('Choose file'), 'board browse label');
    assert.ok(!u.includes('Drop your file here'), 'old title retired');
    assert.ok(u.includes('up to 5,000 rows'), 'row cap stays 5,000 (locked decision 7)');
  });

  it('template download is a link under the dropzone (T11-4)', () => {
    const u = upload();
    assert.ok(u.includes('Download upload template (.xlsx)'), 'board link text');
    assert.ok(!u.includes('Download sample format'), 'header button retired');
  });

  it('validation card: board heading, metrics, breakdown, import label (T11-5, T11-6, T11-7, T11-10)', () => {
    const u = upload();
    assert.ok(u.includes('Last validation — dry run'), 'board heading');
    assert.ok(!u.includes('Data integrity assessment'), 'old heading retired');
    assert.ok(u.includes('Rows checked'), 'rows checked metric');
    assert.ok(u.includes('Valid rows'), 'valid rows metric');
    assert.ok(u.includes('Rows with errors'), 'rows with errors metric');
    assert.ok(u.includes('errorBreakdown'), 'grouped error breakdown');
    assert.ok(u.includes('valid rows`'), 'Import N valid rows button');
  });
});

describe('Redesign Batch 3 — T12 User Management', () => {
  it('no BackButton, no header pill (T12-2, T12-3)', () => {
    const t = teamUsers();
    assert.ok(!t.includes('BackButton'), 'top-level screen');
    assert.ok(!t.includes('Reports to you · Employee role only'), 'header pill retired');
  });

  it('joiner note + My team heading + bottom Add employee (T12-4, T12-6, T12-7)', () => {
    const t = teamUsers();
    assert.ok(t.includes('New joiners must set their password on first login'), 'board joiner note');
    assert.ok(t.includes('My team — {roster.length}'), 'board list heading');
    assert.ok(!t.includes('<h3>Your team</h3>'), 'old heading retired');
    assert.ok(t.includes('＋ Add employee'), 'board bottom button');
    assert.ok(t.includes('showForm'), 'form opens from the button');
  });
});
