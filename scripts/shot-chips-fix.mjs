#!/usr/bin/env node
/**
 * Chips-fix screenshot check (Mahadi 2026-12-06): role + status
 * `.ep-pill` chips in the Users & Roles list rendered as narrow
 * vertical pills (icon stacked over text) because .ep-pill was a
 * plain inline span. Fix: inline-flex + centered + gap in index.css.
 *
 * Fixture only: renders the REAL compiled app CSS (dist/assets/*.css)
 * with the exact chip markup from UserManagement.tsx (Shield icon +
 * role name; UserCheck/UserX icon + status) in a table like the real
 * list. No real users, nothing leaves the machine.
 *
 * Usage: npm run build && node scripts/shot-chips-fix.mjs
 * Output: qa/chips-fix/users-chips-{390,360}.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from '/home/hatch/workspace/agent-hub-one-app/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QA_DIR = path.join(ROOT, 'qa', 'chips-fix');
const CHROME = '/opt/meta-chromium/chrome';

const cssFile = fs.readdirSync(path.join(ROOT, 'dist', 'assets')).find((f) => f.endsWith('.css'));
const css = fs.readFileSync(path.join(ROOT, 'dist', 'assets', cssFile), 'utf8');

const shield = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#978C21" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/></svg>';
const userCheck = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><polyline points="16 11 18 13 22 9"/></svg>';
const userX = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="17" x2="22" y1="8" y2="13"/><line x1="22" x2="17" y1="8" y2="13"/></svg>';

const rows = [
  ['QA Fixture One', 'Team Lead', 'DSF', 'Business Development Executive', 'Active'],
  ['QA Fixture Two', 'Team Members', 'DSF', 'Business Development Executive', 'Active'],
  ['QA Fixture Three', 'Manager', 'DSF', 'Assistant Vice President', 'Inactive'],
  ['QA Fixture Four', 'Administrator', 'Head Office', 'System Admin', 'Active'],
].map(([name, role, dept, desig, status]) => `
  <tr>
    <td style="padding:12px 16px">
      <div style="display:flex;align-items:center;gap:12px">
        <div style="width:36px;height:36px;border-radius:9999px;background:#1e293b;color:#fff;display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:600">${name.charAt(0)}</div>
        <div><p style="font-size:14px;font-weight:500;color:#1e293b;margin:0">${name}</p><p style="font-size:12px;color:#94a3b8;margin:0">ID: 2026001</p></div>
      </div>
    </td>
    <td style="padding:12px 16px">
      <div>
        <span class="ep-pill">${shield}${role}</span>
        <p style="font-size:12px;color:#94a3b8;margin:4px 0 0">${dept}</p>
        <p style="font-size:12px;color:#94a3b8;margin:0">${desig}</p>
      </div>
    </td>
    <td style="padding:12px 16px">
      <span class="ep-pill" ${status === 'Active' ? 'style="color:#047857"' : ''}>${status === 'Active' ? userCheck : userX}${status}</span>
    </td>
  </tr>`).join('');

const html = `<!doctype html><html><head><meta charset="utf-8"><style>${css}
body{margin:0;font-family:system-ui,sans-serif;background:#f8fafc}
table{width:100%;border-collapse:collapse;background:#fff}
tr{border-bottom:1px solid #e2e8f0}
</style></head><body><table>${rows}</table></body></html>`;

fs.mkdirSync(QA_DIR, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: [
    '--no-sandbox', '--disable-dev-shm-usage',
    '--hatch-webgl-allowed-domains-file=/tmp/webgl-policy.txt',
    '--hatch-webgl-allowed-domains-sha256=8097045f0459c96c4cdc76e3a1af4e0f43f640b4b59c43d6db35e3641c0264c6',
  ],
});
for (const width of [390, 360]) {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 700, deviceScaleFactor: 2 });
  await page.setContent(html, { waitUntil: 'load' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  const chipRects = await page.evaluate(() =>
    [...document.querySelectorAll('.ep-pill')].map((el) => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    }));
  console.log(width, 'overflow:', overflow, 'chips:', JSON.stringify(chipRects));
  await page.screenshot({ path: path.join(QA_DIR, `users-chips-${width}.png`) });
  await page.close();
}
await browser.close();
console.log('DONE');
