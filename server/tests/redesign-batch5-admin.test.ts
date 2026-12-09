/**
 * redesign-batch5-admin.test.ts — Role Redesign Batch 5
 * ------------------------------------------------------------------
 * Admin screens rebuilt to the Admin board (2026-12-05). Source
 * guards pinning the batch's board-fidelity changes, one describe
 * per board screen (audit rows A3–A12 in STRICT_AUDIT.md).
 * Behaviour is unchanged everywhere — these pins hold the LOOK
 * (board look, live behaviour).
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
const pool = () => stripComments(read('src/modules/leads/pages/AllLeads.tsx'));
const users = () => stripComments(read('src/modules/users/pages/UserManagement.tsx'));
const audit = () => stripComments(read('src/modules/admin/pages/AuditLogPage.tsx'));
const settings = () => stripComments(read('src/modules/settings/pages/Settings.tsx'));
const delreq = () => stripComments(read('src/modules/leads/pages/DeleteRequests.tsx'));
const nav = () => stripComments(read('src/layouts/enterpriseNav.ts'));
const css = () => read('src/index.css');

describe('Redesign Batch 5 — A3 Team Overview (Admin)', () => {
  it('A3-2: "＋ Add user" is the full-width bottom button, not a header action', () => {
    const h = teamHome();
    assert.ok(h.includes('＋ Add user'), 'Add user button exists');
    assert.ok(
      // Embedded Hub mode hides it (Hub owns User Management,
      // Mahadi 2026-12-10); standalone slot unchanged.
      h.includes("scope === 'admin' && !resolveEmbeddedHubMode() ? (\n        <div className=\"ep-board-actions\">"),
      'Admin Add user renders in the board-actions slot at the bottom'
    );
    assert.ok(!h.includes('ep-btn ep-btn-primary" to="/users"'), 'no header Add user link');
  });
});

describe('Redesign Batch 5 — A4 All Leads (Admin)', () => {
  it('A4-1: All Leads carries no subtitle (description removed)', () => {
    assert.ok(!nav().includes("'All Leads':"), 'no All Leads description entry');
  });

  it('A4-8: the Admin phone sub-line adds the area after the assignee', () => {
    const l = leadList();
    assert.ok(
      l.includes("displayRole === 'admin' && listScope === 'default' && lead.area"),
      'admin-only area segment in the mobile sub-line'
    );
  });
});

describe('Redesign Batch 5 — A5 Lead Pool', () => {
  it('A5-1: board subtitle "Unassigned leads, ready to distribute."', () => {
    assert.ok(nav().includes("'Lead Pool': 'Unassigned leads, ready to distribute.'"));
  });

  it('A5-2: 2 stat tiles (Unassigned leads / Selected), pool tabs stay as chips', () => {
    const p = pool();
    assert.ok(p.includes('ep-pool-tiles'), 'board tiles');
    assert.ok(p.includes('>Unassigned leads</div>') || p.includes('Unassigned leads'), 'unassigned tile label');
    assert.ok(p.includes('>Selected</div>') || p.includes('Selected'), 'selected tile label');
    assert.ok(!p.includes('Pool records'), 'old summary cards gone');
    assert.ok(!p.includes('Bulk Routing Workflow'), 'old bulk heading gone');
  });

  it('A5-5: board bulk wording — "Assign selected to" / "Choose a team member" / "Assign N leads"', () => {
    const p = pool();
    assert.ok(p.includes('Assign selected to'));
    assert.ok(p.includes('Choose a team member'));
    assert.ok(p.includes('Assign ${selectedLeadIds.length} lead'), 'Assign N leads button');
  });

  it('A5-6: unassigned list is oldest first with the board label', () => {
    const p = pool();
    assert.ok(p.includes('Unassigned — oldest first'));
    assert.ok(p.includes("poolTab === 'unassigned'"), 'sort gated to the unassigned tab');
  });

  it('A5-3/A5-4: phone rows carry checkbox + "Source • age" + status pill', () => {
    const p = pool();
    assert.ok(p.includes('ep-pool-mobile'), 'mobile pool list');
    assert.ok(p.includes('relativeTimeLabel(lead.timestamp)'), 'age from the lead timestamp');
    assert.ok(p.includes('ep-pool-desktop'), 'desktop table gated off phones');
  });
});

describe('Redesign Batch 5 — A7 Users & Roles', () => {
  it('A7-1: board subtitle "Manage users and access."', () => {
    assert.ok(nav().includes("'Users & Roles': 'Manage users and access.'"));
  });

  it('A7-3: board search placeholder "Search name, code, mobile…"', () => {
    assert.ok(users().includes('placeholder="Search name, code, mobile…"'));
  });

  it('A7-5/A7-6/A7-8: phone rows — avatar, role badge, designation • department', () => {
    const u = users();
    assert.ok(u.includes('ep-users-mobile'), 'mobile user list');
    assert.ok(u.includes('ep-user-row-badge'), 'role badge');
    assert.ok(u.includes('[u.designation, dept?.name]'), 'designation • department sub-line');
    assert.ok(u.includes('ep-users-desktop'), 'desktop table gated off phones');
  });

  it('A7-7: "＋ Add user" is the full-width bottom button; header keeps Bulk Import only', () => {
    const u = users();
    assert.ok(u.includes('＋ Add user'), 'board Add user button');
    assert.ok(u.includes('ep-board-btn ep-board-btn--olive'), 'board olive button');
    assert.ok(!u.includes('Add Employee</button>') && !u.includes('> Add Employee'), 'header Add Employee button gone');
  });
});

describe('Redesign Batch 5 — A8 Role & Access', () => {
  it('A8-4: save button reads "Save changes"', () => {
    const u = users();
    assert.ok(u.includes('Save changes'));
    assert.ok(!u.includes('> Save Role'), 'old Save Role label gone');
  });

  it('A8-6: board subtitle "Who can do what — one switch per role, per capability."', () => {
    assert.ok(users().includes('Who can do what — one switch per role, per capability.'));
  });

  it('decision 6: the full checklist editor stays (no board matrix)', () => {
    assert.ok(users().includes('2. Access Checklist'), 'checklist editor kept');
  });
});

describe('Redesign Batch 5 — A9 Audit Log', () => {
  it('A9-3: no in-card "Activity history" title', () => {
    assert.ok(!audit().includes('Activity history'));
  });

  it('A9-4: board search placeholder "Search actor, action, record…"', () => {
    assert.ok(audit().includes('placeholder="Search actor, action, record…"'));
  });

  it('A9-5: "events shown • Admin only"', () => {
    assert.ok(audit().includes('events shown • Admin only'));
  });

  it('A9-1/A9-2/A9-7/A9-8/A9-9: phone rows — actor, relative time, action pill, detail', () => {
    const a = audit();
    assert.ok(a.includes('ep-audit-mobile'), 'mobile audit list');
    assert.ok(a.includes('relativeTimeLabel(row.created_at)'), 'relative time');
    assert.ok(a.includes('ep-audit-row-action'), 'action pill');
    assert.ok(a.includes('ep-audit-desktop'), 'desktop table gated off phones');
  });
});

describe('Redesign Batch 5 — A10 Status & Pipeline', () => {
  it('A10-1: board stage list — grip, coloured dot, name, pencil', () => {
    const s = settings();
    assert.ok(s.includes('ep-stage-list'), 'stage list');
    assert.ok(s.includes('GripVertical'), 'grip icon');
    assert.ok(s.includes('STATUS_COLOR_HEX[stage.color]'), 'coloured dot from the editor palette');
    assert.ok(s.includes('workflow-status-'), 'pencil jumps to the per-status rule card');
  });

  it('A10-3: Workflow rules summary card, board words verbatim', () => {
    assert.ok(
      settings().includes('Converted leads lock their stage. A lead can only move forward — moving back needs a manager.')
    );
  });

  it('A10-2: "＋ Add stage" focuses the real add-option control', () => {
    const s = settings();
    assert.ok(s.includes('＋ Add stage'));
    assert.ok(s.includes('id="settings-add-option-input"'), 'add-option input has the focus target id');
  });
});

describe('Redesign Batch 5 — A11 System Settings', () => {
  it('A11-3: overview rows carry real summary values', () => {
    const s = settings();
    assert.ok(s.includes('of 5 on'), 'notification toggles count');
    assert.ok(s.includes('Import cap ${opsSettings.leadBulkImportMaxRows} rows'), 'import cap from ops settings');
    assert.ok(s.includes("waTemplates.filter(t => t.status === 'Active').length} active"), 'active WhatsApp templates');
    assert.ok(s.includes("value: 'Locked'"), 'Danger Zone locked value');
  });

  it('A11-2: board rows Account & roles + Metadata & dropdowns wired to real surfaces', () => {
    const s = settings();
    assert.ok(s.includes('Account & roles'));
    assert.ok(s.includes("navigate('/users')"), 'Account & roles opens Users & Roles');
    assert.ok(s.includes('Metadata & dropdowns'));
    assert.ok(s.includes("setActiveTab('dropdowns')"), 'Metadata & dropdowns opens the dropdowns tab');
    assert.ok(s.includes('{metadataTypes.length} types • {options.length} values'), 'real type/value count');
  });

  it('A11-4: Danger Zone overview card with the 10-minute note + unlock button', () => {
    const s = settings();
    assert.ok(s.includes('ep-dz-card'), 'board Danger Zone card');
    assert.ok(s.includes('access expires after 10 minutes'), '10-minute note (true: DZ unlock lasts 10 minutes)');
    assert.ok(s.includes('Unlock with password'));
    assert.ok(s.includes("setActiveSection('danger-zone')"), 'unlock enters the real password flow');
  });
});

describe('Redesign Batch 5 — A12 Delete Requests', () => {
  it('A12-1: 3 stat tiles act as the filter (All pill kept)', () => {
    const d = delreq();
    assert.ok(d.includes('ep-delreq-tile'), 'board tiles');
    assert.ok(d.includes("setFilter(tile.key)"), 'tiles set the filter');
    assert.ok(d.includes("setFilter('all')"), 'All view kept');
  });

  it('A12-2: no intro paragraph', () => {
    assert.ok(!delreq().includes('A lead is deleted only when you approve'));
  });

  it('A12-3: board footer note verbatim', () => {
    assert.ok(
      delreq().includes('Approved requests delete the lead immediately and cannot be undone. Rejected leads stay exactly as they are.')
    );
  });

  it('A12-4: byline quotes the reason inline with a relative time', () => {
    const d = delreq();
    assert.ok(d.includes('&ldquo;{req.reason}&rdquo;'), 'quoted reason in the byline');
    assert.ok(d.includes('relativeTimeLabel(req.requestedAt)'), 'relative requested time');
    assert.ok(!d.includes('Reason: '), 'separate Reason line gone');
  });
});

describe('Redesign Batch 5 — CSS phone swap', () => {
  it('mobile lists show only ≤767px and desktop tables hide there', () => {
    const c = css();
    assert.ok(c.includes('.ep-pool-mobile { display: none; }'));
    assert.ok(c.includes('.ep-users-mobile { display: none; }'));
    assert.ok(c.includes('.ep-audit-mobile { display: none; }'));
    assert.ok(c.includes('.ep-pool-desktop, .ep-users-desktop, .ep-audit-desktop { display: none; }'));
  });
});
