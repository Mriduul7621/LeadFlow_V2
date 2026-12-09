#!/usr/bin/env node
/**
 * Date-format screenshot check (Mahadi 2026-12-09): dd/mm/yyyy
 * surfaces rendered with the REAL compiled app CSS and fixture
 * markup mirroring DateField + lead rows. Fixture only.
 *
 * Usage: npm run build && node scripts/shot-date-format.mjs
 * Output: qa/date-format/dates-{390,360}.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from '/home/hatch/workspace/agent-hub-one-app/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QA_DIR = path.join(ROOT, 'qa', 'date-format');
fs.mkdirSync(QA_DIR, { recursive: true });
const CHROME = '/opt/meta-chromium/chrome';

const cssFile = fs.readdirSync(path.join(ROOT, 'dist', 'assets')).find((f) => f.endsWith('.css'));
const css = fs.readFileSync(path.join(ROOT, 'dist', 'assets', cssFile), 'utf8');

const calendarBtn = `<button type="button" aria-label="Open calendar" style="position:absolute;right:6px;display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;border:none;background:transparent;color:#978C21;cursor:pointer;padding:0"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg></button>`;
const dateField = (value, placeholder) => `
  <span style="position:relative;display:inline-flex;align-items:center;width:100%">
    <input type="text" inputmode="numeric" class="ep-input" style="padding-right:34px;width:100%" value="${value}" placeholder="${placeholder}" />
    ${calendarBtn}
  </span>`;

const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}\nbody{margin:0}</style></head><body>
<div class="ep-shell"><div class="ep-main"><main class="ep-content" style="padding:16px">
  <h2 style="margin:0 0 4px">Follow-ups</h2>
  <p style="color:#6B7280;margin:0 0 16px">01/12/2026 - 09/12/2026</p>
  <div class="card-premium" style="margin-bottom:16px">
    <div style="display:flex;justify-content:space-between"><strong>Rahim Uddin</strong><span>09/12/2026</span></div>
    <p style="color:#6B7280;margin:8px 0 0">Next follow-up: 11/12/2026 · Meeting: 13/12/2026</p>
    <p style="color:#6B7280;margin:4px 0 0">Created 02/11/2026 · Updated 09/12/2026, 10:05</p>
  </div>
  <label class="ep-field-label">Follow-up date &amp; time
    ${dateField('11/12/2026 15:30', 'dd/mm/yyyy hh:mm')}
  </label>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px">
    <label class="ep-field-label">From ${dateField('01/12/2026', 'dd/mm/yyyy')}</label>
    <label class="ep-field-label">To ${dateField('09/12/2026', 'dd/mm/yyyy')}</label>
  </div>
  <p style="color:#6B7280;margin-top:16px">Holiday: Wed, 25/12/2026 · Christmas Day</p>
</main></div></div>
</body></html>`;

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--no-sandbox',
    '--hatch-webgl-allowed-domains-file=/tmp/webgl-policy.txt',
    '--hatch-webgl-allowed-domains-sha256=8097045f0459c96c4cdc76e3a1af4e0f43f640b4b59c43d6db35e3641c0264c6',
  ],
});
for (const width of [390, 360]) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 780, deviceScaleFactor: 2 });
  await page.setContent(html, { waitUntil: 'load' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  await page.screenshot({ path: path.join(QA_DIR, `dates-${width}.png`) });
  console.log(`dates ${width} h-overflow: ${overflow}`);
  await page.close();
}
await browser.close();
console.log('done ->', QA_DIR);
