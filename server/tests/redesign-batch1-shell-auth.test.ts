/**
 * redesign-batch1-shell-auth.test.ts — Role Redesign Batch 1
 * ------------------------------------------------------------------
 * Shell + Auth rebuilt to the role boards (2026-12-05). Pins:
 *
 *  - Splash (audit §1 rows 1-1..1-5): funnel app icon, plain
 *    LeadFlow wordmark, "CAPTURE • FOLLOW UP • CONVERT", orange
 *    rule, Shanta Life footer "Developed by Training &
 *    Development Department"; no leaves, no remote footer image.
 *  - Login (rows 1-7..1-13, 1-15): logo mark + LeadFlow header,
 *    no Lock icon, no Remember Me, Forgot password link (identity unification), "Sign In"
 *    submit in board olive #978C21, board help line + footer.
 *    Row 1-14 (Android download link) is deliberately kept —
 *    Mahadi's PR #176 element. Mahadi (2026-12-06): photo
 *    background restored (login-background.png cover on splash +
 *    login) and the form restyled like the Learning Hub login —
 *    white rounded card, labels above inputs; the two pins below
 *    follow that decision, layout fixes from PR #206 unchanged.
 *  - Shell (audit §S0): mobile header = plain row (page title +
 *    bell circle + olive avatar), avatar is the drawer trigger
 *    (same toggle id), no hamburger, no eyebrow anywhere,
 *    bottom-nav board labels + tinted active chip. Rows S0-13 /
 *    S0-14 were audit misreads (board = file / person+cog, which
 *    live already used) — icons unchanged.
 *  - Decision 1 (2026-12-05): the front-line role label is
 *    "Employee" (pinned in enterprise-role-derivation.test.ts);
 *    the two table column headers that name the role follow.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const login = () => stripComments(read('src/modules/auth/pages/Login.tsx'));
const layout = () => stripComments(read('src/layouts/AppLayout.tsx'));
const css = () => read('src/index.css');

describe('Redesign Batch 1 — splash (audit 1-1..1-5)', () => {
  it('splash shows the funnel app icon, board wordmark, tagline and rule', () => {
    const l = login();
    assert.ok(l.includes('src="/icon.svg"'), 'splash must use the funnel app icon');
    assert.ok(l.includes('leadflow-splash-icon'), 'splash icon hook');
    assert.ok(l.includes('CAPTURE • FOLLOW UP • CONVERT'), 'board tagline');
    assert.ok(l.includes('leadflow-splash-rule'), 'orange rule hook');
    assert.ok(!l.includes('More Leads. Bigger Tomorrow.'), 'old tagline retired');
    assert.ok(!l.includes('leadflow-splash-leaves'), 'leaf decoration retired');
    assert.ok(!l.includes('googleusercontent'), 'remote footer image retired');
  });

  it('splash footer is the local Shanta logo + Training & Development line', () => {
    const l = login();
    assert.ok(l.includes('/shanta-life-logo.png'), 'local Shanta logo asset');
    assert.ok(l.includes('Developed by Training &amp; Development Department'), 'board footer line');
    const c = css();
    assert.ok(c.includes('.leadflow-splash-rule'), 'rule styled');
    assert.ok(!c.includes('.leadflow-splash-leaves'), 'no orphan leaf styles');
  });
});

describe('Redesign Batch 1 — login (audit 1-7..1-13, 1-15)', () => {
  it('login header carries the logo mark + LeadFlow', () => {
    const l = login();
    assert.ok(l.includes('leadflow-login-brand'), 'brand header hook');
    assert.ok(l.includes('leadflow-login-brand-icon'), 'brand icon hook');
  });

  it('no Lock icon, no Remember Me; Forgot password link present; CTA is Sign In', () => {
    const l = login();
    assert.ok(!l.includes('leadflow-password-wrap'), 'password wrap retired');
    assert.ok(!l.includes('Remember Me'), 'Remember Me retired (board has none)');
    // Identity unification (Mahadi 2026-12-09) supersedes the board:
    // forgot from any app, one password everywhere.
    assert.ok(l.includes('Forgot password?'), 'Forgot password link (identity unification)');
    assert.ok(l.includes('/login/forgot'), 'forgot route linked from login');
    assert.ok(l.includes("'Sign In'"), 'board CTA label');
    assert.ok(!l.includes("'Login'"), 'old CTA label retired');
  });

  it('board help line + footer; submit in board olive', () => {
    const l = login();
    assert.ok(l.includes('First time here? Your admin creates your account.'), 'board help line');
    assert.ok(l.includes('LeadFlow • Shanta Life Insurance PLC'), 'board footer line');
    assert.ok(!l.includes('© 2026 Shanta Life Insurance'), 'old footer retired');
    const c = css();
    const submit = c.slice(c.indexOf('.leadflow-login-submit {'), c.indexOf('.leadflow-login-submit {') + 500);
    assert.match(submit, /background:\s*#978C21/, 'submit uses board olive #978C21');
    // Mahadi (2026-12-06): photo background restored — splash and
    // login both carry the login-background.png cover.
    assert.ok(c.includes('url("/login-background.png")'), 'photo background restored (Mahadi 2026-12-06)');
    const loginScreen = c.slice(c.indexOf('.leadflow-login-screen {'), c.indexOf('.leadflow-login-screen {') + 700);
    assert.match(loginScreen, /background-size:\s*cover/, 'login photo covers the screen');
    const splashScreen = c.slice(c.indexOf('.leadflow-splash-screen {'), c.indexOf('.leadflow-splash-screen {') + 700);
    assert.match(splashScreen, /background-size:\s*cover/, 'splash photo covers the screen');
    // Learning Hub-style white card over the photo.
    const card = c.slice(c.indexOf('.leadflow-login-content {'), c.indexOf('.leadflow-login-content {') + 500);
    assert.match(card, /background:\s*#FFFFFF/, 'white sign-in card (LH style)');
    assert.match(card, /border-radius:\s*24px/, 'card rounded-3xl (LH style)');
    assert.match(card, /box-shadow:\s*0 24px 48px -24px/, 'card lift shadow (LH style)');
  });

  it('Learning Hub-style fields: label above a bordered input', () => {
    const c = css();
    // Mahadi (2026-12-06): LH-style fields replace the Batch 1
    // label-inside-the-box — label above, input carries the border.
    const label = c.slice(c.indexOf('.leadflow-login-field > label {'), c.indexOf('.leadflow-login-field > label {') + 300);
    assert.match(label, /display:\s*block/, 'label sits above the input (LH style)');
    assert.match(label, /font-size:\s*12px/, 'label 12px bold (LH style)');
    const input = c.slice(c.indexOf('.leadflow-login-field input {'), c.indexOf('.leadflow-login-field input {') + 600);
    assert.match(input, /height:\s*44px/, 'input 44px tall (LH style)');
    assert.match(input, /border:\s*1px solid/, 'input carries the border (LH style)');
    assert.match(input, /border-radius:\s*8px/, 'input radius (LH style)');
    const field = c.slice(c.indexOf('.leadflow-login-field {'), c.indexOf('.leadflow-login-field {') + 200);
    assert.ok(!/border:/.test(field), 'field wrapper itself is borderless (LH style)');
  });
});

describe('Redesign Batch 1 — shell (audit §S0)', () => {
  it('mobile header: page title + avatar drawer trigger, no hamburger', () => {
    const l = layout();
    assert.ok(l.includes('ep-mobile-title'), 'mobile page title hook');
    assert.ok(l.includes('ep-mobile-avatar'), 'avatar trigger hook');
    assert.ok(l.includes("displayRole === 'agent' && location.pathname === '/' ? 'LeadFlow'"), 'Employee home shows the brand, board-style');
    assert.ok(!l.includes('ep-hamburger'), 'hamburger retired');
    const c = css();
    assert.ok(!c.includes('.ep-hamburger'), 'no orphan hamburger styles');
  });

  it('bell is a circle and the avatar is board olive', () => {
    const c = css();
    const bell = c.slice(c.indexOf('.ep-bell {'), c.indexOf('.ep-bell {') + 300);
    assert.match(bell, /border-radius:\s*50%/, 'bell is a circle (board)');
    const avatar = c.slice(c.indexOf('.ep-avatar {'), c.indexOf('.ep-avatar {') + 300);
    assert.match(avatar, /background:\s*#978C21/, 'avatar is board olive');
    assert.match(avatar, /color:\s*white/, 'avatar initials are white');
  });

  it('no eyebrow anywhere (S0-3)', () => {
    const prim = stripComments(read('src/modules/workspace/components/EnterprisePrimitives.tsx'));
    assert.ok(!prim.includes('eyebrow'), 'OverviewHeading carries no eyebrow');
    assert.ok(prim.includes('pageHeading'), 'sidebar-page heading variant exists');
    assert.ok(!css().includes('.ep-eyebrow'), 'no orphan eyebrow styles');
    for (const rel of [
      'src/modules/settings/pages/Settings.tsx',
      'src/modules/workspace/pages/AgentHome.tsx',
      'src/modules/workspace/pages/TeamOverviewHome.tsx',
    ]) {
      assert.ok(!stripComments(read(rel)).includes('eyebrow='), `${rel} passes no eyebrow`);
    }
  });

  it('bottom nav: board active chip styling', () => {
    const nav = stripComments(read('src/layouts/EnterpriseBottomNav.tsx'));
    assert.ok(nav.includes('ep-bottomnav-chip'), 'icon chip hook');
    const c = css();
    // Design system (Mahadi 2026-12-09): active = peach chip + orange.
    assert.match(c, /\.ep-bottomnav-tab\.active \.ep-bottomnav-chip\s*\{\s*background:\s*#FDEBDD/,
      'active chip takes the design-system peach tint');
    assert.match(c, /\.ep-bottomnav-tab\.active\s*\{\s*color:\s*#F37021/,
      'active tab turns design-system orange');
  });
});

describe('Redesign Batch 1 — decision 1 (Employee label)', () => {
  it('the two role-naming column headers read Employee', () => {
    const corp = stripComments(read('src/modules/leads/pages/CorporateGroupLead.tsx'));
    assert.ok(corp.includes('<th>Employee</th>'), 'corporate per-agent table header');
    assert.ok(!corp.includes('<th>Agent</th>'), 'old header retired');
    const league = stripComments(read('src/modules/workspace/components/FollowUpLeagueTable.tsx'));
    assert.ok(league.includes('label="Employee"'), 'league table header');
    assert.ok(!league.includes('label="Agent"'), 'old header retired');
  });
});
