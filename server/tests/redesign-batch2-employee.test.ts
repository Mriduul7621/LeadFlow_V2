/**
 * redesign-batch2-employee.test.ts — Role Redesign Batch 2
 * ------------------------------------------------------------------
 * Employee screens rebuilt to the Employee board (2026-12-05).
 * Source guards pinning the batch's board-fidelity changes, one
 * describe per board screen (audit rows E3–E12 in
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

const agentHome = () => stripComments(read('src/modules/workspace/pages/AgentHome.tsx'));
const leadList = () => stripComments(read('src/modules/leads/pages/LeadList.tsx'));
const lead360 = () => stripComments(read('src/modules/leads/pages/Lead360.tsx'));
const leadGenerate = () => stripComments(read('src/modules/leads/pages/LeadGenerate.tsx'));
const queue = () => stripComments(read('src/modules/leads/pages/FollowUpStrategy.tsx'));
const workbench = () => stripComments(read('src/modules/workbench/pages/DailyWorkbench.tsx'));
const pipelinePage = () => stripComments(read('src/modules/dashboard/pages/SalesPipelinePage.tsx'));
const activities = () => stripComments(read('src/modules/leads/pages/Activities.tsx'));
const calendar = () => stripComments(read('src/modules/auth/pages/TaskCalendar.tsx'));
const perf = () => stripComments(read('src/modules/dashboard/components/AgentPerformance.tsx'));
const perfPage = () => stripComments(read('src/modules/dashboard/pages/ExecutionIntelligence.tsx'));
const statusMeta = () => read('src/modules/workflow/utils/leadStatusMeta.ts');
const nav = () => read('src/layouts/enterpriseNav.ts');
const css = () => read('src/index.css');

describe('Redesign Batch 2 — shared (stage colours, page subtitles)', () => {
  it('fallback stage colours follow the board Lead Stages legend', () => {
    const m = statusMeta();
    for (const hex of ['#0359B3', '#026A8B', '#978C21', '#F3702B', '#7C3AED', '#B45309', '#2E7D46']) {
      assert.ok(m.includes(hex), `board stage hex ${hex} present`);
    }
    assert.ok(m.includes('export function getLeadStatusHex'), 'hex accessor for bars');
    assert.ok(m.includes("'New': 'blue'"), 'New is board blue');
    assert.ok(m.includes("'Interested': 'olive'"), 'Interested is board olive');
    assert.ok(m.includes("'Meeting Fixed': 'orange'"), 'Meeting Fixed is board orange');
    assert.ok(m.includes("'Pipeline Locked': 'amber'"), 'Pipeline Locked is board rust');
  });

  it('board pages carry no subtitle where the board has none (E4-1, E10-1, E11-1, E8-1)', () => {
    const n = nav();
    assert.ok(!n.includes("'My Leads': 'Manage your assigned leads"), 'My Leads subtitle retired');
    assert.ok(!n.includes("Activities: 'Review calls"), 'Activities subtitle retired');
    assert.ok(!n.includes("'Task Calendar': 'Review tasks"), 'Task Calendar subtitle retired');
    assert.ok(n.includes("'Daily Workbench': 'Your day at a glance.'"), 'Workbench subtitle is the board line');
  });

  it('board component CSS exists (pill, chips, buttons, tiles, stage bars, dots)', () => {
    const c = css();
    for (const cls of ['.lf-mobile-lead-pill', '.ep-row-avatar', '.ep-row-badge--overdue', '.ep-board-chip', '.ep-board-btn--olive', '.ep-board-btn--orange', '.ep-stat-tile', '.ep-stagebar-fill', '.ep-bottleneck', '.ep-stageconv-row']) {
      assert.ok(c.includes(cls), `${cls} styled`);
    }
  });
});

describe('Redesign Batch 2 — My Work (E3)', () => {
  it('greeting stands alone; Add Lead is the full-width bottom button (E3-1..E3-3)', () => {
    const h = agentHome();
    assert.ok(h.includes('<OverviewHeading title={greeting} sub="" />'), 'no subtitle, no header actions');
    assert.ok(!h.includes('View tasks'), 'View tasks retired');
    assert.ok(h.includes('ep-board-btn ep-board-btn--olive'), 'board Add Lead button');
    assert.ok(h.includes('＋ Add Lead'), 'board button label');
  });

  it('priority rows are avatar + product + due badge; View all opens the queue (E3-6, E3-7)', () => {
    const h = agentHome();
    assert.ok(h.includes('ep-row-avatar'), 'avatar in priority row');
    assert.ok(h.includes('ep-row-badge'), 'due badge in priority row');
    assert.ok(h.includes('to="/follow-up?bucket=today"'), 'View all deep-links the Today bucket');
    assert.ok(!h.includes('priorityDialogOpen'), 'today/tomorrow dialog retired');
    assert.ok(!h.includes('Tap a follow-up to log its outcome'), 'priority card foot retired');
  });

  it('pipeline header is the board line; no legend, no View all (E3-8..E3-10)', () => {
    const h = agentHome();
    assert.ok(h.includes('leads • {convertedPct}% converted'), 'board pipeline header');
    assert.ok(!h.includes('ep-pipeline-legend'), 'legend retired');
    assert.ok(!h.includes('leads in view'), 'old header wording retired');
  });
});

describe('Redesign Batch 2 — My Leads (E4)', () => {
  it('mobile search is always visible; no search toggle (E4-2)', () => {
    const l = leadList();
    assert.ok(!l.includes('mobileSearchOpen'), 'search toggle state retired');
    assert.ok(l.includes('className="lf-mobile-lead-search"'), 'search bar renders unconditionally');
  });

  it('mobile row: product • next-action sub-line, per-stage pill top-right (E4-8..E4-10)', () => {
    const l = leadList();
    assert.ok(l.includes('lead.productName || lead.mobile'), 'product-first sub-line');
    assert.ok(l.includes('lf-mobile-lead-pill'), 'board pill');
    assert.ok(l.includes('getLeadStatusColorClasses(lead.currentStatus'), 'per-stage colour');
    const mobile = l.slice(l.indexOf('lf-mobile-lead-list'), l.indexOf('lf-desktop-lead-table'));
    assert.ok(!mobile.includes('lf-mobile-lead-status'), 'old single-tint badge retired from the row');
  });
});

describe('Redesign Batch 2 — Lead 360 (E5)', () => {
  it('mobile header: back chevron + avatar + product • source (E5-1..E5-3)', () => {
    const l = lead360();
    assert.ok(l.includes('ChevronLeft'), 'back chevron');
    assert.ok(l.includes("join(' • ')"), 'product • source sub-line');
    assert.ok(l.includes('ep-row-avatar'), 'initials avatar');
  });

  it('three stat tiles from real data (E5-4..E5-6)', () => {
    const l = lead360();
    assert.ok(l.includes('ep-stat-tiles'), 'tile row');
    assert.ok(l.includes('Quality score'), 'quality tile');
    assert.ok(l.includes('Activities logged'), 'activities tile');
    assert.ok(l.includes('Next follow-up'), 'next follow-up tile');
    assert.ok(l.includes('lead.leadQuality ? lead.leadQuality.score'), 'real server score');
  });

  it('full-width Call + WhatsApp; Timeline heading (E5-10, E5-12, E5-13)', () => {
    const l = lead360();
    assert.ok(l.includes('ep-board-btn ep-board-btn--olive'), 'board Call button');
    assert.ok(l.includes('<WhatsAppAction variant="full"'), 'board WhatsApp button');
    assert.ok(l.includes('>Timeline</h3>'), 'board timeline heading');
    assert.ok(!l.includes('>Lead Timeline</h3>'), 'old heading retired');
  });
});

describe('Redesign Batch 2 — Add Lead (E6)', () => {
  it('main form order: Product, Campaign, Profession in; Email behind the toggle (E6-1..E6-4)', () => {
    const f = leadGenerate();
    const moreDetailsAt = f.indexOf('showMoreDetails &&');
    const productAt = f.indexOf("isFieldVisible('productName')");
    const campaignAt = f.indexOf("isFieldVisible('campaignName')");
    const professionAt = f.indexOf("isFieldVisible('profession')");
    const emailAt = f.indexOf("isFieldVisible('email')");
    assert.ok(productAt !== -1 && productAt < moreDetailsAt, 'Product is a main-form field');
    assert.ok(campaignAt !== -1 && campaignAt < moreDetailsAt, 'Campaign is a main-form field');
    assert.ok(professionAt !== -1 && professionAt < moreDetailsAt, 'Profession is a main-form field');
    assert.ok(emailAt > moreDetailsAt, 'Email sits behind More details');
    assert.ok(f.includes("'email', 'occupation'"), 'MORE_DETAILS_FIELDS carries email');
    assert.ok(!f.includes("'residenceAddress', 'officeAddress', 'productName'"), 'moved fields left the toggle list');
  });

  it('toggle label is the board wording (E6-5)', () => {
    assert.ok(leadGenerate().includes("'＋ More details'"), 'board toggle label');
  });
});

describe('Redesign Batch 2 — Follow-up Queue (E7)', () => {
  it('no BackButton, no timezone pill (E7-1, E7-2)', () => {
    const q = queue();
    assert.ok(!q.includes('BackButton'), 'BackButton retired');
    assert.ok(!q.includes('Asia/Dhaka · {data?.todayDate'), 'timezone pill retired');
  });

  it('buckets are small chips with counts; Today label (E7-6, E7-7)', () => {
    const q = queue();
    assert.ok(q.includes('ep-board-chips'), 'chip row');
    assert.ok(q.includes('ep-board-chip-count'), 'chip counts');
    assert.ok(q.includes("label: 'Today'"), 'board Today label');
    assert.ok(!q.includes("label: 'Due Today'"), 'old tab label retired');
    assert.ok(q.includes("id: 'noaction', label: 'No next action'"), 'dark bucket kept');
  });

  it('rows: avatar + product • reason + due badge; Call next + Log outcome (E7-10..E7-15)', () => {
    const q = queue();
    assert.ok(q.includes('ep-row-avatar'), 'row avatar');
    assert.ok(q.includes('latestActivity?.remarks'), 'reason from latest activity');
    assert.ok(q.includes('ep-row-badge'), 'due badge');
    assert.ok(q.includes('Call next'), 'board Call next');
    assert.ok(q.includes('Log outcome'), 'board Log outcome');
    assert.ok(q.includes('tel:${nextCallable.mobile}'), 'Call next dials the first follow-up');
  });
});

describe('Redesign Batch 2 — Daily Workbench (E8)', () => {
  it('Daily Summary shows on phones in two columns (E8-3)', () => {
    const w = workbench();
    assert.ok(!w.includes('hidden md:block ep-card'), 'summary no longer desktop-only');
    assert.ok(w.includes('grid grid-cols-2 md:grid-cols-3'), 'two-column phone grid');
  });

  it('board tile sub-lines: meeting times, first roadshow venue (E8-4)', () => {
    const w = workbench();
    assert.ok(w.includes('meetingTimes'), 'meeting times computed');
    assert.ok(w.includes('firstRoadshowLabel'), 'first roadshow venue computed');
  });

  it('one Execution Queue heading; no items pill; type — detail rows (E8-6..E8-8)', () => {
    const w = workbench();
    assert.ok(!w.includes('md:hidden">Today</span>'), 'mobile Today heading retired');
    assert.ok(!w.includes('{workItems.length} items'), 'items pill retired');
    assert.ok(w.includes(' — ${detail}'), 'type — title/product sub-line');
  });
});

describe('Redesign Batch 2 — Sales Pipeline (E9)', () => {
  it('no BackButton, no total pill, no Where-to-go-next (E9-1, E9-2, E9-9)', () => {
    const p = pipelinePage();
    assert.ok(!p.includes('BackButton'), 'BackButton retired');
    assert.ok(!p.includes('total leads'), 'total-leads pill retired');
    assert.ok(!p.includes('Where to go next'), 'next-steps card retired');
  });

  it('horizontal stage bars in board colours + summary line (E9-4..E9-7, E9-10)', () => {
    const p = pipelinePage();
    assert.ok(p.includes('ep-stagebar'), 'stage bars');
    assert.ok(p.includes('getLeadStatusHex(s.stage)'), 'board stage colours');
    assert.ok(p.includes('leads in pipeline · {convertedPct}% converted'), 'board summary line');
    assert.ok(!p.includes('% of leads'), 'percent-of-leads line retired');
    assert.ok(!p.includes('New → Contacted → No Response'), 'stage-flow line retired');
    for (const stage of ['New', 'Contacted', 'No Response', 'Busy', 'Interested', 'Follow-up Set', 'Meeting Fixed', 'Meeting Completed', 'Proposal Sent', 'Pipeline Locked', 'Converted', 'Not Interested']) {
      assert.ok(p.includes(`'${stage}'`), `stage ${stage} still on the board`);
    }
  });

  it('bottleneck card from real counts (E9-11)', () => {
    const p = pipelinePage();
    assert.ok(p.includes('ep-bottleneck'), 'bottleneck card');
    assert.ok(p.includes('BOARD_FUNNEL_STAGES'), 'funnel stages defined');
    assert.ok(p.includes('leads are'), 'plain-words bottleneck text');
  });
});

describe('Redesign Batch 2 — Activities (E10)', () => {
  it('chips with All first; no BackButton, no card head (E10-2, E10-3, E10-5, E10-6)', () => {
    const a = activities();
    assert.ok(!a.includes('BackButton'), 'BackButton retired');
    assert.ok(a.includes('ep-board-chips'), 'chip row');
    assert.ok(a.includes("useState<ActivityCategory | 'All'>('All')"), 'All is the default chip');
    assert.ok(!a.includes('ep-tablehead'), 'list card head retired');
  });

  it('board rows: type-with-name title, product • date, time right (E10-7..E10-9)', () => {
    const a = activities();
    assert.ok(a.includes('with ${activity.prospectName}'), 'Call with {name} title');
    assert.ok(a.includes('Meeting — ${activity.prospectName}'), 'Meeting — {name} title');
    assert.ok(a.includes('productByLeadId'), 'product lookup for the sub-line');
    assert.ok(a.includes('formatDhakaTime(activity.dueDate)'), 'time on the right');
    assert.ok(!a.includes('getLeadStatusColorClasses(activity.status)'), 'status pill retired');
  });
});

describe('Redesign Batch 2 — Task Calendar (E11)', () => {
  it('no BackButton; Add task button (E11-2, E11-6)', () => {
    const c = calendar();
    assert.ok(!c.includes('<BackButton'), 'BackButton retired');
    assert.ok(c.includes('Add task'), 'board create label');
    assert.ok(!c.includes('New event\n          </button>'), 'old header label retired');
  });

  it("today's agenda under the month grid on phones; dots via CSS (E11-4, E11-5)", () => {
    const c = calendar();
    assert.ok(c.includes('getEventsForDay(new Date())'), "today's agenda wired");
    assert.ok(c.includes("'No events today.'"), 'honest empty state');
    const styles = css();
    assert.ok(styles.includes('.lf-cal-pill {'), 'pill styled');
    // The mobile dot treatment: pills collapse to 7px dots with
    // their text spans hidden (desktop keeps full pills).
    assert.ok(styles.includes('width: 7px; height: 7px;'), 'mobile dot size');
    assert.ok(styles.includes('.lf-cal-pill-time, .lf-cal-pill-title, .lf-cal-pill-team { display: none; }'), 'pill text hidden on phones');
  });
});

describe('Redesign Batch 2 — My Performance (E12)', () => {
  it('no BackButton on the performance page (E12-1)', () => {
    assert.ok(!perfPage().includes('BackButton'), 'BackButton retired');
  });

  it('Stage conversion from the cumulative funnel counts (E12-7)', () => {
    const p = perf();
    assert.ok(p.includes('Stage conversion'), 'board section');
    assert.ok(p.includes("['Assigned', 'Contacted']"), 'Assigned → Contacted pair');
    assert.ok(p.includes("['Contacted', 'Interested']"), 'Contacted → Interested pair');
    assert.ok(p.includes("['Meeting', 'Converted']"), 'Meeting → Converted pair');
    assert.ok(p.includes('if (fromCount <= 0) return []'), 'no rate invented from an empty stage');
    assert.ok(p.includes('ep-stageconv-row'), 'board row layout');
  });
});
