/**
 * redesign-batch6-homes.test.ts — Role Redesign Batch 6
 * ------------------------------------------------------------------
 * Homes + native splash (2026-12-05), the FINAL redesign batch.
 * Source guards pinning the batch's board-fidelity changes on the
 * four role homes (audit rows E3 / T3 / M3 / A3 + splash row 1-6
 * in STRICT_AUDIT.md), plus unit tests for the designation
 * abbreviation helper. Behaviour is unchanged — these pins hold
 * the LOOK (board look, live behaviour).
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { designationShort } from '../../src/modules/workspace/utils/teamWorkspaceData';

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const agentHome = () => stripComments(read('src/modules/workspace/pages/AgentHome.tsx'));
const teamHome = () => stripComments(read('src/modules/workspace/pages/TeamOverviewHome.tsx'));
const primitives = () => stripComments(read('src/modules/workspace/components/EnterprisePrimitives.tsx'));
const css = () => read('src/index.css');

describe('Redesign Batch 6 — E3 My Work (Employee home)', () => {
  it('the greeting is plain, like the board ("Good morning, Sabbir")', () => {
    const h = agentHome();
    assert.ok(!h.includes('👋'), 'no emoji in the greeting');
    assert.ok(h.includes('greetingForDhakaHour'), 'the greeting still comes from the Dhaka hour');
  });

  it('E3-3: "＋ Add Lead" is the last element on the screen', () => {
    const h = agentHome();
    const addLeadAt = h.indexOf('＋ Add Lead');
    assert.ok(addLeadAt > 0, 'Add Lead button exists');
    assert.ok(
      addLeadAt > h.indexOf('Recent leads'),
      'Add Lead renders after the Recent leads card (bottom of the screen)',
    );
    assert.ok(
      addLeadAt > h.indexOf('My pipeline'),
      'Add Lead renders after the My pipeline card',
    );
  });

  it('E3-4: KPI foot lines are desktop-only (board tiles are label + number)', () => {
    assert.ok(primitives().includes('ep-kpi-foot'), 'KpiCard foot carries the ep-kpi-foot class');
    assert.ok(
      /\.ep-kpi-foot \{ display: none; \}/.test(css()),
      'the foot line hides on phones',
    );
  });
});

describe('Redesign Batch 6 — T3/M3/A3 Team Overview (TL / Manager / Admin homes)', () => {
  it('T3-1: the Team Overview carries no subtitle, like the boards', () => {
    const h = teamHome();
    assert.ok(h.includes('sub=""'), 'the heading passes an empty subtitle');
    assert.ok(!h.includes('isoWeekNumber'), 'the week subtitle is gone from the page');
    assert.ok(!h.includes('teamNameFor'), 'the team-name subtitle is gone from the page');
  });

  it('T3-6: member rows use the board designation abbreviations', () => {
    const h = teamHome();
    assert.ok(h.includes('designationShort(person.designation)'), 'member rows abbreviate via the helper');
  });

  it('the board bottom buttons stay (TL Add Lead, Admin Add user, Manager none)', () => {
    const h = teamHome();
    assert.ok(h.includes("scope === 'teamLead'"), 'TL scope gate exists');
    assert.ok(h.includes('＋ Add Lead'), 'TL Add Lead button exists');
    assert.ok(h.includes("scope === 'admin'"), 'Admin scope gate exists');
    assert.ok(h.includes('＋ Add user'), 'Admin Add user button exists');
  });

  it('the league table stays on the home (Must Batch B surface)', () => {
    assert.ok(teamHome().includes('FollowUpLeagueTable'), 'Follow-up league table still renders');
  });
});

describe('Redesign Batch 6 — designationShort (T3-6 helper)', () => {
  it('abbreviates only the designations the boards show', () => {
    assert.equal(designationShort('Field Associate'), 'FA');
    assert.equal(designationShort('Financial Associate'), 'FA');
    assert.equal(designationShort('Unit Manager'), 'UM');
    assert.equal(designationShort('field associate'), 'FA', 'case-insensitive');
  });

  it('keeps every other designation in full — never an invented short form', () => {
    assert.equal(designationShort('Senior Financial Associate'), 'Senior Financial Associate');
    assert.equal(designationShort('Regional Business Manager'), 'Regional Business Manager');
    assert.equal(designationShort('Relationship Officer'), 'Relationship Officer');
    assert.equal(designationShort('  Unit Manager  '), 'UM', 'trims before matching');
    assert.equal(designationShort(''), '');
    assert.equal(designationShort(null), '');
    assert.equal(designationShort(undefined), '');
  });
});

describe('Redesign Batch 6 — 1-6 native Android splash', () => {
  it('the launch theme carries the branding image on the board cream', () => {
    const styles = read('android/app/src/main/res/values/styles.xml');
    assert.ok(
      styles.includes('<item name="android:windowSplashScreenBrandingImage">@drawable/splash_branding</item>'),
      'branding image wired into the launch theme',
    );
    assert.ok(
      styles.includes('<item name="windowSplashScreenBackground">#FDFBF7</item>'),
      'splash background is the board cream (same as the web splash)',
    );
    assert.ok(
      styles.includes('windowSplashScreenAnimatedIcon'),
      'the launcher icon still shows as the splash icon',
    );
  });

  it('the branding drawable is the funnel mark in brand colours (text-only vector)', () => {
    const drawable = read('android/app/src/main/res/drawable/splash_branding.xml');
    assert.ok(drawable.includes('<vector'), 'vector drawable — no binary asset');
    assert.ok(drawable.includes('#978C21'), 'olive funnel');
    assert.ok(drawable.includes('#F37021'), 'orange drop');
    assert.ok(drawable.includes('#FDFBF7'), 'cream flow line on the cream background');
  });

  it('no workflow change: the icon generation step is untouched', () => {
    const workflow = read('.github/workflows/android.yml');
    assert.ok(workflow.includes('npm run android:assets'), 'CI still generates launcher icons from public/icon.svg');
  });
});
