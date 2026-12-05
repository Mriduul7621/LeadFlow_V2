/**
 * redesign-batch4-manager.test.ts — Role Redesign Batch 4
 * ------------------------------------------------------------------
 * Manager screens rebuilt to the Manager board (2026-12-05).
 * Source guards pinning the batch's board-fidelity changes, one
 * describe per board screen (audit rows M3–M12 in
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
const queue = () => stripComments(read('src/modules/leads/pages/FollowUpStrategy.tsx'));
const teamPage = () => stripComments(read('src/modules/team/pages/TeamOverview.tsx'));
const perfPage = () => stripComments(read('src/modules/dashboard/pages/ExecutionIntelligence.tsx'));
const perfBoard = () => stripComments(read('src/modules/dashboard/components/TeamPerformanceBoard.tsx'));
const roadshow = () => stripComments(read('src/modules/roadshows/pages/RoadshowPage.tsx'));
const roadshowService = () => stripComments(read('src/modules/roadshows/services/roadshowService.ts'));
const organogram = () => stripComments(read('src/modules/hierarchy/pages/TeamHierarchy.tsx'));
const css = () => read('src/index.css');

describe('Redesign Batch 4 — M3 Team Overview (shared with T3)', () => {
  it('no Add Lead for the Manager (the board has none; TL keeps the bottom button)', () => {
    const h = teamHome();
    assert.ok(h.includes("scope === 'teamLead' && canAccess('lead_generate', 'create')"), 'Add Lead stays TL-gated');
    assert.ok(!h.includes("scope === 'manager' && canAccess('lead_generate'"), 'no Manager Add Lead');
  });

  it('at-risk rows carry avatar + Overdue badge for every scope (M3-8, M3-9, M3-10)', () => {
    const h = teamHome();
    assert.ok(h.includes('Overdue {overdueDays}d'), 'Overdue Nd badge');
    assert.ok(h.includes('ep-miniavatar'), 'at-risk avatar');
  });
});

describe('Redesign Batch 4 — M4 Team Leads', () => {
  it('Manager TL groups are board rows, not KPI cards (M4-12)', () => {
    const l = leadList();
    assert.ok(l.includes('function ManagerTlGroups'), 'TL groups component present');
    const groups = l.slice(l.indexOf('function ManagerTlGroups'), l.indexOf('function ManagerTlMembers'));
    assert.ok(groups.includes('ep-member-list'), 'board member list');
    assert.ok(groups.includes('ep-member-row'), 'board rows');
    assert.ok(groups.includes('ep-miniavatar'), 'avatar circles');
    assert.ok(!groups.includes('ep-kpi-link'), 'KPI cards retired');
    assert.ok(groups.includes('open · '), 'open/converted split stays in the sub-line');
    assert.ok(groups.includes('/leads?tl='), 'drill-down behaviour kept');
  });
});

describe('Redesign Batch 4 — M7 Follow-up Queue', () => {
  it('the Manager TL grouping stays (M7-19 deferred — navigation behaviour)', () => {
    const q = queue();
    assert.ok(q.includes('managerGroups'), 'TL groups computed');
    assert.ok(q.includes('ep-tlgroup-list'), 'grouped accordion kept');
    assert.ok(q.includes("displayRole === 'manager'"), 'Manager-scoped grouping');
  });
});

describe('Redesign Batch 4 — M8 Team Members', () => {
  it('Manager rows carry the board sub-line on phones (M8); Admin untouched', () => {
    const t = teamPage();
    assert.ok(t.includes('boardSub={!isAdminView'), 'board sub for TL + Manager rows');
    assert.ok(t.includes('aggregate ? aggregate.totals.totalLeads : person.totalLeads'), 'group rows carry the subtree assigned total');
    assert.ok(t.includes('assigned`'), 'board "{designation} • {N} assigned" shape');
  });

  it('the drill-down itself stays (M8-9 deferred — Mahadi feature)', () => {
    const t = teamPage();
    assert.ok(t.includes('isDrillView'), 'drill view kept');
    assert.ok(t.includes('/team?node='), 'group rows still drill into the subtree');
  });
});

describe('Redesign Batch 4 — M10 Team Performance', () => {
  it('the Manager gets the board tiles (M10-3) without the member rows', () => {
    const p = perfPage();
    assert.ok(p.includes("role === 'manager' && ("), 'manager gate');
    assert.ok(p.includes('showMemberRows={false}'), 'tiles only for Manager');
    const b = perfBoard();
    assert.ok(b.includes('showMemberRows'), 'prop exists');
    assert.ok(b.includes('Follow-up completion'), 'completion tile');
    assert.ok(b.includes('Members need support'), 'support tile');
  });

  it('"Performance by team lead" is board rows on phones, the table on desktop (M10-10)', () => {
    const p = perfPage();
    assert.ok(p.includes('ep-tl-rows'), 'mobile board rows');
    assert.ok(p.includes('ep-tl-table'), 'desktop table wrapper');
    assert.ok(p.includes('leads • '), 'leads • converted sub-line');
    assert.ok(p.includes('Collected Premium'), 'desktop premium column kept');
    const c = css();
    assert.ok(c.includes('.ep-tl-rows { display: none; }'), 'rows hidden on desktop');
    assert.ok(c.includes('.ep-tl-table { display: none; }'), 'table hidden on phones');
  });

  it('"NCP by area" bars come from the scoped leads (M10-11)', () => {
    const p = perfPage();
    assert.ok(p.includes('NCP by area'), 'board card heading');
    assert.ok(p.includes('ncpByArea'), 'computed from scoped leads');
    assert.ok(p.includes('lead.collectedNCP'), 'collected NCP per lead');
    assert.ok(p.includes('lead.area'), 'grouped by the lead area');
    assert.ok(p.includes('ep-ncpbar-fill'), 'bars rendered');
    const c = css();
    assert.ok(c.includes('.ep-ncpbar-row'), 'bar rows styled');
  });
});

describe('Redesign Batch 4 — M11 Roadshow', () => {
  it('no BackButton, no tab bar (M11-1, M11-2)', () => {
    const r = roadshow();
    assert.ok(!r.includes('BackButton'), 'top-level screen, no back control');
    assert.ok(!r.includes('Roadshow Status'), 'status tab retired');
    assert.ok(!r.includes('activeTab'), 'tab state retired');
  });

  it('the stat tiles are computed from the list payload (M11-3)', () => {
    const r = roadshow();
    assert.ok(r.includes('This month'), 'month tile');
    assert.ok(r.includes('Leads captured'), 'captured tile');
    assert.ok(r.includes('converted so far'), 'converted sub-line');
    assert.ok(r.includes('ep-stat-sub'), 'tile sub-lines');
    assert.ok(r.includes('dhakaYmdParts'), 'Dhaka calendar-month math');
  });

  it('the bottom "＋ Plan roadshow" button opens the form (M11-4)', () => {
    const r = roadshow();
    assert.ok(r.includes('＋ Plan roadshow'), 'board button wording');
    assert.ok(r.includes('ep-board-btn ep-board-btn--olive'), 'board olive button');
    assert.ok(r.includes('setShowForm(true)'), 'opens the add form');
  });

  it('board status words + Live now (M11-5), stored values unchanged', () => {
    const r = roadshow();
    assert.ok(r.includes("pending: 'Scheduled'"), 'pending reads Scheduled');
    assert.ok(r.includes("execute: 'Completed'"), 'execute reads Completed');
    assert.ok(r.includes("reschedule: 'Rescheduled'"), 'reschedule reads Rescheduled');
    assert.ok(r.includes("cancel: 'Cancelled'"), 'cancel reads Cancelled');
    assert.ok(r.includes("'Live now'"), 'today reads Live now');
    assert.ok(r.includes('isScheduledToday'), 'Dhaka-today derivation');
    const s = roadshowService();
    assert.ok(s.includes("'pending' | 'execute' | 'reschedule' | 'cancel'"), 'stored workflow values untouched');
  });

  it('inline card stats + All roadshows heading (M11-6, M11-7, M11-10)', () => {
    const r = roadshow();
    assert.ok(r.includes('leads so far'), 'live stat line');
    assert.ok(r.includes('Team of '), 'scheduled stat line');
    assert.ok(r.includes('leads • '), 'completed stat line');
    assert.ok(r.includes('All roadshows'), 'list heading');
  });

  it('the Performance tab is rehoused in the detail, report-gated (M11-9)', () => {
    const r = roadshow();
    assert.ok(r.includes('canReport && roadshow.stageBreakdown.length > 0'), 'stage pills in detail, report-gated');
    assert.ok(!r.includes('roadshowService.performance'), 'no separate performance fetch');
    const s = roadshowService();
    assert.ok(!s.includes('/api/roadshows/performance'), 'dead client method removed (endpoint stays live)');
  });

  it('the Execute/Cancel workflow survives (M11-8 deferred)', () => {
    const r = roadshow();
    assert.ok(r.includes("changeStatus(roadshow, 'execute')"), 'Execute action kept');
    assert.ok(r.includes("changeStatus(roadshow, 'cancel')"), 'Cancel action kept');
    assert.ok(r.includes('beginEdit(roadshow)'), 'Edit kept');
  });
});

describe('Redesign Batch 4 — M12 Organogram', () => {
  it('the tap hint is the board wording (M12-8); the summary line was already board-exact (M12-7)', () => {
    const o = organogram();
    assert.ok(o.includes('Tap a person to open their team view.'), 'board hint');
    assert.ok(!o.includes('Details opens their team view'), 'old hint retired');
    assert.ok(o.includes('in your downline'), 'downline summary');
    assert.ok(o.includes('1 reporting line each'), 'reporting-line summary');
  });
});

describe('Redesign Batch 4 — shared CSS', () => {
  it('the batch classes exist', () => {
    const c = css();
    for (const cls of ['.ep-stat-sub', '.ep-section-title', '.ep-tl-rows', '.ep-ncpbar-row', '.ep-ncpbar-fill']) {
      assert.ok(c.includes(cls), `${cls} styled`);
    }
  });
});
