#!/usr/bin/env node
/**
 * Design-system screenshot check (Mahadi 2026-12-09): renders the
 * REAL compiled app CSS (dist/assets/*.css) with fixture markup
 * mirroring IntroFlow / AppPushCards / AppLayout shell classes.
 * Fixture only — no real users, no server.
 *
 * Usage: npm run build:web && node scripts/shot-design-system.mjs <label>
 * Output: qa/design-system/<label>-{intro,download,update,home}-{390,360}.png
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from '/home/hatch/workspace/agent-hub-one-app/node_modules/puppeteer-core/lib/esm/puppeteer/puppeteer-core.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const QA_DIR = path.join(ROOT, 'qa', 'design-system');
const CHROME = '/opt/meta-chromium/chrome';
const label = process.argv[2] || 'after';

const cssFile = fs.readdirSync(path.join(ROOT, 'dist', 'assets')).find((f) => f.endsWith('.css'));
const css = fs.readFileSync(path.join(ROOT, 'dist', 'assets', cssFile), 'utf8');
const page = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}\nbody{margin:0}</style></head><body>${body}</body></html>`;

const langPill = `<div class="lf-lang-pill" role="group" aria-label="Language"><button class="lf-lang-option lf-lang-option--active">EN</button><button class="lf-lang-option">BN</button></div>`;

const introImg = fs.readFileSync(path.join(ROOT, 'src/design/introImages.ts'), 'utf8').match(/data:image\/jpeg;base64,[A-Za-z0-9+/=]+/)[0];
const introHtml = page(`
<section class="lf-intro" aria-label="LeadFlow intro">
  <img class="lf-intro-photo" src="${introImg}" alt="" />
  <div class="lf-intro-top"><span class="lf-intro-badge">LEADFLOW</span><div class="lf-intro-top-right"><button class="lf-intro-skip">Skip</button>${langPill}</div></div>
  <div class="lf-intro-spacer"></div>
  <div class="lf-intro-copy">
    <h1>Every Lead, Followed Up</h1>
    <p>No lead forgotten, every follow-up on time.</p>
    <div class="lf-intro-foot">
      <div class="lf-intro-dots"><span class="lf-intro-dot lf-intro-dot--active"></span><span class="lf-intro-dot"></span><span class="lf-intro-dot"></span><span class="lf-intro-dot"></span></div>
      <button class="lf-intro-next" aria-label="Next"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="m9 6 6 6-6 6"/></svg></button>
    </div>
  </div>
</section>`);

const shellHtml = `
<div class="ep-shell">
  <div class="ep-main">
    <header class="ep-topbar">
      <div class="ep-topbar-left"><span class="ep-mobile-title">LeadFlow</span></div>
      <div class="ep-topright">${langPill}<span class="ep-avatar">MH</span></div>
    </header>
    <main class="ep-content">
      <div class="lf-pill-tabs" style="margin-bottom:16px">
        <button class="lf-pill-tab lf-pill-tab--active">Today</button>
        <button class="lf-pill-tab">This Week</button>
        <button class="lf-pill-tab">This Month</button>
      </div>
      <div class="card-premium" style="margin-bottom:16px">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong>Priority follow-ups</strong><span class="lf-status-pill">Upcoming</span>
        </div>
        <p style="color:#6B7280;margin:10px 0 0">12 leads need a call today.</p>
      </div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">
        <a class="lf-quick-tile" href="#"><span>Add Lead</span></a>
        <a class="lf-quick-tile" href="#"><span>Follow-ups</span></a>
        <a class="lf-quick-tile" href="#"><span>Calendar</span></a>
        <a class="lf-quick-tile" href="#"><span>Team</span></a>
      </div>
    </main>
  </div>
  <nav class="ep-bottomnav">
    <a class="ep-bottomnav-tab active" href="#"><span class="ep-bottomnav-chip">●</span><span class="ep-bottomnav-label">Home</span></a>
    <a class="ep-bottomnav-tab" href="#"><span class="ep-bottomnav-chip">●</span><span class="ep-bottomnav-label">Leads</span></a>
    <a class="ep-bottomnav-tab" href="#"><span class="ep-bottomnav-chip">●</span><span class="ep-bottomnav-label">Calendar</span></a>
    <a class="ep-bottomnav-tab" href="#"><span class="ep-bottomnav-chip">●</span><span class="ep-bottomnav-label">Team</span></a>
    <a class="ep-bottomnav-tab" href="#"><span class="ep-bottomnav-chip">●</span><span class="ep-bottomnav-label">More</span></a>
  </nav>
</div>`;

const downloadHtml = page(`${shellHtml}
<div class="lf-push-overlay" role="dialog" aria-modal="true">
  <div class="lf-push-card">
    <div class="lf-push-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M12 3v12m0 0 5-5m-5 5-5-5M4 21h16"/></svg></div>
    <h2>Get the LeadFlow App</h2>
    <a class="lf-push-button" href="#">Download App</a>
    <button class="lf-push-later">Later</button>
  </div>
</div>`);

const updateHtml = page(`${shellHtml}
<div class="lf-push-overlay" role="alertdialog" aria-modal="true">
  <div class="lf-push-card">
    <div class="lf-push-icon lf-push-icon--olive"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 12a9 9 0 1 1-2.6-6.3M21 4v5h-5"/></svg></div>
    <h2>Update Required</h2>
    <a class="lf-push-button" href="#">Update Now</a>
  </div>
</div>`);

const homeHtml = page(shellHtml);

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

const shots = [
  ['intro', introHtml], ['download', downloadHtml], ['update', updateHtml], ['home', homeHtml],
  ['home-dark', homeHtml.replace('<html>', '<html data-theme="dark">')],
];
for (const [name, html] of shots) {
  for (const vp of [{ n: '390', w: 390, h: 844 }, { n: '360', w: 360, h: 740 }]) {
    const p = await browser.newPage();
    await p.setViewport({ width: vp.w, height: vp.h, deviceScaleFactor: 2 });
    await p.setContent(html, { waitUntil: 'load' });
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    console.log(label, name, vp.n, 'h-overflow:', overflow);
    await p.screenshot({ path: path.join(QA_DIR, `${label}-${name}-${vp.n}.png`) });
    await p.close();
  }
}
await browser.close();
console.log('done ->', QA_DIR);
