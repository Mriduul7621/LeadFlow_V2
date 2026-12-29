/**
 * design-alignment-hub-prototype.test.ts
 * ------------------------------------------------------------------
 * Design alignment to the Agent Hub prototype (Mahadi 2026-12-30:
 * all apps ONE design language, Agent Hub prototype model).
 *
 * Pinned here: the prototype tokens in @theme + the alignment
 * layer (olive #9a8f1d, olive-d #1e4634, orange #f37021 exact,
 * peach/peach2, ink #1c2b3a, mut #7a8694, grey #f3f5f7,
 * line #eef1f3, Avenir Next stack); shared component geometry
 * (card radius 20 / 1.5px line, KPI peach2 radius 18, buttons
 * sentence-case 16px/700 radius 14 — never the old uppercase
 * 12px tracking-widest, fields grey radius 14, modal radius 22,
 * empty dashed #d8c9ae, bottom-nav chip 50x40 radius 13, bell
 * 46px peach2); the home quick-action 4x2 tile grid (tile 66px
 * radius 22, mobile 56/18, laptop 80, swipe pages of 8 + dots)
 * fed by the SAME access-filtered nav as the sidebar (home
 * excluded, embedded Hub-owned paths already removed, no new
 * destination); dark-theme surfaces for the aligned classes;
 * and the no-subtitle guard — the quick-action grid adds no
 * heading/subtitle text.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');
const css = read('src/index.css');
const alignment = css.slice(css.indexOf('Design alignment to the Agent Hub prototype'));

describe('Design alignment — prototype tokens', () => {
  it('@theme carries the prototype palette, brand orange exact', () => {
    assert.ok(css.includes('--color-primary: #9A8F1D;'));
    assert.ok(css.includes('--color-brand-orange: #F37021;'));
    assert.ok(css.includes('--color-olive-deep: #1E4634;'));
    assert.ok(css.includes('--color-peach: #FDEEE3;'));
    assert.ok(css.includes('--color-peach-2: #FFF6EE;'));
    assert.ok(css.includes('--color-brand-text: #1C2B3A;'));
    assert.ok(css.includes('--color-muted: #7A8694;'));
    assert.ok(css.includes('--color-grey-field: #F3F5F7;'));
    assert.ok(css.includes('--color-border: #EEF1F3;'));
    assert.ok(css.includes('--radius-card: 20px;'));
    assert.ok(css.includes('--radius-input: 14px;'));
  });
  it('font stack is the prototype Avenir Next stack', () => {
    assert.ok(css.includes('"Avenir Next", Avenir, "Segoe UI", system-ui'));
  });
  it('alignment layer defines the prototype token set', () => {
    for (const token of [
      '--lf-olive: #9a8f1d', '--lf-olive2: #b3a50f', '--lf-olive-d: #1e4634',
      '--lf-orange: #f37021', '--lf-orange2: #f58a1f', '--lf-peach: #fdeee3',
      '--lf-peach2: #fff6ee', '--lf-ink: #1c2b3a', '--lf-mut: #7a8694',
      '--lf-grey: #f3f5f7', '--lf-line: #eef1f3',
    ]) assert.ok(alignment.includes(token), token);
  });
});

describe('Design alignment — shared components', () => {
  it('cards 1.5px line radius 20, KPI peach2 radius 18', () => {
    assert.ok(alignment.includes('border: 1.5px solid var(--lf-line); border-radius: 20px;'));
    assert.ok(alignment.includes('background: var(--lf-peach2); border: 1.5px solid #f6ddc6; border-radius: 18px;'));
  });
  it('buttons sentence-case 16px/700 radius 14, never uppercase tracking-widest in the layer', () => {
    assert.ok(alignment.includes('text-transform: none; letter-spacing: normal;'));
    assert.ok(alignment.includes('font-size: 16px; font-weight: 700;'));
    assert.ok(!alignment.includes('tracking-widest'));
    assert.ok(!/\.btn-primary[^{]*\{[^}]*uppercase/.test(alignment));
  });
  it('fields grey radius 14, modal radius 22, empty dashed #d8c9ae', () => {
    assert.ok(alignment.includes('background: var(--lf-grey); border: 1.5px solid transparent; border-radius: 14px;'));
    assert.ok(alignment.includes('.modal-content { border-radius: 22px;'));
    assert.ok(alignment.includes('border: 1.5px dashed #d8c9ae; border-radius: 20px;'));
  });
  it('appbar bell 46px peach2, bottom-nav chip 50x40 radius 13, logo 34px', () => {
    assert.ok(alignment.includes('width: 46px; height: 46px; border: 0; background: var(--lf-peach2);'));
    assert.ok(alignment.includes('.ep-bottomnav-chip { width: 50px; height: 40px; border-radius: 13px; }'));
    assert.ok(alignment.includes('.ep-logo { height: 34px; }'));
  });
  it('chips grey pill, active peach + orange; tags 11.5px/800', () => {
    assert.ok(alignment.includes('background: var(--lf-peach); border-color: var(--lf-orange); color: var(--lf-orange);'));
    assert.ok(alignment.includes('font-size: 11.5px; font-weight: 800;'));
  });
  it('dark surfaces exist for aligned cards, KPI, fields, tiles, chips', () => {
    for (const sel of [
      "[data-theme='dark'] .ep-card", "[data-theme='dark'] .kpi-card",
      "[data-theme='dark'] .input-standard", "[data-theme='dark'] .lf-qa-tile-icon",
      "[data-theme='dark'] .ep-board-chip.active",
    ]) assert.ok(alignment.includes(sel), sel);
  });
});

describe('Design alignment — home quick actions 4x2', () => {
  it('tile geometry: 66px radius 22, mobile 56/18, laptop 80, 4-col pages', () => {
    assert.ok(alignment.includes('width: 66px; height: 66px; border-radius: 22px;'));
    assert.ok(alignment.includes('.lf-qa-tile-icon { width: 56px; height: 56px; border-radius: 18px; }'));
    assert.ok(alignment.includes('.lf-qa-tile-icon { width: 80px; height: 80px; }'));
    assert.ok(alignment.includes('grid-template-columns: repeat(4, minmax(0, 1fr));'));
    assert.ok(alignment.includes('gap: 18px 8px;'));
    assert.ok(alignment.includes('scroll-snap-type: x mandatory;'));
  });
  it('tiles come from the same access-filtered sidebar nav, home excluded', () => {
    const layout = read('src/layouts/AppLayout.tsx');
    assert.ok(layout.includes('quickActions: sidebarGroups'));
    assert.ok(layout.includes(".filter(item => item.path !== '/')"));
    const qa = read('src/modules/workspace/components/HomeQuickActions.tsx');
    assert.ok(qa.includes('const PAGE_SIZE = 8;'), 'swipe pages of 8 (4x2)');
    assert.ok(qa.includes('lf-qa-dots'), 'dots when more than one page');
    assert.ok(qa.includes('to={item.path}'), 'existing routes only');
  });
  it('both role homes render the grid; no subtitle/heading text added', () => {
    for (const home of [
      'src/modules/workspace/pages/AgentHome.tsx',
      'src/modules/workspace/pages/TeamOverviewHome.tsx',
    ]) assert.ok(read(home).includes('<HomeQuickActions />'), home);
    const qa = read('src/modules/workspace/components/HomeQuickActions.tsx');
    assert.ok(!/<h[1-6][ >]/.test(qa), 'no heading added');
    const qaCode = qa.replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!qaCode.includes('subtitle'), 'no subtitle added');
  });
});
